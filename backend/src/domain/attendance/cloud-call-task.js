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

module.exports = { executeCloudCallTask };
