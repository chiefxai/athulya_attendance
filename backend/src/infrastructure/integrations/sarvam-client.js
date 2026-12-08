"use strict";

const { withCircuitBreaker } = require("./resilient-request");
const { decryptSecret } = require("./athulya-platform");

function createSarvamClient({
  apiKey = process.env.SARVAM_API_KEY,
  orgId = process.env.SARVAM_ORG_ID,
  workspaceId = process.env.SARVAM_WORKSPACE_ID,
  appId = process.env.SARVAM_APP_ID,
  appVersion = Number(process.env.SARVAM_APP_VERSION || 1),
  connectionId = process.env.SARVAM_CONNECTION_ID,
  agentPhoneNumber = process.env.SARVAM_AGENT_PHONE_NUMBER,
  webhookBaseUrl = process.env.SARVAM_WEBHOOK_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = Number(process.env.SARVAM_TIMEOUT_MS) || 20_000,
} = {}) {
  const required = { SARVAM_API_KEY: apiKey, SARVAM_ORG_ID: orgId, SARVAM_WORKSPACE_ID: workspaceId,
    SARVAM_APP_ID: appId, SARVAM_CONNECTION_ID: connectionId, SARVAM_AGENT_PHONE_NUMBER: agentPhoneNumber };
  const missing = Object.entries(required).filter(([, value]) => !String(value || "").trim()).map(([key]) => key);
  if (missing.length) throw new Error(`${missing.join(", ")} must be configured`);
  if (!Number.isInteger(appVersion) || appVersion < 1) throw new Error("SARVAM_APP_VERSION must be a positive integer");
  if (typeof fetchImpl !== "function") throw new Error("A Fetch-compatible implementation is required");

  const root = "https://apps.sarvam.ai";
  const circuitKey = `sarvam:${orgId}:${workspaceId}`;

  async function createOutboundCall({ to, from, callAttemptId, callbackToken }) {
    if (!/^\+[1-9]\d{7,14}$/.test(String(to || ""))) throw new Error("Sarvam recipient phone number must be E.164");
    // Only deployment configuration may select the callback destination.
    // Legacy queued task payloads must never override it.
    let webhookUrl;
    try {
      webhookUrl = new URL(webhookBaseUrl);
      if (webhookUrl.protocol !== "https:" || webhookUrl.username || webhookUrl.password || webhookUrl.search || webhookUrl.hash) throw new Error("Invalid callback URL");
    } catch {
      const error = new Error("SARVAM_WEBHOOK_BASE_URL must be a configured HTTPS URL");
      error.retryable = false; // no provider request was made
      throw error;
    }
    if (!callAttemptId || !callbackToken) throw new Error("Sarvam webhook correlation credentials are required");
    const callerNumber = String(from || agentPhoneNumber).trim();
    if (!/^\+[1-9]\d{7,14}$/.test(callerNumber)) throw new Error("Sarvam caller phone number must be E.164");
    webhookUrl.pathname = `${webhookUrl.pathname.replace(/\/$/, "")}/${encodeURIComponent(callAttemptId)}/${encodeURIComponent(callbackToken)}`;
    return withCircuitBreaker(circuitKey, async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${root}/api/outbounds/v1/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/outbounds`, {
          method: "POST", signal: controller.signal,
          headers: { "X-API-Key": apiKey, Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({
            app_config: { app_id: appId, app_version: appVersion, connection_config: { connection_id: connectionId, agent_phone_number: callerNumber } },
            user_config: { user_phone_number: to },
            webhook_config: { url: webhookUrl.toString(), metadata: { call_attempt_id: callAttemptId } },
          }),
        });
        const raw = await response.text();
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
        if (!response.ok) {
          const error = new Error(`Sarvam outbound API returned HTTP ${response.status}`);
          error.status = response.status;
          error.retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
          const retryAfterSeconds = Number(response.headers?.get?.("retry-after"));
          if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) error.retryAfterMs = retryAfterSeconds * 1000;
          throw error;
        }
        const attemptId = String(data.attempt_id || "").trim();
        if (!attemptId) throw new Error("Sarvam response did not include attempt_id");
        return { attempt_id: attemptId, status: "starting" };
      } finally { clearTimeout(timeout); }
    });
  }

  async function analyticsRequest(path, { responseType = "json" } = {}) {
    return withCircuitBreaker(circuitKey, async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${root}${path}`, {
          method: "GET", signal: controller.signal,
          headers: { "X-API-Key": apiKey, Accept: responseType === "audio" ? "audio/wav" : "application/json" },
        });
        if (!response.ok) {
          const error = new Error(`Sarvam analytics API returned HTTP ${response.status}`);
          error.status = response.status;
          error.retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
          const seconds = Number(response.headers?.get?.("retry-after"));
          if (Number.isFinite(seconds) && seconds > 0) error.retryAfterMs = seconds * 1000;
          throw error;
        }
        if (responseType === "audio") return { buffer: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get("content-type") || "audio/wav" };
        return response.json();
      } finally { clearTimeout(timeout); }
    });
  }

  function analyticsPath(resource, interactionId) {
    if (!interactionId || !/^\d{8}\/.+/.test(String(interactionId))) throw new Error("Sarvam interaction ID is invalid");
    const encodedInteractionId = encodeURIComponent(String(interactionId)).replace(/%2F/gi, "%2F");
    return `/api/analytics/v1/${encodeURIComponent(orgId)}/${encodeURIComponent(workspaceId)}/${encodeURIComponent(appId)}/${resource}/${encodedInteractionId}`;
  }

  async function getTranscript(interactionId) {
    return analyticsRequest(analyticsPath("transcripts", interactionId));
  }

  async function getRecording(interactionId) {
    return analyticsRequest(analyticsPath("recordings", interactionId), { responseType: "audio" });
  }

  // The analytics attempt list supports exact attempt_id filtering.
  // Never infer completion from a missing row or connectivity_status alone.
  async function getAttemptStatus(attemptId, scheduledAt) {
    const start = new Date(scheduledAt).getTime();
    if (!attemptId || !Number.isFinite(start)) throw new Error("An attempt ID and schedule time are required");
    const params = new URLSearchParams({
      start_datetime: new Date(start-5*60000).toISOString(),
      end_datetime: new Date(Date.now()+60000).toISOString(),
      limit:"2",
      filter_conditions: JSON.stringify([{field:"attempt_id",operator:"equals",value:String(attemptId)}]),
    });
    const path = "/api/analytics/v1/"+[orgId,workspaceId,appId].map(encodeURIComponent).join("/")+"/attempts?"+params;
    const result = await analyticsRequest(path);
    const matches = Array.isArray(result?.items) ? result.items.filter(row=>String(row.attempt_id)===String(attemptId)) : [];
    if (matches.length !== 1) return null;
    const row=matches[0];
    // Analytics response timestamps without an offset are documented as UTC.
    const raw=String(row.end_datetime || "");
    const endedAt=raw ? Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : raw+"Z") : NaN;
    if (!Number.isFinite(endedAt) || endedAt<start-5*60000 || endedAt>Date.now()+60000) return null;
    return {endedAt:new Date(endedAt).toISOString(),status:String(row.connectivity_status || "").slice(0,80)};
  }

  return { createOutboundCall, getTranscript, getRecording, getAttemptStatus };
}

function createOrganizationSarvamClient({ repository, organizationId }) {
  if (!repository?.getOrganizationCallSettings || !organizationId) throw new Error("A repository and organization ID are required for workspace Sarvam settings");
  const invoke = async (method, args) => {
    const settings = await repository.getOrganizationCallSettings(organizationId);
    const credentials = settings.sarvam || {};
    const client = createSarvamClient({
      apiKey: settings.encryptedSarvamApiKey ? decryptSecret(settings.encryptedSarvamApiKey) : process.env.SARVAM_API_KEY,
      orgId: credentials.orgId || process.env.SARVAM_ORG_ID,
      workspaceId: credentials.workspaceId || process.env.SARVAM_WORKSPACE_ID,
      appId: credentials.appId || process.env.SARVAM_APP_ID,
      appVersion: Number(credentials.appVersion || process.env.SARVAM_APP_VERSION || 1),
      connectionId: credentials.connectionId || process.env.SARVAM_CONNECTION_ID,
      agentPhoneNumber: credentials.agentPhoneNumber || process.env.SARVAM_AGENT_PHONE_NUMBER,
    });
    return client[method](...args);
  };
  return {
    createOutboundCall: (...args) => invoke("createOutboundCall", args),
    getTranscript: (...args) => invoke("getTranscript", args),
    getRecording: (...args) => invoke("getRecording", args),
    getAttemptStatus: (...args) => invoke("getAttemptStatus", args),
  };
}

module.exports = { createSarvamClient, createOrganizationSarvamClient };
