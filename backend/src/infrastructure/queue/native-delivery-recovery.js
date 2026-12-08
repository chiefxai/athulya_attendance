"use strict";

const crypto = require("node:crypto");
const MAX_RECOVERIES = 3;
const CHECK_DELAY = "15 minutes";
const EXHAUSTED = "delivery_recovery_exhausted";

// Only jobs with no active execution are eligible. In particular, never
// recreate a running outbound call with an ambiguous provider outcome.
// A later stage handles expired running leases and call verification.
const ELIGIBLE = `
  o.state='published' AND j.status='queued'
  AND j.native_wait_provider IS NULL
  AND j.dispatch_owner IS NULL
  AND j.dispatch_state IS DISTINCT FROM 'legacy_unverified'
  AND j.attempts < j.max_attempts
  AND o.last_error IS DISTINCT FROM 'delivery_recovery_exhausted'
`;
const DEADLINE = `GREATEST(o.run_at + INTERVAL '15 minutes',
  o.published_at + INTERVAL '15 minutes', o.available_at)`;

function createNativeDeliveryRecovery({pool, client, env = process.env, logger = console}) {
  if (env.ENVIRONMENT !== "dev" || env.NATIVE_TASKS_ENABLED !== "true" ||
      env.DEV_OUTBOX_LISTENER_ENABLED !== "true") throw new Error("Dev delivery recovery is not enabled");
  const project = env.GOOGLE_CLOUD_PROJECT;
  const location = env.CALL_TASK_LOCATION || "asia-south1";
  const queues = { calls: env.NATIVE_TASK_CALL_QUEUE, jobs: env.NATIVE_TASK_JOB_QUEUE, verify: env.NATIVE_TASK_VERIFY_QUEUE };
  if (project !== "chief-voice-515315" || location !== "asia-south1" ||
      Object.values(queues).some(v => !v)) throw new Error("Invalid Dev delivery recovery configuration");
  client ||= new (require("@google-cloud/tasks").CloudTasksClient)();
  const queueFor = type => type === "place_call" ? queues.calls : type === "verify_call" ? queues.verify : queues.jobs;
  const taskName = row => client.taskPath(project, location, queueFor(row.job_type),
    "job-" + crypto.createHash("sha256").update(row.job_id + ":" + row.generation).digest("hex"));

  async function nextDelay() {
    const {rows} = await pool.query(`
      SELECT CEIL(EXTRACT(EPOCH FROM (MIN(${DEADLINE}) - NOW())) * 1000)::double precision AS delay_ms
      FROM attendance_native_task_outbox o JOIN attendance_jobs j ON j.id=o.job_id
      WHERE ${ELIGIBLE}`);
    const value = rows[0]?.delay_ms;
    if (value == null) return null;
    const delay = Number(value);
    if (!Number.isFinite(delay)) throw new Error("Invalid native delivery deadline");
    return Math.min(2147483647, Math.max(0, delay));
  }

  // Lock the job first, as the normal job transaction does, then update the
  // matching outbox generation. Recheck the deadline and all eligibility
  // conditions after the network call. A concurrent claim/reschedule wins.
  async function record(row, missing) {
    const result = await pool.query(`
      WITH candidate AS (
        SELECT j.id FROM attendance_jobs j JOIN attendance_native_task_outbox o ON o.job_id=j.id
        WHERE j.id=$1 AND o.generation=$2 AND ${ELIGIBLE}
          AND ${DEADLINE}<=NOW()
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE attendance_native_task_outbox o SET
        generation=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN gen_random_uuid() ELSE o.generation END,
        state=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN 'pending' ELSE o.state END,
        available_at=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN NOW() ELSE NOW()+$5::interval END,
        published_at=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN NULL ELSE o.published_at END,
        lease_until=NULL,
        attempts=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN 0 ELSE o.attempts END,
        delivery_recoveries=CASE WHEN $3 AND o.delivery_recoveries<$4 THEN o.delivery_recoveries+1 ELSE o.delivery_recoveries END,
        last_error=CASE WHEN $3 AND o.delivery_recoveries>=$4 THEN $6 ELSE NULL END
      FROM candidate c WHERE o.job_id=c.id AND o.generation=$2 AND o.state='published'
        AND ${DEADLINE}<=NOW()
      RETURNING o.state,o.last_error,o.delivery_recoveries`,
      [row.job_id,row.generation,missing,MAX_RECOVERIES,CHECK_DELAY,EXHAUSTED]);
    return result.rows[0] || null;
  }

  async function recover(limit=20) {
    const {rows} = await pool.query(`
      SELECT o.job_id,o.generation,o.job_type
      FROM attendance_native_task_outbox o JOIN attendance_jobs j ON j.id=o.job_id
      WHERE ${ELIGIBLE} AND ${DEADLINE}<=NOW()
      ORDER BY ${DEADLINE},o.job_id LIMIT $1`, [limit]);
    let recovered=0;
    for (const row of rows) {
      let missing=false;
      try {
        await client.getTask({name:taskName(row),responseView:"BASIC"},{timeout:8000});
      } catch (error) {
        // Only confirmed absence allows a new generation; permission failures,
        // transport errors and provider outages must never create a second task.
        missing=error.code===5 || error.code==="NOT_FOUND";
        if (!missing) logger.warn("[native-delivery] task lookup failed", {code:String(error.code || "lookup_failed").slice(0,80)});
      }
      const updated=await record(row,missing);
      if (updated?.state==="pending") recovered++;
      if (updated?.last_error===EXHAUSTED) logger.error("[native-delivery] manual recovery required", {jobId:row.job_id});
    }
    return recovered;
  }
  return {nextDelay,recover};
}
module.exports={createNativeDeliveryRecovery,MAX_RECOVERIES};
