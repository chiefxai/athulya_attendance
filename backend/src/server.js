"use strict";

const express = require("express");
const { createAuthRouter } = require("./api/auth-router");
const http = require("node:http");
const {
  createCallServiceRouter,
  createPostgresPool,
  PostgresRepository,
  PostgresJobQueue,
  createRecordingStore,
  loadConfig,
  createAttendanceHandlers,
  createOrganizationSarvamClient,
  createChiefVoiceClient,
  createAttendanceBackendClient,
} = require("./index");
const { decryptSecret } = require("./infrastructure/integrations/athulya-platform");

async function main() {
  const organizationId = process.env.DEFAULT_ORGANIZATION_ID;
  if (!organizationId) throw new Error("DEFAULT_ORGANIZATION_ID is required for standalone API mode");

  const config = loadConfig();
  const pool = createPostgresPool();
  const repository = new PostgresRepository(pool);
  const queue = new PostgresJobQueue(pool, {
    leaseMs: config.worker.leaseMs,
    defaultMaxAttempts: config.worker.maxAttempts,
    retry: config.worker.retry,
  });
  const recordings = createRecordingStore();
  let placeCallHandler = null;
  if (process.env.CALL_TASK_EXECUTION_OWNER !== "worker") {
    const provider = process.env.CALL_PROVIDER || "sarvam";
    const callProvider = provider === "sarvam" ? createOrganizationSarvamClient({ repository, organizationId }) : createChiefVoiceClient({
      apiKeyProvider: async () => {
        const settings = await repository.getOrganizationCallSettings(organizationId);
        return settings.encryptedChiefVoiceApiKey ? decryptSecret(settings.encryptedChiefVoiceApiKey) : process.env.CHIEFVOICE_API_KEY;
      },
    });
    const handlers = createAttendanceHandlers({
      repository, queue, chiefvoice: callProvider, recordings,
      backend: createAttendanceBackendClient(), retry: config.callRetry, capacity: config.callCapacity,
    });
    placeCallHandler = handlers.place_call;
  }
  const router = createCallServiceRouter({ express, repository, queue, recordings, placeCallHandler });
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.get(["/healthz", "/health-check"], (_req, res) => res.json({ status: "ok" }));
  app.use("/api/auth", createAuthRouter({ express, repository }));
  // Platform integrations authenticate with service keys; the web UI uses HttpOnly session cookies.
  app.use("/api/call-service/webhooks/sarvam", express.json({ limit: "2mb" }));
  app.use("/api/call-service", router);

  const server = http.createServer(app);
  server.on("error", (error) => console.error("[attendance-api] server error", error.message));
  pool.on("error", (error) => console.error("[attendance-api] postgres pool error", error.message));

  const port = Number(process.env.PORT || 3000);
  const host = process.env.API_BIND_HOST || "127.0.0.1";
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  console.log(`[attendance-api] listening on ${host}:${port} for organization ${organizationId}`);

  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.log(`[attendance-api] received ${signal}; shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("[attendance-api] failed to start", error);
  process.exitCode = 1;
});
