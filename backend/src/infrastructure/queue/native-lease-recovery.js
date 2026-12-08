"use strict";

// Recovery is run only by the opt-in Dev listener. All job state transitions
// use the native intent trigger, so stale Cloud Tasks lose their generation.
const EXPIRED = `j.status='running' AND j.lease_until IS NOT NULL
  AND j.native_wait_provider IS NULL`;
const DEADLINE = `GREATEST(j.lease_until,
  CASE WHEN j.job_type='place_call' AND j.dispatch_owner IS NOT NULL
    THEN j.dispatch_lease_until ELSE j.lease_until END)`;

function createNativeLeaseRecovery({pool, env=process.env, logger=console}) {
  if (env.ENVIRONMENT!=="dev" || env.NATIVE_TASKS_ENABLED!=="true" ||
      env.DEV_OUTBOX_LISTENER_ENABLED!=="true" ||
      env.GOOGLE_CLOUD_PROJECT!=="chief-voice-515315") throw new Error("Dev lease recovery is not enabled");
  const capacity=Number(env.MAX_CONCURRENT_CALLS);
  if (!Number.isSafeInteger(capacity) || capacity<1) throw new Error("Explicit Dev call capacity required");

  async function nextDelay() {
    const {rows}=await pool.query(`
      SELECT CEIL(EXTRACT(EPOCH FROM (MIN(${DEADLINE})-NOW()))*1000)::float8 AS delay_ms
      FROM attendance_jobs j WHERE ${EXPIRED}`);
    const value=rows[0]?.delay_ms;
    if(value==null)return null;
    const delay=Number(value);
    if(!Number.isFinite(delay))throw new Error("Invalid execution lease deadline");
    // Avoid a tight loop if a concurrent transaction holds a candidate lock.
    return Math.min(2147483647,Math.max(1000,delay));
  }

  async function recover(limit=50) {
    const client=await pool.connect();
    let result,missing,woken;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL attendance.native_tasks = 'on'");
      // Capacity deferral and release acquire this lock before updating jobs.
      // Use the same ordering; do not hold job locks while waiting for it.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["attendance-native-capacity:sarvam"]);
      result=await client.query(`
        WITH candidates AS (
          SELECT j.id,
            CASE
              WHEN j.job_type='place_call' AND j.dispatch_state IN ('consumed','cancelled') THEN 'done'
              WHEN j.job_type='place_call' AND (j.dispatch_owner IS NOT NULL OR j.dispatch_state='legacy_unverified') THEN 'dead'
              WHEN j.attempts>=j.max_attempts THEN 'dead'
              ELSE 'queued'
            END AS next_status,
            j.job_type='place_call' AND (j.dispatch_owner IS NOT NULL OR j.dispatch_state='legacy_unverified')
              AND j.dispatch_state IS DISTINCT FROM 'consumed' AND j.dispatch_state IS DISTINCT FROM 'cancelled' AS ambiguous
          FROM attendance_jobs j WHERE ${EXPIRED} AND ${DEADLINE}<=NOW()
          ORDER BY ${DEADLINE},j.id FOR UPDATE OF j SKIP LOCKED LIMIT $1
        )
        UPDATE attendance_jobs j SET status=c.next_status,
          run_at=CASE WHEN c.next_status='queued' THEN NOW() ELSE j.run_at END,
          completed_at=CASE WHEN c.next_status='done' THEN NOW() ELSE j.completed_at END,
          lease_owner=NULL,lease_until=NULL,
          dispatch_state=CASE WHEN c.ambiguous OR (c.next_status='dead' AND j.job_type='place_call' AND j.dispatch_state='pending')
            THEN 'legacy_unverified' ELSE j.dispatch_state END,
          dispatch_owner=NULL,dispatch_lease_until=NULL,
          last_error=CASE WHEN c.ambiguous THEN 'native_dispatch_reconciliation_required'
            WHEN c.next_status='dead' THEN 'native_execution_retry_budget_exhausted'
            WHEN c.next_status='queued' THEN 'native_execution_lease_expired' ELSE NULL END,
          updated_at=NOW()
        FROM candidates c WHERE j.id=c.id
        RETURNING j.id,j.status,j.dispatch_state`,[limit]);
      // Repair missing intents without resetting existing generations or
      // resurrecting dead/legacy-unverified jobs.
      missing=await client.query(`
        INSERT INTO attendance_native_task_outbox(job_id,job_type,run_at)
        SELECT j.id,j.job_type,j.run_at FROM attendance_jobs j
        WHERE j.status='queued' AND j.native_wait_provider IS NULL
          AND j.dispatch_owner IS NULL
          AND j.dispatch_state IS DISTINCT FROM 'legacy_unverified'
          AND j.attempts<j.max_attempts
          AND NOT EXISTS (SELECT 1 FROM attendance_native_task_outbox o WHERE o.job_id=j.id)
        ORDER BY j.run_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT $1
        ON CONFLICT DO NOTHING RETURNING job_id`,[limit]);
      // Reuse the same lock and slot count as parking and release. Do not
      // release a slot here: TTL expiry is not evidence of a terminal call.
      woken=await client.query(`
        UPDATE attendance_jobs j SET native_wait_provider=NULL,run_at=NOW(),updated_at=NOW()
        WHERE j.id IN (
          SELECT p.id FROM attendance_jobs p
          WHERE p.status='queued' AND p.native_wait_provider='sarvam'
            AND p.dispatch_owner IS NULL
            AND p.dispatch_state IS DISTINCT FROM 'legacy_unverified'
            AND p.attempts<p.max_attempts
            AND NOT EXISTS (SELECT 1 FROM attendance_jobs active
              WHERE active.job_type='place_call' AND active.native_wait_provider IS NULL
                AND (active.status='running' OR (active.status='queued' AND active.run_at<=NOW())))
          ORDER BY p.run_at,p.created_at FOR UPDATE OF p SKIP LOCKED
          LIMIT GREATEST(0,$1-(SELECT COUNT(*)::int FROM outbound_call_slots WHERE provider_key='sarvam'))
        ) RETURNING j.id`,[capacity]);
      await client.query("COMMIT");
    } catch(error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {client.release();}
    for(const row of result.rows){
      if(row.dispatch_state==="legacy_unverified" || row.status==="dead"){
        logger.error("[native-lease] manual reconciliation required",{jobId:row.id});
      }
    }
    return {recovered:result.rowCount,missing:missing.rowCount,woken:woken.rowCount};
  }
  return {nextDelay,recover};
}
module.exports={createNativeLeaseRecovery};
