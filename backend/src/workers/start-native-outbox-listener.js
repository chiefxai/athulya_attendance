"use strict";

const { Pool } = require("pg");
const { createNativeTaskPublisher } = require("../infrastructure/queue/native-task-publisher");
const { runNativeOutboxWakeup } = require("../infrastructure/queue/native-outbox-wakeup");
const { createNativeDeliveryRecovery } = require("../infrastructure/queue/native-delivery-recovery");
const { repairMissingNativeVerification } = require("../infrastructure/queue/native-verification-repair");
const { createNativeLeaseRecovery } = require("../infrastructure/queue/native-lease-recovery");
const { createNativeFollowupRecovery } = require("../infrastructure/queue/native-followup-recovery");

// Standalone publisher, never an HTTP worker or a call execution loop.
// Explicitly restricted to native Dev; deployment remains opt-in.
function assertDevListenerEnv(env) {
  if (env.ENVIRONMENT !== "dev" || env.NATIVE_TASKS_ENABLED !== "true" ||
      env.DEV_OUTBOX_LISTENER_ENABLED !== "true" || !env.DATABASE_URL ||
      env.GOOGLE_CLOUD_PROJECT !== "chief-voice-515315") {
    throw new Error("Native outbox listener requires explicit Dev activation");
  }
}

async function main(env = process.env) {
  assertDevListenerEnv(env);
  const config = {
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
    query_timeout: 35000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  };
  const pool = new Pool({ ...config, max: 2, application_name: "attendance-dev-outbox-publisher" });
  const listenerPool = new Pool({ ...config, max: 1, application_name: "attendance-dev-outbox-listener" });
  const signal = new AbortController();
  const stop = () => signal.abort();
  const report = error => console.error("[native-outbox] pool error", {
    code: String(error.code || "pool_failed").slice(0, 80)
  });
  pool.on("error", report);
  listenerPool.on("error", report);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    const publisher = createNativeTaskPublisher({ pool, env });
    const result = await pool.query(`
      SELECT current_database() AS database_name,
        EXISTS (
          SELECT 1 FROM pg_trigger
          WHERE tgrelid = to_regclass('attendance_native_task_outbox')
            AND tgname = 'attendance_native_outbox_notify_trigger'
            AND tgenabled IN ('O','A') AND NOT tgisinternal
        ) AS notification_ready
    `);
    if (result.rows[0]?.database_name !== "attendance_calls_dev" ||
        result.rows[0]?.notification_ready !== true) {
      throw new Error("Dev database or outbox wakeup migration is not ready");
    }
    console.info("[native-outbox] Dev publisher starting");
    const delivery = createNativeDeliveryRecovery({ pool, env });
    const leases = createNativeLeaseRecovery({ pool, env });
    const followups = createNativeFollowupRecovery({ pool, env });
    const recovery = {
      async nextDelay() {
        const deadlines = (await Promise.all([delivery.nextDelay(), leases.nextDelay(), followups.nextDelay()])).filter(v => v !== null);
        return deadlines.length ? Math.min(...deadlines) : null;
      },
      async recover() {
        await leases.recover();
        await repairMissingNativeVerification(pool);
        await followups.recover();
        return delivery.recover();
      }
    };
    await runNativeOutboxWakeup({ listenerPool, pool, publisher, recovery, signal: signal.signal });
  } finally {
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    await Promise.all([listenerPool.end(), pool.end()]);
  }
}

if (require.main === module) {
  main().catch(error => {
    // Never expose connection strings or task authentication credentials.
    console.error("[native-outbox] startup failed", { code: String(error.code || "startup_failed").slice(0, 80) });
    process.exitCode = 1;
  });
}

module.exports = { assertDevListenerEnv };
