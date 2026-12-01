"use strict";

module.exports = {
  sarvamWebhook: require("./functions/sarvam-webhook").sarvamWebhook,
  athulyaScheduleSync: require("./functions/athulya-schedule-sync").athulyaScheduleSync,
  // HTTP API and recording management
  ...require("./api/call-service-router"),
  ...require("./recording/manager"),

  // Attendance domain and async processing
  ...require("./domain/attendance/workflow"),
  ...require("./domain/repository-contract"),
  ...require("./workers/worker-runner"),

  // Infrastructure adapters
  ...require("./infrastructure/database/postgres-pool"),
  ...require("./infrastructure/database/postgres-repository"),
  ...require("./infrastructure/database/postgres-queue"),
  ...require("./infrastructure/queue/cloud-tasks-dispatcher"),
  ...require("./infrastructure/queue/eventbridge-schedule-client"),
  ...require("./infrastructure/storage/s3-recordings"),
  ...require("./infrastructure/storage/gcs-recordings"),
  ...require("./infrastructure/integrations/attendance-backend-client"),
  ...require("./infrastructure/integrations/athulya-platform"),
  ...require("./infrastructure/integrations/athulya-attendance-client"),
  ...require("./infrastructure/integrations/chiefvoice-client"),
  ...require("./infrastructure/integrations/sarvam-client"),
  ...require("./config"),
};
