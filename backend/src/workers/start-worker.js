"use strict";

require("dotenv/config");
const { startWorkers } = require("./worker-runner");
const { createWorkerRuntime } = require("./worker-runtime");

async function main() {
  const runtime = createWorkerRuntime();
  const worker = startWorkers({
    queue: runtime.queue,
    handlers: runtime.handlers,
    dispatchCall: runtime.dispatchCall,
    ...runtime.config.worker,
  });
  let stopping = false;
  runtime.pool.on("error", (error) => console.error("[attendance-worker] postgres pool error", error.message));
  console.log(`[attendance-worker] started ${worker.workerIds.length} consumers`);


  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.log(`[attendance-worker] received ${signal}; shutting down`);
    await worker.stop();
    await runtime.pool.end();
    process.exit(0);
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("[attendance-worker] failed to start", error);
  process.exitCode = 1;
});
