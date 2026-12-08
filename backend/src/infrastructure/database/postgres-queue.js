"use strict";

function backoffMilliseconds(attemptNumber, { initialMs = 5 * 60_000, multiplier = 1.2, maxMs = 30 * 60_000 } = {}) {
  const exponent = Math.max(0, Number(attemptNumber) - 1);
  return Math.min(maxMs, Math.round(initialMs * Math.pow(multiplier, exponent)));
}

async function isMoreThanOneMinuteInFuture(client, runAt) {
  const result = await client.query(
    "SELECT $1::timestamptz > NOW() + INTERVAL '60 seconds' AS is_future", [runAt],
  );
  return result.rows?.[0]?.is_future === true;
}

class PostgresJobQueue {
  constructor(pool, { leaseMs = 60_000, defaultMaxAttempts = 8, retry = {} } = {}) {
    if (!pool?.connect) throw new Error("A PostgreSQL pool with connect() is required");
    this.pool = pool;
    this.leaseMs = leaseMs;
    this.defaultMaxAttempts = defaultMaxAttempts;
    this.retry = retry;
    this.nativePublisher = require('../queue/native-task-publisher').createNativeTaskPublisher({ pool });
  }

  async getDatabaseTime() {
    const result = await this.pool.query("SELECT NOW() AS database_time");
    const value = result.rows?.[0]?.database_time;
    if (!value) throw new Error("Database clock query returned no timestamp");
    return new Date(value);
  }

  async transaction(operation) {
    if (typeof operation !== "function") throw new Error("A transaction operation is required");
    const client = await this.pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      if (this.nativePublisher) await client.query("SET LOCAL attendance.native_tasks = 'on'");
      result = await operation(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    // Publication is after commit and outside the DB lease. Failure cannot
    // undo committed work: reconciliation will replay the durable intent.
    if (this.nativePublisher) {
      try { await this.nativePublisher.flush(); }
      catch (error) { console.error("[native-tasks] outbox flush failed", { code: String(error.code || "flush_failed").slice(0,80) }); }
    }
    return result;
  }

  async enqueue(jobType, payload, { idempotencyKey, runAt = new Date(), maxAttempts = this.defaultMaxAttempts, client, skipIfPast = false } = {}) {
    if (!jobType || !idempotencyKey) throw new Error("jobType and idempotencyKey are required");
    // The durable job and its EventBridge schedule intent must commit together.
    if (!client) return this.transaction((tx) => this.enqueue(jobType, payload, { idempotencyKey, runAt, maxAttempts, client: tx, skipIfPast }));
    const result = await client.query(
      `INSERT INTO attendance_jobs (job_type, payload, idempotency_key, run_at, max_attempts)
       SELECT $1, $2::jsonb, $3, $4, $5
       WHERE NOT $6::boolean OR $4::timestamptz > NOW()
         OR EXISTS (SELECT 1 FROM attendance_jobs WHERE idempotency_key=$3)
       ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
       RETURNING *`,
      [jobType, JSON.stringify(payload || {}), idempotencyKey, runAt, maxAttempts, skipIfPast],
    );
    const job = result.rows[0];
    if (!job || this.nativePublisher) return job;
    const shouldSchedule = job.status === "queued" && await isMoreThanOneMinuteInFuture(client, job.run_at);
    if (shouldSchedule) {
      await client.query(
        `INSERT INTO attendance_schedule_outbox(job_id, action, run_at, status, available_at)
         VALUES($1,'upsert',$2,'pending',NOW())
         ON CONFLICT(job_id) DO UPDATE SET action='upsert',run_at=EXCLUDED.run_at,status='pending',attempts=0,
           available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()`,
        [job.id, job.run_at],
      );
    } else {
      await client.query(
        `UPDATE attendance_schedule_outbox SET action='delete',run_at=NULL,status='pending',attempts=0,
           available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW() WHERE job_id=$1`,
        [job.id],
      );
    }
    return job;
  }

  async reschedule(jobId, runAt = new Date()) {
    return this.transaction(async (client) => {
      const result = await client.query(
        `UPDATE attendance_jobs SET run_at=LEAST(run_at,$2), updated_at=NOW()
         WHERE id=$1 AND status='queued' RETURNING id,run_at`, [jobId, runAt],
      );
      if (!result.rowCount) return false;
      if (this.nativePublisher) return true;
      const { id, run_at: scheduledAt } = result.rows[0];
      if (await isMoreThanOneMinuteInFuture(client, scheduledAt)) {
        await client.query(
          `INSERT INTO attendance_schedule_outbox(job_id,action,run_at,status,available_at)
           VALUES($1,'upsert',$2,'pending',NOW())
           ON CONFLICT(job_id) DO UPDATE SET action='upsert',run_at=EXCLUDED.run_at,status='pending',attempts=0,
             available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()`, [id, scheduledAt],
        );
      } else {
        await client.query(`UPDATE attendance_schedule_outbox SET action='delete',run_at=NULL,status='pending',attempts=0,available_at=NOW(),lease_until=NULL,updated_at=NOW() WHERE job_id=$1`, [id]);
      }
      return true;
    });
  }

  async claimScheduleOutbox(limit = 50) {
    const result = await this.pool.query(
      `WITH candidates AS (
         SELECT job_id FROM attendance_schedule_outbox
         WHERE (status='pending' AND available_at<=NOW()) OR (status='processing' AND lease_until<NOW())
         ORDER BY available_at,updated_at FOR UPDATE SKIP LOCKED LIMIT $1
       )
       UPDATE attendance_schedule_outbox o SET status='processing',attempts=o.attempts+1,
         lease_until=NOW()+INTERVAL '60 seconds',updated_at=NOW()
       FROM candidates c WHERE o.job_id=c.job_id RETURNING o.*`, [limit],
    );
    return result.rows;
  }

  async markScheduleOutboxDelivered(jobId, action) {
    if (action === "delete") {
      await this.pool.query("DELETE FROM attendance_schedule_outbox WHERE job_id=$1", [jobId]);
      return;
    }
    await this.pool.query(
      `UPDATE attendance_schedule_outbox SET status='delivered',lease_until=NULL,last_error=NULL,
         reconciled_at=NOW(),updated_at=NOW() WHERE job_id=$1`, [jobId],
    );
  }

  async markScheduleOutboxFailed(jobId, error, attempts = 1) {
    const delay = Math.min(3600, 5 * (2 ** Math.min(10, Math.max(0, attempts - 1))));
    await this.pool.query(
      `UPDATE attendance_schedule_outbox SET status='pending',available_at=NOW()+($2 * INTERVAL '1 second'),
         lease_until=NULL,last_error=$3,updated_at=NOW() WHERE job_id=$1`,
      [jobId, delay, String(error?.message || error || "schedule write failed").slice(0, 1000)],
    );
  }

  async listFutureJobsNeedingSchedule(limit = 100) {
    const result = await this.pool.query(
      `SELECT j.id,j.run_at FROM attendance_jobs j
       LEFT JOIN attendance_schedule_outbox o ON o.job_id=j.id
       WHERE j.status='queued' AND j.run_at>NOW()+INTERVAL '60 seconds'
         AND (o.job_id IS NULL OR (o.status='delivered' AND (o.reconciled_at IS NULL OR o.reconciled_at<NOW()-INTERVAL '6 hours')))
       ORDER BY j.run_at LIMIT $1`, [limit],
    );
    return result.rows;
  }

  async claim(workerId, { jobTypes = null, jobId = null, generation = null } = {}) {
    if (jobTypes !== null && (!Array.isArray(jobTypes) || jobTypes.length === 0 || jobTypes.some(type => typeof type !== "string" || !type))) {
      throw new Error("jobTypes must be a non-empty array of job type strings");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `WITH candidate AS (
           SELECT id FROM attendance_jobs
           WHERE ((status = 'queued' AND run_at <= NOW())
              OR (status = 'running' AND lease_until < NOW()))
             AND native_wait_provider IS NULL
             AND ($3::text[] IS NULL OR job_type = ANY($3::text[]))
             AND ($4::uuid IS NULL OR id=$4)
             AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM attendance_native_task_outbox o WHERE o.job_id=attendance_jobs.id AND o.generation=$5))
             -- Native deliveries must not reclaim an ambiguous provider dispatch.
             -- The recovery listener quarantines it without initiating another call.
             AND ($5::uuid IS NULL OR (attempts<max_attempts AND
               (job_type<>'place_call' OR (dispatch_owner IS NULL AND dispatch_state IS DISTINCT FROM 'legacy_unverified'))))
           ORDER BY run_at, created_at
           FOR UPDATE SKIP LOCKED LIMIT 1
         )
         UPDATE attendance_jobs j SET status = 'running', attempts = j.attempts + 1,
           lease_owner = $1, lease_until = NOW() + ($2 * INTERVAL '1 millisecond'), updated_at = NOW()
         FROM candidate WHERE j.id = candidate.id RETURNING j.*`,
        [workerId, this.leaseMs, jobTypes, jobId, generation],
      );
      await client.query("COMMIT");
      return result.rows[0] || null;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  // Persist the delivery intent before the external createTask call. A crash
  // after creation is retried with the same deterministic Cloud Tasks name.
  async beginCallDispatch(jobId, workerId) {
    return this.transaction(async client => {
      const jobResult = await client.query(
        "SELECT payload,dispatch_state FROM attendance_jobs WHERE id=$1 AND job_type='place_call' AND status='running' AND lease_owner=$2",
        [jobId, workerId],
      );
      const job = jobResult.rows[0];
      if (!job) throw new Error("Call dispatch job lease is invalid");
      const { sessionId, stage } = job.payload;
      if (!sessionId || !["check_in","check_out"].includes(stage)) throw Object.assign(new Error("Invalid call job identity"), { retryable: false });
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`attendance-dispatch:${sessionId}:${stage}`]);
      if (["consumed","cancelled"].includes(job.dispatch_state)) return "skip";
      const other = await client.query(
        `SELECT 1 FROM attendance_jobs WHERE id<>$1 AND job_type='place_call'
         AND payload->>'sessionId'=$2 AND payload->>'stage'=$3
         AND dispatch_state IN ('pending','legacy_unverified') LIMIT 1`, [jobId, sessionId, stage],
      );
      if (job.dispatch_state === "legacy_unverified" || other.rowCount) {
        // Retain this durable job without consuming its retry budget. Do not
        // create more Cloud Tasks for a blocked stage.
        const deferred = await client.query(
          `UPDATE attendance_jobs SET status='queued',run_at=NOW()+INTERVAL '90 seconds',
           attempts=GREATEST(attempts-1,0),lease_owner=NULL,lease_until=NULL,updated_at=NOW()
           WHERE id=$1 AND status='running' AND lease_owner=$2 RETURNING run_at`, [jobId, workerId],
        );
        if (!deferred.rowCount) throw new Error("Call dispatch job lease was lost");
        if (this.nativePublisher) return "deferred";
        await client.query(
          `INSERT INTO attendance_schedule_outbox(job_id,action,run_at,status,available_at)
           VALUES($1,'upsert',$2,'pending',NOW())
           ON CONFLICT(job_id) DO UPDATE SET action='upsert',run_at=EXCLUDED.run_at,status='pending',attempts=0,
             available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()`, [jobId, deferred.rows[0].run_at],
        );
        return "deferred";
      }
      const result = await client.query(
        `UPDATE attendance_jobs SET dispatch_state=COALESCE(dispatch_state,'pending'),
           dispatch_started_at=COALESCE(dispatch_started_at,NOW()),updated_at=NOW()
         WHERE id=$1 AND job_type='place_call' AND status='running' AND lease_owner=$2
           AND (dispatch_state IS NULL OR dispatch_state IN ('pending','consumed','cancelled'))
         RETURNING dispatch_state`, [jobId, workerId],
      );
      if (!result.rowCount) throw new Error("Call dispatch job lease or state is invalid");
      return result.rows[0].dispatch_state === "pending" ? "dispatch" : "skip";
    });
  }

  // Native execution must carry the exact current job lease owner. Legacy
  // EventBridge delivery still supports dispatch of an already-completed job.
  async claimCallDispatch(jobId, owner, workerId = null) {
    const result = await this.pool.query(
      `WITH candidate AS (
         SELECT j.id,j.dispatch_owner IS NOT NULL AS reclaimed
         FROM attendance_jobs j WHERE j.id=$1 AND j.job_type='place_call' AND j.dispatch_state='pending'
           AND (($3::text IS NULL AND (j.dispatch_owner IS NULL OR j.dispatch_lease_until<=NOW()))
             OR ($3::text IS NOT NULL AND j.status='running' AND j.lease_owner=$3
                 AND j.lease_until>NOW() AND j.dispatch_owner IS NULL))
           AND NOT EXISTS (
             SELECT 1 FROM attendance_jobs old WHERE old.id<>j.id AND old.job_type='place_call'
               AND old.payload->>'sessionId'=j.payload->>'sessionId' AND old.payload->>'stage'=j.payload->>'stage'
               AND old.dispatch_state='legacy_unverified'
           )
         FOR UPDATE
       )
       UPDATE attendance_jobs j SET dispatch_owner=$2,
         dispatch_lease_until=NOW()+INTERVAL '5 minutes',updated_at=NOW()
       FROM candidate c WHERE j.id=c.id RETURNING j.payload,c.reclaimed`, [jobId, owner, workerId],
    );
    if (result.rowCount) return { state: "claimed", payload: result.rows[0].payload, reclaimed: result.rows[0].reclaimed === true };
    const existing = await this.pool.query(
      "SELECT dispatch_state FROM attendance_jobs WHERE id=$1 AND job_type='place_call'", [jobId],
    );
    const state = existing.rows[0]?.dispatch_state;
    return { state: ["consumed", "cancelled"].includes(state) ? state : "unavailable" };
  }

  async finishCallDispatch(jobId, owner, consumed) {
    const result = await this.pool.query(
      `UPDATE attendance_jobs SET dispatch_state=CASE WHEN $3 THEN 'consumed' ELSE 'pending' END,
         dispatch_finished_at=CASE WHEN $3 THEN NOW() ELSE NULL END,
         dispatch_owner=NULL,dispatch_lease_until=NULL,updated_at=NOW()
       WHERE id=$1 AND dispatch_owner=$2 AND dispatch_state='pending' RETURNING id`,
      [jobId, owner, consumed],
    );
    if (!result.rowCount) throw new Error("Call dispatch execution lease was lost");
  }

  async complete(jobId, workerId) {
    await this.transaction(async (client) => {
      const result = await client.query(
        `UPDATE attendance_jobs SET status='done', completed_at=NOW(), lease_owner=NULL,
         lease_until=NULL, last_error=NULL, updated_at=NOW()
         WHERE id=$1 AND status='running' AND lease_owner=$2 RETURNING id`, [jobId, workerId],
      );
      if (!result.rowCount) throw new Error(`Job ${jobId} is no longer leased by ${workerId}`);
      await client.query(
        `UPDATE attendance_schedule_outbox SET action='delete',run_at=NULL,status='pending',attempts=0,
           available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW() WHERE job_id=$1`, [jobId],
      );
    });
  }

  async fail(job, workerId, error) {
    const message = String(error?.message || error || "Job failed").slice(0, 4000);
    const dead = error?.retryable === false || job.attempts >= job.max_attempts;
    const delayMs = backoffMilliseconds(job.attempts, this.retry);
    await this.transaction(async (client) => {
      const result = await client.query(
        `UPDATE attendance_jobs SET
         status=CASE WHEN $6::boolean AND job_type='place_call' AND dispatch_state='pending' AND dispatch_owner IS NOT NULL THEN 'dead' ELSE $3 END,
         run_at=CASE WHEN $3='queued' AND NOT ($6::boolean AND job_type='place_call' AND dispatch_state IS NOT DISTINCT FROM 'pending' AND dispatch_owner IS NOT NULL)
            THEN NOW() + ($4 * INTERVAL '1 millisecond') ELSE run_at END,
         dispatch_state=CASE WHEN $6::boolean AND job_type='place_call' AND dispatch_state='pending' AND dispatch_owner IS NOT NULL THEN 'legacy_unverified' ELSE dispatch_state END,
         dispatch_owner=CASE WHEN $6::boolean AND job_type='place_call' AND dispatch_state='pending' AND dispatch_owner IS NOT NULL THEN NULL ELSE dispatch_owner END,
         dispatch_lease_until=CASE WHEN $6::boolean AND job_type='place_call' AND dispatch_state='pending' AND dispatch_owner IS NOT NULL THEN NULL ELSE dispatch_lease_until END,
         lease_owner=NULL, lease_until=NULL,
         last_error=CASE WHEN $6::boolean AND job_type='place_call' AND dispatch_state='pending' AND dispatch_owner IS NOT NULL THEN 'native_dispatch_reconciliation_required' ELSE $5 END,
         updated_at=NOW()
         WHERE id=$1 AND status='running' AND lease_owner=$2 RETURNING id,run_at,status`,
        [job.id, workerId, dead ? "dead" : "queued", delayMs, message, Boolean(this.nativePublisher)],
      );
      if (!result.rowCount) throw new Error(`Job ${job.id} is no longer leased by ${workerId}`);
      const updated = result.rows[0];
      if (this.nativePublisher) return;
      if (updated.status === "queued" && await isMoreThanOneMinuteInFuture(client, updated.run_at)) {
        await client.query(
          `INSERT INTO attendance_schedule_outbox(job_id,action,run_at,status,available_at)
           VALUES($1,'upsert',$2,'pending',NOW())
           ON CONFLICT(job_id) DO UPDATE SET action='upsert',run_at=EXCLUDED.run_at,status='pending',attempts=0,
             available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()`, [updated.id, updated.run_at],
        );
      } else {
        await client.query(
          `UPDATE attendance_schedule_outbox SET action='delete',run_at=NULL,status='pending',attempts=0,
             available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW() WHERE job_id=$1`, [job.id],
        );
      }
    });
  }

  async deferNativeCall(job, workerId, owner, { waitForCapacity, maxConcurrentCalls, providerKey="sarvam", retryAfterMs=1000 }) {
    return this.transaction(async client => {
      let park = false;
      if (waitForCapacity) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["attendance-native-capacity:"+providerKey]);
        const count = await client.query("SELECT COUNT(*)::int AS active FROM outbound_call_slots WHERE provider_key=$1", [providerKey]);
        park = count.rows[0].active >= maxConcurrentCalls;
      }
      // Keep the same job and dispatch identity. The next generation will
      // run only after a capacity wakeup or a provider rate-delay expires.
      const result = await client.query(
        `UPDATE attendance_jobs SET status='queued',native_wait_provider=$4,
          run_at=NOW()+($5*INTERVAL '1 millisecond'),attempts=GREATEST(attempts-1,0),
          lease_owner=NULL,lease_until=NULL,dispatch_owner=NULL,dispatch_lease_until=NULL,updated_at=NOW()
          WHERE id=$1 AND status='running' AND lease_owner=$2 AND dispatch_owner=$3 AND dispatch_state='pending' RETURNING id`,
        [job.id,workerId,owner,park ? providerKey : null,park || waitForCapacity ? 0 : Math.max(250,retryAfterMs)]);
      if (!result.rowCount) throw new Error("Native call dispatch lease lost during deferral");
      return park;
    });
  }

  async reconcileNativeCapacity(maxConcurrentCalls, providerKey="sarvam") {
    return this.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["attendance-native-capacity:"+providerKey]);
      const result = await client.query(
        `UPDATE attendance_jobs SET native_wait_provider=NULL,run_at=NOW(),updated_at=NOW()
          WHERE id IN (SELECT id FROM attendance_jobs WHERE status='queued' AND native_wait_provider=$1
            ORDER BY run_at,created_at FOR UPDATE SKIP LOCKED
            LIMIT GREATEST(0,$2-(SELECT COUNT(*)::int FROM outbound_call_slots WHERE provider_key=$1)))`,
        [providerKey,maxConcurrentCalls]);
      return result.rowCount;
    });
  }

  async nativeDeliveryState(jobId, generation) {
    const result = await this.pool.query("SELECT j.status FROM attendance_jobs j JOIN attendance_native_task_outbox o ON o.job_id=j.id WHERE j.id=$1 AND o.generation=$2", [jobId,generation]);
    return result.rows[0]?.status || null;
  }

  async heartbeat(jobId, workerId) {
    const result = await this.pool.query(
      `UPDATE attendance_jobs SET lease_until=NOW() + ($3 * INTERVAL '1 millisecond'), updated_at=NOW()
       WHERE id=$1 AND status='running' AND lease_owner=$2 RETURNING id`,
      [jobId, workerId, this.leaseMs],
    );
    return result.rowCount === 1;
  }
}

module.exports = { PostgresJobQueue, backoffMilliseconds };
