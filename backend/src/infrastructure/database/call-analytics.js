"use strict";

// Only attempt rows that left the scheduled state are counted as attempts.
// A connected Sarvam terminal callback is normalized to completed; answered_at
// is additional positive evidence, never infer answered from a duration alone.
const outcomeSql = `CASE
  WHEN a.answered_at IS NOT NULL OR normalized.status IN ('answered','inprogress','completed','connected') THEN 'answered'
  WHEN normalized.status IN ('noanswer','notanswered','unanswered','busy') THEN 'no_answer'
  WHEN normalized.status IN ('failed','placementfailed','rejected','error') THEN 'failed'
  ELSE 'other' END`;
const attemptCte = `WITH attempts AS (
 SELECT a.id,a.created_at,a.scheduled_at,a.answered_at,a.duration_seconds,a.status,a.stage,a.attempt_number,a.provider,a.call_target_role,
   a.session_id,COALESCE(NULLIF(LOWER(TRIM(s.language)),''),'unknown') AS language,
   s.external_assignment_id AS assignment_id,s.employee->>'name' AS caregiver,s.patient->>'name' AS patient,
   EXTRACT(HOUR FROM a.created_at AT TIME ZONE $3)::int AS hour,
   ${outcomeSql} AS outcome
 FROM attendance_call_attempts a JOIN attendance_sessions s ON s.id=a.session_id AND s.organization_id=a.organization_id
 CROSS JOIN LATERAL (SELECT LOWER(REGEXP_REPLACE(a.status,'[ _-]','','g')) AS status) normalized
 WHERE a.organization_id=$1 AND a.created_at >= ($2::date::timestamp AT TIME ZONE $3)
   AND a.created_at < (($2::date+1)::timestamp AT TIME ZONE $3)
   AND normalized.status <> 'scheduled'
)`;
const filters = new Set(["all","answered","no_answer","failed","other","duration"]);
function validDate(value) {
 return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+"T00:00:00Z")) && new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;
}
function parseCallAnalyticsQuery(query) {
 const date=String(query.date||"");
 const outcome=String(query.outcome||"all");
 const hour=query.hour==null||query.hour===""?null:Number(query.hour);
 const page=Number(query.page??0);
 const limit=Number(query.limit??25);
 if(!validDate(date)||!filters.has(outcome)||(hour!==null&&(!Number.isInteger(hour)||hour<0||hour>23))||!Number.isSafeInteger(page)||page<0||page>100000||!Number.isInteger(limit)||limit<1||limit>100) return null;
 return {date,outcome,hour,page,limit};
}
async function getCallAnalytics(pool, organizationId, {date,timeZone}) {
 const args=[organizationId,date,timeZone];
 const [summary,hourly,dispatch]=await Promise.all([
   pool.query(attemptCte+` SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE outcome='answered')::int AS answered,
     COUNT(*) FILTER(WHERE outcome='no_answer')::int AS no_answer,COUNT(*) FILTER(WHERE outcome='failed')::int AS failed,
     COUNT(*) FILTER(WHERE outcome='other')::int AS other,
     COUNT(*) FILTER(WHERE outcome='answered' AND duration_seconds IS NOT NULL AND duration_seconds>=0)::int AS duration_samples,
     AVG(duration_seconds) FILTER(WHERE outcome='answered' AND duration_seconds IS NOT NULL AND duration_seconds>=0)::float8 AS average_duration
     FROM attempts`,args),
   pool.query(attemptCte+` SELECT hour,COUNT(*)::int AS total,COUNT(*) FILTER(WHERE outcome='answered')::int AS answered,
     COUNT(*) FILTER(WHERE outcome='no_answer')::int AS no_answer,COUNT(*) FILTER(WHERE outcome='failed')::int AS failed,
     COUNT(*) FILTER(WHERE outcome='other')::int AS other FROM attempts GROUP BY hour ORDER BY hour`,args),
   pool.query(`SELECT COUNT(*)::int AS measured,
     COUNT(*) FILTER(WHERE j.dispatch_started_at<=j.run_at+INTERVAL '60 seconds')::int AS on_time,
     AVG(GREATEST(0,EXTRACT(EPOCH FROM (j.dispatch_started_at-j.run_at))))::float8 AS average_delay
     FROM attendance_jobs j JOIN attendance_sessions s ON s.id::text=j.payload->>'sessionId'
     WHERE s.organization_id=$1 AND j.job_type='place_call' AND j.dispatch_started_at IS NOT NULL
       AND j.run_at>=($2::date::timestamp AT TIME ZONE $3) AND j.run_at<(($2::date+1)::timestamp AT TIME ZONE $3)`,args),
 ]);
 return {summary:summary.rows[0],hourly:hourly.rows,dispatch:dispatch.rows[0]};
}
async function listCallAnalytics(pool,organizationId,{date,timeZone,outcome,hour,page,limit}) {
 const args=[organizationId,date,timeZone,outcome,hour,limit,page*limit];
 const where=` WHERE ($4='all' OR ($4='duration' AND outcome='answered' AND duration_seconds>=0) OR outcome=$4) AND ($5::int IS NULL OR hour=$5)`;
 const [rows,count]=await Promise.all([
   pool.query(attemptCte+" SELECT * FROM attempts"+where+" ORDER BY created_at DESC,id LIMIT $6 OFFSET $7",args),
   pool.query(attemptCte+" SELECT COUNT(*)::int AS total FROM attempts"+where,args.slice(0,5)),
 ]);
 return {items:rows.rows,total:count.rows[0]?.total||0};
}
async function getLiveCallQueue(pool,organizationId) {
 const [jobs,attempts]=await Promise.all([
   pool.query(`SELECT
     COUNT(*) FILTER(WHERE j.status='queued' AND j.run_at>NOW() AND COALESCE(j.dispatch_state,'') NOT IN ('pending','legacy_unverified','consumed','cancelled'))::int AS upcoming,
     COUNT(*) FILTER(WHERE j.status='queued' AND j.run_at<=NOW() AND COALESCE(j.dispatch_state,'') NOT IN ('pending','legacy_unverified','consumed','cancelled'))::int AS due,
     COUNT(*) FILTER(WHERE j.status='queued' AND j.run_at<NOW()-INTERVAL '60 seconds' AND COALESCE(j.dispatch_state,'') NOT IN ('pending','legacy_unverified','consumed','cancelled'))::int AS overdue,
     COUNT(*) FILTER(WHERE j.dispatch_state='pending')::int AS pending_dispatch,
     COUNT(*) FILTER(WHERE j.dispatch_state='legacy_unverified')::int AS unverified,
     COUNT(*) FILTER(WHERE (j.status='queued' AND COALESCE(j.dispatch_state,'') NOT IN ('legacy_unverified','consumed','cancelled') OR j.dispatch_state='pending') AND CASE WHEN j.payload->>'attemptNumber' ~ '^[0-9]+$' THEN (j.payload->>'attemptNumber')::numeric>1 ELSE FALSE END)::int AS retries
     FROM attendance_jobs j JOIN attendance_sessions s ON s.id::text=j.payload->>'sessionId'
     WHERE s.organization_id=$1 AND j.job_type='place_call' AND s.session_status NOT IN ('completed','cancelled')`,[organizationId]),
   pool.query(`SELECT COUNT(*) FILTER(WHERE status IN ('placing','starting','ringing','calling','answered','in-progress','in_progress','inprogress') AND ended_at IS NULL)::int AS active,
     COUNT(*) FILTER(WHERE status='timeout_unknown' OR (provider='sarvam' AND status IN ('starting','ringing') AND ended_at IS NULL AND updated_at<=NOW()-INTERVAL '20 minutes'))::int AS reconciliation
     FROM attendance_call_attempts WHERE organization_id=$1`,[organizationId]),
 ]);
 return {...jobs.rows[0],...attempts.rows[0]};
}
async function getPerformanceAnalytics(pool,organizationId,{date,timeZone}) {
 const args=[organizationId,date,timeZone];
 const [languages,retries]=await Promise.all([
   pool.query(attemptCte+` SELECT language,COUNT(*)::int AS total,
     COUNT(*) FILTER(WHERE outcome='answered')::int AS answered,
     COUNT(*) FILTER(WHERE outcome='no_answer')::int AS no_answer,
     COUNT(*) FILTER(WHERE outcome='failed')::int AS failed
     FROM attempts GROUP BY language ORDER BY total DESC,language`,args),
   pool.query(attemptCte+`, classified AS (
     SELECT a.*,CASE WHEN a.call_target_role='care_manager' THEN 'manager'
       WHEN a.call_target_role='employee' AND EXISTS (
         SELECT 1 FROM attendance_call_attempts previous WHERE previous.organization_id=$1
          AND previous.session_id=a.session_id AND previous.stage=a.stage
          AND previous.call_target_role='employee' AND previous.attempt_number<a.attempt_number
          AND LOWER(REGEXP_REPLACE(previous.status,'[ _-]','','g'))<>'scheduled'
       ) THEN 'retry'
       WHEN a.call_target_role='employee' THEN 'first' ELSE 'other' END AS cohort
     FROM attempts a
   ) SELECT cohort,COUNT(*)::int AS total,COUNT(*) FILTER(WHERE outcome='answered')::int AS answered,
     COUNT(DISTINCT (session_id,stage))::int AS stages
     FROM classified GROUP BY cohort ORDER BY cohort`,args)
 ]);
 return {languages:languages.rows,retries:retries.rows};
}
module.exports={parseCallAnalyticsQuery,getCallAnalytics,listCallAnalytics,getLiveCallQueue,getPerformanceAnalytics};
