"use strict";

const WORKER_API_URL = process.env.WORKER_API_URL;
const { SecretsManagerClient, GetSecretValueCommand } = require("@aws-sdk/client-secrets-manager");
const secrets = new SecretsManagerClient({});
const secretCache = new Map();

async function secretValue(secretArn) {
  if (!secretArn) throw new Error("worker_bridge_secret_configuration_missing");
  const cached = secretCache.get(secretArn);
  if (!cached || cached.expiresAt <= Date.now()) {
    secretCache.set(secretArn, {
      expiresAt: Date.now() + 5 * 60_000,
      promise: secrets.send(new GetSecretValueCommand({ SecretId: secretArn })).then((result) => {
        if (!result.SecretString) throw new Error("worker_bridge_secret_empty");
        return result.SecretString;
      })
        .catch((error) => { secretCache.delete(secretArn); throw error; }),
    });
  }
  return secretCache.get(secretArn).promise;
}

async function invokeWorker(record) {
  let event;
  try { event = JSON.parse(record.body || "{}"); }
  catch { throw new Error("invalid_eventbridge_message"); }

  if (!WORKER_API_URL) throw new Error("worker_bridge_configuration_missing");
  const [apiGatewayKey, schedulerToken] = await Promise.all([
    secretValue(process.env.API_GATEWAY_KEY_SECRET_ARN),
    secretValue(process.env.EVENTBRIDGE_SCHEDULER_TOKEN_SECRET_ARN),
  ]);
  const response = await fetch(WORKER_API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiGatewayKey,
      "x-eventbridge-token": `Bearer ${schedulerToken}`,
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
