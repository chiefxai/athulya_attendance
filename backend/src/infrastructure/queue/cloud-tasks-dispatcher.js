"use strict";

const crypto = require("node:crypto");
const { CloudTasksClient } = require("@google-cloud/tasks");

function createCloudTasksDispatcher({
  client = new CloudTasksClient(),
  projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT,
  location = process.env.CALL_TASK_LOCATION || process.env.GCP_REGION || "asia-south1",
  queueId = process.env.CALL_TASK_QUEUE || "sarvam-call-dispatch",
  targetUrl = process.env.CALL_TASK_TARGET_URL,
  serviceAccountEmail = process.env.CALL_TASK_INVOKER_SERVICE_ACCOUNT,
  sharedSecret = process.env.CALL_TASK_SHARED_SECRET,
} = {}) {
  if (!projectId || !targetUrl || !serviceAccountEmail || !sharedSecret) {
    throw new Error("Google Cloud Tasks project, target URL, invoker service account, and shared secret are required");
  }
  const parent = client.queuePath(projectId, location, queueId);
  return {
    async dispatch(job) {
      const taskId = `call-${crypto.createHash("sha256").update(String(job.id)).digest("hex").slice(0, 40)}`;
      const { sarvamWebhookBaseUrl: _legacyWebhookUrl, ...payload } = job.payload;
      try {
        await client.createTask({
          parent,
          task: {
            name: client.taskPath(projectId, location, queueId, taskId),
            httpRequest: {
              httpMethod: "POST",
              url: targetUrl,
              headers: { "Content-Type": "application/json", "X-Call-Task-Token": sharedSecret },
              body: Buffer.from(JSON.stringify({ jobId: job.id, payload })).toString("base64"),
              oidcToken: { serviceAccountEmail, audience: new URL(targetUrl).origin },
            },
          },
        });
      } catch (error) {
        if (error.code === 6 || error.code === "ALREADY_EXISTS") return;
        throw error;
      }
    },
  };
}

module.exports = { createCloudTasksDispatcher };
