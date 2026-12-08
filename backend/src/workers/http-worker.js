"use strict";

require("dotenv/config");
const crypto = require("node:crypto");
const express = require("express");
const { createWorkerRuntime } = require("./worker-runtime");
const { processDueJobs } = require("./worker-runner");
const { createCloudCallTaskHttpHandler } = require("../domain/attendance/cloud-call-task");
const { createNativeTaskHttpHandler } = require("./native-task-http");

async function main() {
  const runtime = createWorkerRuntime();
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.get(["/healthz", "/health-check"], (_req, res) => res.json({ status: "ok" }));

  // Cloud Tasks invokes this private Cloud Run service with OIDC plus the
  // task secret. The gateway does not expose this worker route.
  app.post("/api/call-service/internal/tasks/place-call", createCloudCallTaskHttpHandler({
    queue: runtime.queue,
    placeCallHandler: runtime.handlers.place_call,
    enabled: process.env.CALL_TASK_EXECUTION_OWNER === "worker" && !runtime.queue.nativePublisher,
  }));

  app.post("/api/call-service/internal/tasks/run-job", createNativeTaskHttpHandler({ runtime }));

  // Only the private Cloud Run IAM-authorized scheduler may reach these routes.
  app.post("/api/call-service/internal/worker/reconcile", async (_req,res) => {
    if (!runtime.queue.nativePublisher) return res.status(404).send();
    try {
      await runtime.handlers.scheduled_maintenance();
      const woken = await runtime.queue.reconcileNativeCapacity(runtime.config.callCapacity.maxConcurrentCalls);
      const publication = await runtime.queue.nativePublisher.reconcile();
      return res.status(200).json({woken,...publication});
    } catch (error) {
      console.error("[native-tasks] reconciliation failed",{code:String(error.code || "reconcile_failed").slice(0,80)});
      return res.status(500).send();
    }
  });
  app.post("/api/call-service/internal/worker/retention", async (_req,res) => {
    if (!runtime.queue.nativePublisher) return res.status(404).send();
    try {
      const deleted = await runtime.repository.purgeExpiredTranscripts(500);
      return res.status(200).json({deleted});
    } catch (error) {
      console.error("[native-tasks] retention failed",{code:String(error.code || "retention_failed").slice(0,80)});
      return res.status(500).send();
    }
  });
  app.post("/api/call-service/internal/worker/tick", async (req, res) => {
    if (runtime.queue.nativePublisher) return res.status(404).send();
    const expected = Buffer.from(String(process.env.EVENTBRIDGE_SCHEDULER_TOKEN || "").replace(/[\\r\\n]+$/, ""));
    const header = String(req.get("x-eventbridge-token") || "");
    const supplied = Buffer.from(header.slice(0, 7).toLowerCase() === "bearer " ? header.slice(7).trim() : "");
    if (expected.length < 32 || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      return res.status(401).json({ error: "Invalid worker trigger credentials" });
    }

    try {
      const suppliedTime = typeof req.body?.requestedAt === "string" ? Date.parse(req.body.requestedAt) : NaN;
      const requestedAt = new Date(Number.isFinite(suppliedTime) ? suppliedTime : Date.now()).toISOString();
      const eventId = typeof req.body?.eventId === "string" ? req.body.eventId.replace(/[^a-z0-9_-]/gi, "").slice(0, 128) : "";
      const idempotencyKey = eventId ? `eventbridge:${eventId}` : `scheduled-maintenance:${requestedAt.slice(0, 16)}`;
      await runtime.queue.enqueue("scheduled_maintenance", { requestedAt }, {
        idempotencyKey,
        maxAttempts: 3,
      });
      const batch = await processDueJobs({
        queue: runtime.queue,
        handlers: runtime.handlers,
        dispatchCall: runtime.dispatchCall,
        maxJobs: Number(process.env.WORKER_BATCH_SIZE) || 10,
      });
      return res.status(200).json({ accepted: true, ...batch });
    } catch (error) {
      console.error("[attendance-worker] batch failed", { code: String(error.code || "worker_batch_failed").slice(0, 40) });
      return res.status(500).json({ error: "Worker batch failed" });
    }
  });

  // Direct Cloud Scheduler invocation is protected by Cloud Run IAM. Do not
  // expose this route through the public API gateway or grant public invoker.
  // The restricted batch never enqueues maintenance or dispatches calls.
  app.post("/api/call-service/internal/worker/import-tick", async (_req, res) => {
    if (runtime.queue.nativePublisher || !["dev", "qa"].includes(process.env.ENVIRONMENT)) return res.status(404).send();
    try {
      const batch = await processDueJobs({
        queue: runtime.queue,
        handlers: { sync_athulya_schedules: runtime.handlers.sync_athulya_schedules },
        jobTypes: ["sync_athulya_schedules"],
        maxJobs: 1,
      });
      return res.status(200).json({ accepted: true, ...batch });
    } catch (error) {
      console.error("[attendance-worker] import batch failed", { code: String(error.code || "import_batch_failed").slice(0, 40) });
      return res.status(500).json({ error: "Import worker batch failed" });
    }
  });

  const port = Number(process.env.PORT || 3000);
  const host = process.env.API_BIND_HOST || "0.0.0.0";
  const server = app.listen(port, host, () => console.log(`[attendance-worker] listening on ${host}:${port}`));
  server.on("error", (error) => console.error("[attendance-worker] server error", error.message));
  runtime.pool.on("error", (error) => console.error("[attendance-worker] postgres pool error", error.message));

  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.log(`[attendance-worker] received ${signal}; shutting down`);
    server.close(async () => {
      await runtime.pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 15_000).unref();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("[attendance-worker] failed to start", error);
  process.exitCode = 1;
});
