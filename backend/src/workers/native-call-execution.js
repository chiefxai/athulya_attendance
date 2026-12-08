"use strict";
const crypto = require("node:crypto");
async function runNativeCall({queue,job,workerId,placeCallHandler}) {
  const action = await queue.beginCallDispatch(job.id,workerId);
  if (action === "deferred") return "deferred";
  if (action === "skip") return "complete";
  const owner = crypto.randomUUID();
  const claim = await queue.claimCallDispatch(job.id,owner,workerId);
  if (["consumed","cancelled"].includes(claim.state)) return "complete";
  if (claim.state !== "claimed") throw new Error("Native dispatch lease unavailable");
  try {
    await placeCallHandler(claim.payload,{cloudTask:true,recoveringDispatch:claim.reclaimed === true});
  } catch (error) {
    if (error.safeToRetry === true && error.status === 429) {
      await queue.deferNativeCall(job,workerId,owner,{waitForCapacity:error.waitForCapacity === true,maxConcurrentCalls:error.maxConcurrentCalls || Number(process.env.MAX_CONCURRENT_CALLS) || 4,retryAfterMs:error.retryAfterMs || 15000});
      return "deferred";
    }
    await queue.finishCallDispatch(job.id,owner,error.safeToRetry === false);
    if (error.safeToRetry === false) return "complete";
    throw error;
  }
  await queue.finishCallDispatch(job.id,owner,true);
  return "complete";
}
module.exports = {runNativeCall};
