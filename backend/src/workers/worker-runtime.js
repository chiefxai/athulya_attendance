"use strict";

const {
  createAttendanceHandlers,
  createRecordingStore,
  createPostgresPool,
  createChiefVoiceClient,
  createOrganizationSarvamClient,
  loadConfig,
  PostgresJobQueue,
  PostgresRepository,
  createAttendanceBackendClient,
  createCloudTasksDispatcher,
  createAthulyaScheduleSyncHandler,
  createEventBridgeScheduleClient,
  createAthulyaAttendanceClient,
} = require("../index");
const { createScheduledMaintenanceHandler } = require("./scheduled-maintenance");
const { createNativeCallVerification } = require("./native-call-verification");
const { createNativeFollowupHandler } = require("./native-followup-handler");
const { decryptSecret } = require("../infrastructure/integrations/athulya-platform");

function createWorkerRuntime({ pool = createPostgresPool() } = {}) {
  const config = loadConfig();
  const repository = new PostgresRepository(pool);
  const queue = new PostgresJobQueue(pool, {
    leaseMs: config.worker.leaseMs,
    defaultMaxAttempts: config.worker.maxAttempts,
    retry: config.worker.retry,
  });
  const provider = process.env.CALL_PROVIDER || "sarvam";
  const chiefvoice = provider === "sarvam" ? createOrganizationSarvamClient({ repository, organizationId: config.organizationId || process.env.DEFAULT_ORGANIZATION_ID }) : createChiefVoiceClient({
    apiKeyProvider: async () => {
      const settings = await repository.getOrganizationCallSettings(config.organizationId || process.env.DEFAULT_ORGANIZATION_ID);
      return settings.encryptedChiefVoiceApiKey
        ? decryptSecret(settings.encryptedChiefVoiceApiKey)
        : process.env.CHIEFVOICE_API_KEY;
    },
  });
  const recordings = createRecordingStore();
  const eventBridge = !queue.nativePublisher && process.env.AWS_SCHEDULE_MANAGER_URL
    ? createEventBridgeScheduleClient()
    : null;
  const handlers = createAttendanceHandlers({
    repository,
    queue,
    chiefvoice,
    recordings,
    backend: createAttendanceBackendClient(),
    athulyaAttendanceClient: createAthulyaAttendanceClient({ repository }),
    retry: config.callRetry,
    capacity: config.callCapacity,
    additionalHandlers: {
      sync_athulya_schedules: createAthulyaScheduleSyncHandler({ repository, queue }),
      verify_call: createNativeCallVerification({ repository, queue, provider: chiefvoice }),
      ...(process.env.ENVIRONMENT === "dev" && queue.nativePublisher ? {
        recover_native_followup: createNativeFollowupHandler({ repository, queue, callRetry: config.callRetry }),
      } : {}),
      scheduled_maintenance: createScheduledMaintenanceHandler({ repository, queue, callRetry: config.callRetry, scheduleClient: eventBridge }),
    },
  });
  const callDispatcher = !queue.nativePublisher && process.env.CALL_TASK_TARGET_URL ? createCloudTasksDispatcher() : null;

  return {
    config,
    pool,
    repository,
    queue,
    handlers,
    dispatchCall: callDispatcher?.dispatch || null,
  };
}

module.exports = { createWorkerRuntime };
