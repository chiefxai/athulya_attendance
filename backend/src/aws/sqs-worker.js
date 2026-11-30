"use strict";

const WORKER_API_URL = process.env.WORKER_API_URL;
const API_GATEWAY_KEY = process.env.API_GATEWAY_KEY;
const SCHEDULER_TOKEN = process.env.EVENTBRIDGE_SCHEDULER_TOKEN;

async function invokeWorker(record) {
  let event;
  try { event = JSON.parse(record.body || "{}"); }
  catch { throw new Error("invalid_eventbridge_message"); }

  if (!WORKER_API_URL || !API_GATEWAY_KEY || !SCHEDULER_TOKEN) throw new Error("worker_bridge_configuration_missing");
  const response = await fetch(WORKER_API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_GATEWAY_KEY,
      "x-eventbridge-token": `Bearer ${SCHEDULER_TOKEN}`,
    },
    body: JSON.stringify({ eventId: String(event.jobId || event.id || "").slice(0, 128), requestedAt: event.time || null }),
    signal: AbortSignal.timeout(105_000),
  });
  if (!response.ok) {
    console.error("[sqs-worker-bridge] GCP worker request failed", { status: response.status });
    throw new Error(`worker_gateway_status_${response.status}`);
  }
}

async function handler(event) {
  const batchItemFailures = [];
  for (const record of event?.Records || []) {
    try {
      await invokeWorker(record);
    } catch (error) {
      console.error("[sqs-worker-bridge] failed to dispatch SQS message", {
        messageId: String(record.messageId || "").slice(0, 128),
        code: String(error.message || "worker_dispatch_failed").replace(/[^a-z0-9_-]/gi, "").slice(0, 60),
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

module.exports = { handler };
