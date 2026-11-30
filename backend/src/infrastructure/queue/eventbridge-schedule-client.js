"use strict";

function createEventBridgeScheduleClient({
  endpoint = process.env.AWS_SCHEDULE_MANAGER_URL,
  token = process.env.EVENTBRIDGE_SCHEDULE_MANAGER_TOKEN,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!endpoint || !token) throw new Error("AWS EventBridge schedule manager URL and token are required");
  if (typeof fetchImpl !== "function") throw new Error("A Fetch-compatible implementation is required");
  const url = new URL(endpoint);
  if (url.protocol !== "https:") throw new Error("AWS EventBridge schedule manager must use HTTPS");

  return {
    async scheduleCall({ jobId, runAt }) {
      const date = new Date(runAt);
      if (!jobId || !Number.isFinite(date.getTime())) throw new Error("A call job ID and valid run time are required");
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jobId: String(jobId), runAt: date.toISOString() }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`EventBridge schedule manager returned HTTP ${response.status}`);
    },
  };
}

module.exports = { createEventBridgeScheduleClient };
