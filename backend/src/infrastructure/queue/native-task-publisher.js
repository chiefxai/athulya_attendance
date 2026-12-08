"use strict";
const crypto = require("node:crypto");

function createNativeTaskPublisher({ pool, client, env = process.env } = {}) {
  if (env.NATIVE_TASKS_ENABLED !== "true") return null;
  const project = env.GOOGLE_CLOUD_PROJECT || env.GCP_PROJECT;
  const location = env.CALL_TASK_LOCATION || env.GCP_REGION || "asia-south1";
  const origin = new URL(env.NATIVE_TASK_WORKER_ORIGIN || "");
  const invoker = env.CALL_TASK_INVOKER_SERVICE_ACCOUNT;
  const secret = env.CALL_TASK_SHARED_SECRET;
  const queues = { calls: env.NATIVE_TASK_CALL_QUEUE, jobs: env.NATIVE_TASK_JOB_QUEUE, verify: env.NATIVE_TASK_VERIFY_QUEUE };
  if (!pool || !project || !invoker || !secret || secret.length < 32 || Object.values(queues).some(v => !v)
      || origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("Native task configuration is incomplete");
  }
  client ||= new (require("@google-cloud/tasks").CloudTasksClient)();
  const queueFor = type => type === "place_call" ? queues.calls : type === "verify_call" ? queues.verify : queues.jobs;
  async function publishOne(row) {
    const queue = queueFor(row.job_type);
    const name = client.taskPath(project, location, queue, "job-" + crypto.createHash("sha256").update(row.job_id + ":" + row.generation).digest("hex"));
    const runAt = new Date(row.run_at).getTime();
    if (!Number.isFinite(runAt) || runAt > Date.now()+29*86400000) throw new Error("Task is outside the publication horizon");
    const seconds = Math.max(Math.ceil(Date.now()/1000), Math.ceil(runAt/1000));
    try {
      await client.createTask({
        parent: client.queuePath(project, location, queue),
        task: { name, scheduleTime: { seconds }, dispatchDeadline: { seconds: 540 },
          httpRequest: { httpMethod: "POST", url: origin.origin + "/api/call-service/internal/tasks/run-job",
            headers: { "Content-Type": "application/json", "X-Call-Task-Token": secret },
            body: Buffer.from(JSON.stringify({ jobId: row.job_id, generation: row.generation })).toString("base64"),
            oidcToken: { serviceAccountEmail: invoker, audience: origin.origin } } }
      }, { timeout: 8000 });
    } catch (error) {
      if (error.code !== 6 && error.code !== "ALREADY_EXISTS") throw error;
    }
  }
  async function flush(limit = 20) {
    const result = await pool.query(
      `WITH candidates AS (
        SELECT o.job_id FROM attendance_native_task_outbox o JOIN attendance_jobs j ON j.id=o.job_id
        WHERE j.status IN ('queued','running') AND j.native_wait_provider IS NULL AND o.run_at<=NOW()+INTERVAL '29 days'
          AND ((o.state='pending' AND o.available_at<=NOW()) OR (o.state='publishing' AND o.lease_until<NOW()))
        ORDER BY o.run_at,o.available_at FOR UPDATE OF o SKIP LOCKED LIMIT $1
      )
      UPDATE attendance_native_task_outbox o SET state='publishing',lease_until=NOW()+INTERVAL '5 minutes',attempts=o.attempts+1
      FROM candidates c WHERE o.job_id=c.job_id RETURNING o.*`, [limit]);
    const results = await Promise.all(result.rows.map(async row => {
      try {
        await publishOne(row);
        await pool.query(`UPDATE attendance_native_task_outbox SET state='published',published_at=NOW(),lease_until=NULL,last_error=NULL
          WHERE job_id=$1 AND generation=$2 AND state='publishing'`, [row.job_id,row.generation]);
        return true;
      } catch (error) {
        await pool.query(`UPDATE attendance_native_task_outbox SET state='pending',available_at=NOW()+($3*INTERVAL '1 second'),lease_until=NULL,last_error=$4
          WHERE job_id=$1 AND generation=$2 AND state='publishing'`,
          [row.job_id,row.generation,Math.min(3600,5*2**Math.min(9,row.attempts)),String(error.code || "publish_failed").slice(0,80)]);
        return false;
      }
    }));
    return { published: results.filter(Boolean).length, failed: results.filter(x=>!x).length };
  }
  async function reconcile(limit = 100) {
    await pool.query(`INSERT INTO attendance_native_task_outbox(job_id,job_type,run_at)
      SELECT j.id,j.job_type,j.run_at FROM attendance_jobs j
      WHERE (j.status='queued' OR (j.status='running' AND j.lease_until<NOW())) AND j.native_wait_provider IS NULL AND NOT EXISTS (SELECT 1 FROM attendance_native_task_outbox o WHERE o.job_id=j.id)
      ORDER BY j.run_at LIMIT $1 ON CONFLICT DO NOTHING`, [limit]);
    await pool.query(`UPDATE attendance_native_task_outbox o SET generation=gen_random_uuid(),state='pending',available_at=NOW(),
      published_at=NULL,lease_until=NULL,attempts=0
      FROM attendance_jobs j WHERE j.id=o.job_id AND o.state='published' AND o.published_at<NOW()-INTERVAL '15 minutes'
      AND ((j.status='queued' AND j.run_at<NOW()-INTERVAL '15 minutes') OR (j.status='running' AND j.lease_until<NOW()))`);
    return flush(limit);
  }
  return { flush, reconcile, publishOne };
}
module.exports = { createNativeTaskPublisher };
