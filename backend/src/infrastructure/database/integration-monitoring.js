"use strict";
const statuses=["pending","processing","synced","failed","retry_scheduled","awaiting_api_specification"];
const deliveryWhere = ` WHERE e.organization_id=$1
 AND e.event_at>=($2::date::timestamp AT TIME ZONE $3)
 AND e.event_at<(($2::date+1)::timestamp AT TIME ZONE $3)`;
function parseIntegrationQuery(query) {
 const date=String(query.date||"");
 const status=String(query.status||"all");
 const page=Number(query.page??0), limit=Number(query.limit??25);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+"T00:00:00Z"))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date||!["all",...statuses].includes(status)||!Number.isSafeInteger(page)||page<0||page>100000||!Number.isInteger(limit)||limit<1||limit>100)return null;
 return {date,status,page,limit};
}
async function getIntegrationDelivery(pool,organizationId,{date,timeZone}) {
 const {rows}=await pool.query(`SELECT COUNT(*)::int AS total,
 COUNT(*) FILTER(WHERE status='synced')::int AS synced,
 COUNT(*) FILTER(WHERE status='failed')::int AS failed,
 COUNT(*) FILTER(WHERE status='pending')::int AS pending,
 COUNT(*) FILTER(WHERE status='processing')::int AS processing,
 COUNT(*) FILTER(WHERE status='retry_scheduled')::int AS retry_scheduled,
 COUNT(*) FILTER(WHERE status='awaiting_api_specification')::int AS awaiting_api_specification
 FROM athulya_attendance_submissions e`+deliveryWhere,[organizationId,date,timeZone]);
 return rows[0];
}
async function listIntegrationDelivery(pool,organizationId,{date,timeZone,status,page,limit}) {
 const args=[organizationId,date,timeZone,status];
 const where=deliveryWhere+" AND ($4='all' OR e.status=$4)";
 const [items,count]=await Promise.all([
 pool.query(`SELECT e.id,e.event_type AS "eventType",e.event_at AS "eventAt",e.status,e.attempt_count AS "attemptCount",
 e.response_code AS "responseCode",e.next_attempt_at AS "nextAttemptAt",e.updated_at AS "updatedAt",
 s.athulya_schedule_id AS "scheduleId",s.patient_name AS "patientName",e.caregiver_id AS "caregiverId"
 FROM athulya_attendance_submissions e LEFT JOIN athulya_schedules s ON s.id=e.schedule_id AND s.organization_id=e.organization_id`+where+" ORDER BY e.event_at DESC,e.id LIMIT $5 OFFSET $6",[...args,limit,page*limit]),
 pool.query("SELECT COUNT(*)::int AS total FROM athulya_attendance_submissions e"+where,args)
 ]);
 return {items:items.rows,total:count.rows[0]?.total||0};
}
async function getIntegrationActivity(pool,organizationId) {
 const [sync,provider,delivery]=await Promise.all([
 pool.query(`SELECT id,status,started_at AS "startedAt",completed_at AS "completedAt",
 records_received AS "recordsReceived",records_upserted AS "recordsUpserted",
 filters->>'sync_source' AS "syncSource",filters->>'sync_scope' AS "syncScope"
 FROM athulya_sync_runs WHERE organization_id=$1 ORDER BY started_at DESC,id DESC LIMIT 5`,[organizationId]),
 pool.query(`SELECT
 (SELECT MAX(created_at) FROM attendance_audit_events WHERE organization_id=$1 AND event_type='call_provider.status' AND event_data->>'provider'='sarvam') AS "lastRecordedStatus",
 COUNT(*) FILTER(WHERE status='placement_failed' AND created_at>=NOW()-INTERVAL '24 hours')::int AS "placementFailures24h",
 COUNT(*) FILTER(WHERE status='timeout_unknown' OR (status IN ('starting','ringing') AND ended_at IS NULL AND updated_at<=NOW()-INTERVAL '20 minutes'))::int AS "needsReconciliation"
 FROM attendance_call_attempts WHERE organization_id=$1 AND provider='sarvam'`,[organizationId]),
 pool.query(`SELECT MAX(updated_at) FILTER(WHERE status='synced') AS "lastSuccessfulDelivery",
 COUNT(*) FILTER(WHERE status='failed')::int AS "failedBacklog",
 COUNT(*) FILTER(WHERE status='retry_scheduled')::int AS "retryBacklog"
 FROM athulya_attendance_submissions WHERE organization_id=$1`,[organizationId])
 ]);
 return {syncRuns:sync.rows,provider:provider.rows[0],delivery:delivery.rows[0]};
}
function providerConfigured(settings) {
 const fields=["orgId","workspaceId","appId","connectionId","agentPhoneNumber"];
 const version=Number(settings.sarvam?.appVersion);
 return Boolean(settings.sarvamApiKeyConfigured&&fields.every(key=>String(settings.sarvam?.[key]||"").trim())&&Number.isInteger(version)&&version>=1);
}
module.exports={parseIntegrationQuery,getIntegrationDelivery,listIntegrationDelivery,getIntegrationActivity,providerConfigured};
