"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSarvamClient } = require("../src/infrastructure/integrations/sarvam-client");
const { createCloudTasksDispatcher } = require("../src/infrastructure/queue/cloud-tasks-dispatcher");

const trusted = "https://attendance-dev-example.an.gateway.dev/api/call-service/webhooks/sarvam";
const stale = "https://stale.example.com/api/call-service/webhooks/sarvam";
const options = {
  apiKey: "test", orgId: "org", workspaceId: "workspace", appId: "app",
  connectionId: "connection", agentPhoneNumber: "+15555550100",
};
const request = { to: "+15555550101", callAttemptId: "internal-attempt", callbackToken: "test-token", webhookBaseUrl: stale };

test("legacy task callback URL cannot override configured Sarvam origin", async () => {
  let body;
  const client = createSarvamClient({ ...options, webhookBaseUrl: trusted,
    fetchImpl: async (_url, req) => {
      body = JSON.parse(req.body);
      return { ok: true, text: async () => JSON.stringify({ attempt_id: "provider-id" }) };
    },
  });
  await client.createOutboundCall(request);
  assert.equal(body.webhook_config.url, trusted + "/internal-attempt/test-token");
  assert.equal(body.webhook_config.metadata.call_attempt_id, request.callAttemptId);
});

test("missing trusted callback URL fails closed without contacting provider", async () => {
  const client = createSarvamClient({ ...options, webhookBaseUrl: "", fetchImpl: async () => assert.fail("unexpected outbound request") });
  await assert.rejects(client.createOutboundCall(request), error => error.retryable === false && /SARVAM_WEBHOOK_BASE_URL/.test(error.message));
});

test("Cloud Tasks strips legacy callback URL from job payload", async () => {
  let task;
  const client = {
    queuePath: () => "queue", taskPath: () => "task",
    createTask: async req => { task = req.task; },
  };
  const dispatcher = createCloudTasksDispatcher({ client, projectId: "test-project", targetUrl: "https://api.example.com/internal/tasks/place-call", serviceAccountEmail: "test@example.com", sharedSecret: "test" });
  await dispatcher.dispatch({ id: "job", payload: { sessionId: "session", stage: "check_in", sarvamWebhookBaseUrl: stale } });
  assert.deepEqual(JSON.parse(Buffer.from(task.httpRequest.body, "base64").toString()), { jobId: "job", payload: { sessionId: "session", stage: "check_in" } });
});
