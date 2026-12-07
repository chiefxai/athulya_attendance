"use strict";

const os = require("node:os");
const crypto = require("node:crypto");
const {runNativeCall} = require("./native-call-execution");

function startWorkers({ queue, handlers, dispatchCall = null, concurrency = 4, pollMs = 500, workerPrefix = os.hostname() } = {}) {
  if (!queue || !handlers) throw new Error("queue and handlers are required");
  let stopping = false;
  const workerIds = Array.from({ length: concurrency }, (_, index) => `${workerPrefix}-${index}-${crypto.randomUUID()}`);

  async function run(workerId) {
    while (!stopping) {
      let job;
      try { job = await queue.claim(workerId); }
      catch (error) {
        console.error("[attendance-worker] claim failed", error.message);
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        continue;
      }
      if (!job) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        continue;
      }
      const heartbeat = setInterval(() => {
        queue.heartbeat(job.id, workerId).catch((error) => {
          console.error("[attendance-worker] lease heartbeat failed", error.message);
        });
      }, Math.max(1000, Math.floor((queue.leaseMs || 60_000) / 3)));
      heartbeat.unref?.();
      try {
        if (job.job_type === "place_call" && dispatchCall) {
          const action = await queue.beginCallDispatch(job.id, workerId);
          if (action === "deferred") continue;
          if (action === "dispatch") await dispatchCall(job);
          await queue.complete(job.id, workerId);
          continue;
        }
        const handler = handlers[job.job_type];
        if (!handler) throw new Error(`No handler registered for job type ${job.job_type}`);
        await handler(job.payload, { job, queue, workerId });
        await queue.complete(job.id, workerId);
      } catch (error) {
        console.error(`[attendance-worker] ${job.job_type} failed`, error.message);
        try { await queue.fail(job, workerId, error); }
        catch (queueError) { console.error("[attendance-worker] could not update failed job", queueError.message); }
      } finally { clearInterval(heartbeat); }
    }
  }

  const running = workerIds.map(run);
  return {
    workerIds,
    async stop() {
      stopping = true;
      await Promise.all(running);
    },
  };
}

async function processDueJobs({ queue, handlers, dispatchCall = null, maxJobs = 10, jobTypes = null, jobId = null, generation = null, workerId = `http-${crypto.randomUUID()}` } = {}) {
  if (!queue || !handlers) throw new Error("queue and handlers are required");
  const limit = Math.max(1, Math.min(100, Number(maxJobs) || 10));
  const result = { processed: 0, failed: 0, maxJobs: limit };

  while (result.processed < limit) {
    const job = await queue.claim(workerId, { jobTypes, ...(jobId ? {jobId,generation} : {}) });
    if (!job) break;
    const heartbeat = setInterval(() => {
      queue.heartbeat(job.id, workerId).catch((error) => {
        console.error("[attendance-worker] lease heartbeat failed", error.message);
      });
    }, Math.max(1000, Math.floor((queue.leaseMs || 60_000) / 3)));
    heartbeat.unref?.();
    try {
      if (jobId && queue.nativePublisher && job.job_type === "place_call") {
        const result = await runNativeCall({queue,job,workerId,placeCallHandler:handlers.place_call});
        if (result === "deferred") continue;
      } else if (job.job_type === "place_call" && dispatchCall) {
        const action = await queue.beginCallDispatch(job.id, workerId);
        if (action === "deferred") continue;
        if (action === "dispatch") await dispatchCall(job);
      } else {
        const handler = handlers[job.job_type];
        if (!handler) throw new Error(`No handler registered for job type ${job.job_type}`);
        await handler(job.payload, { job, queue, workerId });
      }
      await queue.complete(job.id, workerId);
    } catch (error) {
      result.failed += 1;
      console.error(`[attendance-worker] ${job.job_type} failed`, error.message);
      try { await queue.fail(job, workerId, error); }
      catch (queueError) { console.error("[attendance-worker] could not update failed job", queueError.message); if (jobId) throw queueError; }
    } finally {
      clearInterval(heartbeat);
      result.processed += 1;
    }
  }

  return result;
}

module.exports = { startWorkers, processDueJobs };
