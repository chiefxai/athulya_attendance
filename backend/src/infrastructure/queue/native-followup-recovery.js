"use strict";

// A repair is a durable, one-stage job, never a broad maintenance sweep.
// Normal job producers retain ownership. A recovery snapshot is fenced by
// task generation, status, reason, requested time and attempt identity.
const CANDIDATES = `
WITH source AS (
 SELECT t.id AS task_id,t.assignment_session_id AS session_id,t.organization_id,
   t.stage,t.status,t.dispatch_generation,t.active_context AS context,t.updated_at,
   CASE WHEN t.status='escalated' THEN 'care_manager' ELSE 'employee' END AS role,
   attendance_native_followup_time(t.active_context->>'nextCallAt') AS due_at
 FROM attendance_stage_tasks t JOIN attendance_sessions s ON s.id=t.assignment_session_id
 WHERE ($1::uuid IS NULL OR t.id=$1)
   AND s.session_status NOT IN ('completed','cancelled')
   AND t.status=CASE WHEN t.stage='check_in' THEN s.check_in_status ELSE s.check_out_status END
   AND (t.status IN ('follow_up','retry','escalated') OR
     (t.status='not_answered' AND COALESCE(t.active_context->>'careManagerNotified','false')<>'true'
       AND COALESCE(NULLIF(t.active_context->>'careManagerEscalationAttempts',''),'0')='0'))
), identified AS (
 SELECT f.*,COALESCE(a.attempt_number,0) AS last_number,a.status AS last_status,
   COALESCE(a.consecutive_no_answer_before,0) AS last_no_answer_before,
   CASE WHEN a.status='scheduled' THEN a.attempt_number ELSE COALESCE(a.attempt_number,0)+1 END AS next_number,
   CASE WHEN f.status='not_answered' THEN f.updated_at+INTERVAL '1 minute'
     ELSE GREATEST(f.updated_at,f.due_at)+INTERVAL '1 minute' END AS repair_at,
   'native-followup:'||f.task_id::text||':'||f.dispatch_generation::text||':'||
     md5(jsonb_build_array(f.status,f.context->>'reason',f.context->>'nextCallAt',
       f.context->>'callAttemptId',f.context->>'currentCallAttemptId',a.id)::text) AS recovery_key,
   CASE WHEN f.context->>'reason'='automated_answer_no_human_retry_limit_reached'
     THEN 'evaluate:automated-answer-limit:'||f.session_id::text||':'||f.stage
     ELSE 'evaluate:'||f.session_id::text||':not-answered:'||f.stage END AS evaluation_key
 FROM source f LEFT JOIN LATERAL (
   SELECT a.id,a.attempt_number,a.status,a.consecutive_no_answer_before
   FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage
     AND a.call_target_role=f.role
   ORDER BY a.attempt_number DESC,a.created_at DESC LIMIT 1
 ) a ON true
 WHERE f.status='not_answered' OR f.due_at IS NOT NULL
), eligible AS (
 SELECT f.* FROM identified f
 WHERE NOT EXISTS (
   SELECT 1 FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage
     AND a.ended_at IS NULL
     AND (LOWER(REPLACE(REPLACE(REPLACE(a.status,'-',''),'_',''),' ','')) IN
       ('placing','starting','ringing','calling','answered','inprogress','timeoutunknown')
       OR EXISTS(SELECT 1 FROM outbound_call_slots slot WHERE slot.call_attempt_id=a.id))
 )
 AND NOT EXISTS (
   SELECT 1 FROM attendance_jobs j
   WHERE (j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage
     OR EXISTS(SELECT 1 FROM attendance_call_attempts a
       WHERE a.session_id=f.session_id AND a.stage=f.stage AND a.id::text=j.payload->>'callAttemptId'))
   AND (
     (j.job_type='place_call' AND (j.status IN ('queued','running')
       OR j.dispatch_state IN ('pending','legacy_unverified')
       OR (COALESCE(j.payload->>'callTargetRole','employee')=f.role
         AND j.payload->>'attemptNumber'=f.next_number::text)))
     OR (j.job_type IN ('process_call_result','extract_intent','evaluate_attendance','evaluate_session')
       AND j.status IN ('queued','running'))
   )
 )
 AND (f.status<>'not_answered' OR NOT EXISTS(
   SELECT 1 FROM attendance_jobs j WHERE j.idempotency_key=f.evaluation_key))
)
`;

function assertDevFollowup(env) {
  if(env.ENVIRONMENT!=="dev" || env.NATIVE_TASKS_ENABLED!=="true" ||
      env.GOOGLE_CLOUD_PROJECT!=="chief-voice-515315")
    throw new Error("Native followup repair is Dev only");
}

function createNativeFollowupRecovery({pool,env=process.env}) {
  assertDevFollowup(env);
  if(env.DEV_OUTBOX_LISTENER_ENABLED!=="true")throw new Error("Dev listener must be enabled");
  async function recover(limit=50,taskId=null) {
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL attendance.native_tasks = 'on'");
      const result=await client.query(CANDIDATES+`
        INSERT INTO attendance_jobs(job_type,payload,idempotency_key,run_at,max_attempts)
        SELECT 'recover_native_followup',jsonb_build_object('taskId',f.task_id,'recoveryKey',f.recovery_key),
          f.recovery_key,NOW(),8 FROM eligible f
        WHERE f.repair_at<=NOW()
          AND NOT EXISTS (SELECT 1 FROM attendance_jobs j WHERE j.idempotency_key=f.recovery_key)
        ORDER BY f.repair_at,f.task_id LIMIT $2
        ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,[taskId,limit]);
      await client.query("COMMIT");
      return result.rowCount;
    }catch(error){await client.query("ROLLBACK");throw error;}
    finally{client.release();}
  }
  async function nextDelay(taskId=null) {
    const {rows}=await pool.query(CANDIDATES+`
      SELECT CEIL(EXTRACT(EPOCH FROM(MIN(f.repair_at)-NOW()))*1000)::float8 AS delay_ms
      FROM eligible f WHERE NOT EXISTS(SELECT 1 FROM attendance_jobs j WHERE j.idempotency_key=f.recovery_key)`,[taskId]);
    if(rows[0]?.delay_ms==null)return null;
    const delay=Number(rows[0].delay_ms);
    if(!Number.isFinite(delay))throw Error("Invalid native followup deadline");
    return Math.min(2147483647,Math.max(1000,delay));
  }
  return {recover,nextDelay};
}

// Called inside the worker's native transaction after locking session and
// stage. This repeats the eligibility query rather than trusting a stale
// queued recovery payload.
async function currentNativeFollowup(client,taskId,recoveryKey) {
  const session=await client.query(`
    SELECT s.id FROM attendance_sessions s JOIN attendance_stage_tasks t ON t.assignment_session_id=s.id
    WHERE t.id=$1 FOR UPDATE OF s`,[taskId]);
  if(!session.rowCount)return null;
  const task=await client.query("SELECT id FROM attendance_stage_tasks WHERE id=$1 FOR UPDATE",[taskId]);
  if(!task.rowCount)return null;
  const {rows}=await client.query(CANDIDATES+`
    SELECT f.* FROM eligible f WHERE f.recovery_key=$2 AND f.repair_at<=NOW()`,[taskId,recoveryKey]);
  return rows[0]||null;
}
module.exports={createNativeFollowupRecovery,currentNativeFollowup,assertDevFollowup};
