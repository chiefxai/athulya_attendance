"use strict";

// Repair the gap between committing an accepted provider call and committing
// its initial verification job. This only creates verification work: it never
// places another call, clears an uncertain slot or invents a call outcome.
async function repairMissingNativeVerification(pool, limit=100) {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL attendance.native_tasks = 'on'");
    const result=await client.query(`
      INSERT INTO attendance_jobs(job_type,payload,idempotency_key,run_at,max_attempts)
      SELECT 'verify_call',jsonb_build_object('callAttemptId',a.id,'check',0),
        'verify-call:'||a.id::text||':0',
        GREATEST(NOW(),a.updated_at+INTERVAL '20 minutes'),8
      FROM attendance_call_attempts a
      JOIN outbound_call_slots s ON s.call_attempt_id=a.id
      WHERE a.provider='sarvam' AND a.ended_at IS NULL
        AND (a.provider_call_id IS NOT NULL OR a.status IN ('starting','ringing'))
        AND a.status NOT IN ('timeout_unknown','placement_failed','cancelled','scheduled')
        AND NOT EXISTS (
          SELECT 1 FROM attendance_jobs j WHERE j.job_type='verify_call'
            AND j.payload->>'callAttemptId'=a.id::text
        )
      ORDER BY a.updated_at,a.id LIMIT $1
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,[limit]);
    await client.query("COMMIT");
    return result.rowCount;
  } catch(error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {client.release();}
}

module.exports={repairMissingNativeVerification};
