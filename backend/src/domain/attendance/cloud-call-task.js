"use strict";
const crypto = require("node:crypto");

async function executeCloudCallTask({ jobId, queue, placeCallHandler }) {
  // Legacy tasks have no durable identity. Do not redial or silently discard
  // them; the paused queue must be reconciled before it is resumed.
  if (typeof jobId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
    return 503;
  }
  const owner = crypto.randomUUID();
  const claim = await queue.claimCallDispatch(jobId, owner);
  if (["consumed", "cancelled"].includes(claim.state)) return 204;
  if (claim.state !== "claimed") return 503;
  try {
    // The authenticated delivery identifies a persisted job. Never take the
    // recipient, attempt count, stage or callback URL from its HTTP body.
    await placeCallHandler(claim.payload, { cloudTask: true, recoveringDispatch: claim.reclaimed === true });
  } catch (error) {
    const consumed = error.safeToRetry === false;
    await queue.finishCallDispatch(jobId, owner, consumed);
    return consumed ? 204 : error.status === 429 ? 429 : 500;
  }
  await queue.finishCallDispatch(jobId, owner, true);
  return 204;
}

// Shared HTTP adapter: identical authentication and durable dispatch semantics
// in the legacy API and the new private worker endpoint.
function createCloudCallTaskHttpHandler({ queue, placeCallHandler, enabled = true, env = process.env }) {
  return async (req, res) => {
    const expected = Buffer.from(String(env.CALL_TASK_SHARED_SECRET || ""));
    const supplied = Buffer.from(String(req.get("x-call-task-token") || ""));
    if (expected.length < 32 || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      return res.status(401).json({ error: "Invalid task credentials" });
    }
    // Fail closed rather than acknowledging an old task and losing its work.
    if (!enabled || typeof placeCallHandler !== "function") return res.status(503).json({ error: "Call task handler is unavailable" });
    try {
      const status = await executeCloudCallTask({ jobId: req.body?.jobId, queue, placeCallHandler });
      if (status === 503) console.warn("[attendance-task] dispatch unavailable or legacy", { code: "dispatch_reconciliation_required" });
      return res.status(status).send();
    } catch (error) {
      console.error("[attendance-task] dispatch processing failed", { code: "dispatch_processing_failed" });
      return res.status(500).json({ error: "Call task processing failed" });
    }
  };
}

module.exports = { executeCloudCallTask, createCloudCallTaskHttpHandler };
