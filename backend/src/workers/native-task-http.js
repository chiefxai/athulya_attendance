"use strict";
const crypto = require("node:crypto");
const { processDueJobs } = require("./worker-runner");
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
function createNativeTaskHttpHandler({ runtime, env = process.env }) {
  return async (req,res) => {
    const expected = Buffer.from(env.CALL_TASK_SHARED_SECRET || "");
    const provided = Buffer.from(String(req.get("x-call-task-token") || ""));
    if (expected.length<32 || expected.length!==provided.length || !crypto.timingSafeEqual(expected,provided)) return res.status(401).send();
    if (env.NATIVE_TASKS_ENABLED !== "true" || !runtime.queue.nativePublisher) return res.status(503).send();
    const {jobId,generation} = req.body || {};
    if (!uuid(jobId) || !uuid(generation)) return res.status(400).send();
    try {
      const result = await processDueJobs({ queue:runtime.queue, handlers:runtime.handlers, dispatchCall:runtime.dispatchCall, maxJobs:1,jobId,generation });
      if (result.processed) return res.status(204).send();
      const state = await runtime.queue.nativeDeliveryState(jobId,generation);
      return res.status(state === "queued" || state === "running" ? 503 : 204).send();
    } catch (error) {
      console.error("[native-tasks] execution failed", {code:String(error.code || "execution_failed").slice(0,80)});
      return res.status(500).send();
    }
  };
}
module.exports = { createNativeTaskHttpHandler };
