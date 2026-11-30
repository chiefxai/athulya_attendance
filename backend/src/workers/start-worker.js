"use strict";

require("dotenv/config");
const { createScheduledMaintenanceHandler } = require("./scheduled-maintenance");

const {
  createAttendanceHandlers,
  createS3CompatibleRecordingStore,
  createPostgresPool,
  createChiefVoiceClient,
  createSarvamClient,
  loadConfig,
  PostgresJobQueue,
  PostgresRepository,
  startWorkers,
  createAttendanceBackendClient,
  createCloudTasksDispatcher,
  createAthulyaScheduleSyncHandler,
  createAthulyaAttendanceClient,
  latestDueAthulyaSyncSlot,
} = require("../index");
const { decryptSecret } = require("../infrastructure/integrations/athulya-platform");

async function main() {
  const config = loadConfig();
  const pool = createPostgresPool();
  const repository = new PostgresRepository(pool);
  const queue = new PostgresJobQueue(pool, {
    leaseMs: config.worker.leaseMs,
    defaultMaxAttempts: config.worker.maxAttempts,
    retry: config.worker.retry,
  });
  const provider = process.env.CALL_PROVIDER || "sarvam";
  const chiefvoice = provider === "sarvam" ? createSarvamClient() : createChiefVoiceClient({
    apiKeyProvider: async () => {
      const settings = await repository.getOrganizationCallSettings(config.organizationId || process.env.DEFAULT_ORGANIZATION_ID);
      return settings.encryptedChiefVoiceApiKey
        ? decryptSecret(settings.encryptedChiefVoiceApiKey)
        : process.env.CHIEFVOICE_API_KEY;
    },
  });
  const recordings = createS3CompatibleRecordingStore();
  const backend = createAttendanceBackendClient();
  const athulyaAttendanceClient = createAthulyaAttendanceClient({ repository });
  const handlers = createAttendanceHandlers({
    repository,
    queue,
    chiefvoice,
    recordings,
    backend,
    athulyaAttendanceClient,
    retry: config.callRetry,
    capacity: config.callCapacity,
    additionalHandlers: {
      sync_athulya_schedules: createAthulyaScheduleSyncHandler({ repository, queue }),
      scheduled_maintenance: createScheduledMaintenanceHandler({ repository, queue, callRetry: config.callRetry }),
    },
  });
  const callDispatcher = process.env.CALL_TASK_TARGET_URL ? createCloudTasksDispatcher() : null;
  const worker = startWorkers({ queue, handlers, dispatchCall: callDispatcher?.dispatch, ...config.worker });
  let stopping = false;
  pool.on("error", (error) => console.error("[attendance-worker] postgres pool error", error.message));
  console.log(`[attendance-worker] started ${worker.workerIds.length} consumers`);


  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.log(`[attendance-worker] received ${signal}; shutting down`);
    await worker.stop();
    await pool.end();
    process.exit(0);
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("[attendance-worker] failed to start", error);
  process.exitCode = 1;
});

