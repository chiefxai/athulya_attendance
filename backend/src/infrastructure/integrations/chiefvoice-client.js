"use strict";

const { resilientRequest } = require("./resilient-request");

/**
 * ChiefVoice owns telephony, the live agent and post-call extraction.
 * This service only schedules calls and consumes the resulting attendance data.
 */
function createChiefVoiceClient({
  baseUrl = process.env.CHIEFVOICE_URL || "https://core.elvoryx.in",
  apiKey = process.env.CHIEFVOICE_API_KEY,
  apiKeyProvider = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = Number(process.env.CHIEFVOICE_TIMEOUT_MS) || 20_000,
  now = () => new Date(),
} = {}) {
  if (!baseUrl) throw new Error("CHIEFVOICE_URL is required");
  if (!apiKey && !apiKeyProvider) throw new Error("CHIEFVOICE_API_KEY is required");
  if (typeof fetchImpl !== "function") throw new Error("A Fetch-compatible implementation is required");

  let root = String(baseUrl);
  while (root.endsWith("/")) root = root.slice(0, -1);
  const circuitKey = `chiefvoice:${new URL(root).host}`;

  function toChiefVoiceLanguage(language) {
    const normalized = String(language || "").trim().replaceAll("_", "-");
    if (!normalized) return undefined;
    const knownTags = { en: "en-US", ta: "ta-IN", ml: "ml-IN", te: "te-IN" };
    return knownTags[normalized.toLowerCase()] || normalized;
  }

  function redactProviderText(value, requestBody, requestApiKey) {
    let text = String(value || "").slice(0, 240);
    const privateValues = new Set();
    const collectPrivateValues = (value) => {
      if (typeof value === "string" && value.trim().length >= 3) privateValues.add(value.trim());
      else if (Array.isArray(value)) value.forEach(collectPrivateValues);
      else if (value && typeof value === "object") Object.values(value).forEach(collectPrivateValues);
    };
    collectPrivateValues(requestBody);
    if (typeof requestApiKey === "string" && requestApiKey.length >= 3) privateValues.add(requestApiKey);
    for (const privateValue of [...privateValues].sort((a, b) => b.length - a.length)) {
      text = text.split(privateValue).join("[redacted]");
    }
    return text
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
      .replace(/\bcv_(?:live|test)_[A-Za-z0-9._-]+/gi, "[redacted-key]")
      .replace(/\b(api[_ -]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted-email]")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, "[redacted-phone]")
      .replace(/\s+/g, " ")
      .trim();
  }

  function safeValidationSummary(data, requestBody, requestApiKey) {
    const entries = Array.isArray(data?.detail) ? data.detail
      : Array.isArray(data?.errors) ? data.errors
        : Array.isArray(data?.issues) ? data.issues : [];
    const summary = entries.slice(0, 5).map((entry) => {
      const pathParts = Array.isArray(entry?.loc) ? entry.loc : Array.isArray(entry?.path) ? entry.path : [];
      const path = pathParts.slice(0, 8)
        .map((part) => String(part).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48))
        .filter(Boolean)
        .join(".");
      const code = String(entry?.type || entry?.code || "validation_error")
        .replace(/[^A-Za-z0-9_.-]/g, "")
        .slice(0, 64);
      const message = redactProviderText(entry?.msg || entry?.message || "", requestBody, requestApiKey);
      return [path || "request", code, message].filter(Boolean).join(": ");
    }).filter(Boolean).join("; ");
    if (summary) return summary;
    const detail = typeof data?.detail === "string" ? data.detail
      : typeof data?.message === "string" ? data.message : "";
    return redactProviderText(detail, requestBody, requestApiKey);
  }

  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    const resolvedApiKey = apiKeyProvider ? await apiKeyProvider() : apiKey;
    if (!resolvedApiKey) throw new Error("CHIEFVOICE_API_KEY is required");
    return resilientRequest(circuitKey, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${root}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${resolvedApiKey}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const raw = await response.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; }
      catch { data = { message: raw.slice(0, 1000) }; }
      if (!response.ok) {
        // Never persist provider response bodies for outbound calls; they may
        // include call data or secrets. Keep only a status and safe reason.
        const isOutboundCall = path === "/v1/calls/outbound";
        const reason = isOutboundCall && response.status === 403
          ? "selected template is not assigned to this API key, or the caller ID is not assigned"
          : isOutboundCall && response.status === 404
            ? "selected template was not found or is disabled"
            : "";
        const details = response.status === 422 ? safeValidationSummary(data, body, resolvedApiKey) : "";
        const fallback = isOutboundCall && response.status === 422 ? "outbound request was rejected" : "";
        const error = new Error(`ChiefVoice API returned HTTP ${response.status}${reason ? `: ${reason}` : details ? `: ${details}` : fallback ? `: ${fallback}` : ""}`);
        error.status = response.status;
        error.retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
        const retryAfterSeconds = Number(response.headers?.get?.("retry-after"));
        if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) error.retryAfterMs = retryAfterSeconds * 1000;
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
    });
  }

  async function getRecording(sessionId, { maxBytes = Number(process.env.MAX_RECORDING_DOWNLOAD_BYTES) || 100 * 1024 * 1024 } = {}) {
    const resolvedApiKey = apiKeyProvider ? await apiKeyProvider() : apiKey;
    if (!resolvedApiKey) throw new Error("CHIEFVOICE_API_KEY is required");
    return resilientRequest(circuitKey, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(timeoutMs, 30_000));
    try {
      const response = await fetchImpl(`${root}/v1/calls/${encodeURIComponent(sessionId)}/recording`, {
        method: "GET",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${resolvedApiKey}`, Accept: "audio/*, application/octet-stream" },
      });
      if (!response.ok) {
        const error = new Error(`ChiefVoice recording request returned HTTP ${response.status}`);
        error.status = response.status;
        const retryAfterSeconds = Number(response.headers?.get?.("retry-after"));
        if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) error.retryAfterMs = retryAfterSeconds * 1000;
        throw error;
      }
      const declaredLength = Number(response.headers?.get?.("content-length") || 0);
      if (declaredLength > maxBytes) throw new Error("ChiefVoice recording exceeds configured download size limit");
      let bytes;
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            size += chunk.length;
            if (size > maxBytes) {
              await reader.cancel();
              throw new Error("ChiefVoice recording exceeds configured download size limit");
            }
            chunks.push(chunk);
          }
        } finally { reader.releaseLock(); }
        bytes = Buffer.concat(chunks, size);
      } else {
        bytes = Buffer.from(await response.arrayBuffer());
      }
      if (!bytes.length) throw new Error("ChiefVoice recording response was empty");
      if (bytes.length > maxBytes) throw new Error("ChiefVoice recording exceeds configured download size limit");
      return { buffer: bytes, contentType: response.headers?.get?.("content-type") || "application/octet-stream" };
    } finally {
      clearTimeout(timeout);
    }
    });
  }

  async function createOutboundCall({ to, from, sessionId, stage, callAttemptId, context, postCallContext = context, postCallWorkflowContext, templateScenario = null }) {
    const callStartedAt = now();
    const timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata";
    const currentLocalTime = new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23",
    }).format(callStartedAt);
    const scenario = String(templateScenario || "").trim().toUpperCase();
    const scenarioPrefix = scenario ? `CHIEFVOICE_TEMPLATE_${scenario}` : null;
    const language = toChiefVoiceLanguage(context?.language);
    const liveTemplateId = scenarioPrefix
      ? process.env[`${scenarioPrefix}_LIVE_ID`]
      : process.env.CHIEFVOICE_LIVE_TEMPLATE_ID;
    const postCallTemplateId = scenarioPrefix
      ? process.env[`${scenarioPrefix}_POST_CALL_ID`]
      : process.env.CHIEFVOICE_POST_CALL_TEMPLATE_ID;
    if (!liveTemplateId || !postCallTemplateId) {
      const missing = [
        !liveTemplateId ? `${scenarioPrefix || "CHIEFVOICE_TEMPLATE_<SCENARIO>"}_LIVE_ID` : null,
        !postCallTemplateId ? `${scenarioPrefix || "CHIEFVOICE_TEMPLATE_<SCENARIO>"}_POST_CALL_ID` : null,
      ].filter(Boolean);
      const error = new Error(`${missing.join(" and ")} must be configured`);
      error.retryable = false;
      throw error;
    }
    const checkInOutputSchema = {
      type: "object",
      properties: {
        schema_version: { type: "string", enum: ["1.0"] },
        stage: { type: "string", enum: ["check_in"] },
        outcome: { type: "string", enum: ["arrived", "not_arrived", "no_human_answer", "unclear", "wrong_assignment"], description: "Use no_human_answer when voicemail, iPhone Live Voicemail, automated screening, or a recorded greeting answers and no caregiver speaks." },
        identity: {
          type: "object",
          properties: {
            patient_name_matches: { type: "boolean", description: "True for a clear, unambiguous partial patient name matching a part of the expected name (for example Ram for Ram Kumar), when the call context supports the same patient." },
            patient_address_matches: { type: "boolean", description: "Compare distinctive locality/place names, not exact full-string spelling. Correct obvious ASR or transliteration variants using the call audio/transcript and expected address. A stated locality such as Subiksha Nagar can match 1 Subiksha Nagar, Chennai, Tamil Nadu when consistent; do not invent unstated details or accept contradictions." },
          },
          required: ["patient_name_matches", "patient_address_matches"],
          additionalProperties: false,
        },
        reported_at: {
          type: ["string", "null"],
          description: "Return the caregiver's explicitly stated actual arrival time as an ISO 8601 timestamp with the Asia/Kolkata offset. If the call did not ask for or receive an arrival time, return null; never copy scheduled_check_in_at.",
        },
        callback_at: {
          type: ["string", "null"],
          description: "For a requested follow-up, return the absolute ISO 8601 date-time with timezone offset, calculated from current_local_time and time_zone. For example, if the person says 5 minutes, add 5 minutes. If they give a clock time such as 10:10, return its next future occurrence in that time zone. Otherwise null.",
        },
        exception_code: { type: ["string", "null"] },
        summary: { type: "string" },
        transcript_summary: { type: "string", description: "Concise factual summary of the full transcript; include confirmed details and uncertainties." },
      },
      required: ["schema_version", "stage", "outcome", "identity", "reported_at", "callback_at", "exception_code", "summary", "transcript_summary"],
      additionalProperties: false,
    };
    const checkOutOutputSchema = {
      type: "object",
      properties: {
        schema_version: { type: "string", enum: ["1.0"] },
        stage: { type: "string", enum: ["check_out"] },
        outcome: { type: "string", enum: ["checked_out", "still_on_duty", "no_human_answer", "unclear", "wrong_assignment"], description: "Use no_human_answer when voicemail, iPhone Live Voicemail, automated screening, or a recorded greeting answers and no caregiver speaks." },
        reported_at: {
          type: ["string", "null"],
          description: "Return the caregiver's explicitly stated actual departure time as an ISO 8601 timestamp with the Asia/Kolkata offset. If the call did not ask for or receive a departure time, return null; never copy scheduled_check_out_at.",
        },
        callback_at: {
          type: ["string", "null"],
          description: "For a requested follow-up, return the absolute ISO 8601 date-time with timezone offset, calculated from current_local_time and time_zone. For example, if the person says 5 minutes, add 5 minutes. If they give a clock time such as 10:10, return its next future occurrence in that time zone. Otherwise null.",
        },
        exception_code: { type: ["string", "null"] },
        summary: { type: "string" },
        transcript_summary: { type: "string", description: "Concise factual summary of the full transcript; include confirmed details and uncertainties." },
      },
      required: ["schema_version", "stage", "outcome", "reported_at", "callback_at", "exception_code", "summary", "transcript_summary"],
      additionalProperties: false,
    };
    const careManagerOutputSchema = {
      type: "object",
      properties: {
        schema_version: { type: "string", enum: ["1.0"] },
        stage: { type: "string", enum: ["check_in", "check_out"] },
        outcome: { type: "string", enum: ["notified", "unable_to_contact", "attendance_confirmed", "attendance_not_confirmed", "not_arrived", "still_on_duty", "unclear"], description: "Use attendance_confirmed only when the care manager explicitly confirms the stage. Use not_arrived for check-in when the caregiver has not reached the patient, and still_on_duty for checkout when they have not left." },
        escalation_message_delivered: { type: "boolean" },
        attendance_confirmed: { type: "boolean", description: "True only when the care manager directly and clearly confirms the caregiver completed this call's attendance stage. For check_in this means the caregiver reached the patient; for check_out this means the caregiver left after completing duty. Do not infer from an agreement to follow up." },
        reported_at: { type: ["string", "null"], description: "The actual arrival/departure time the care manager explicitly confirms, as ISO 8601 with the call's timezone. Return null if they do not know it; never copy the scheduled time." },
        callback_at: { type: ["string", "null"], description: "If the care manager asks to be called later, return the absolute ISO 8601 callback time with timezone offset, calculated from current_local_time and time_zone. Use null if no callback was requested or the time is unclear." },
        summary: { type: "string" },
        transcript_summary: { type: "string" },
      },
      required: ["schema_version", "stage", "outcome", "escalation_message_delivered", "attendance_confirmed", "reported_at", "callback_at", "summary", "transcript_summary"],
      additionalProperties: false,
    };
    // Every configured post-call template must receive an output schema unless
    // the provider template has a default. Do not rely on that optional setting.
    const outputSchema = scenario === "CARE_MANAGER_ESCALATION"
      ? careManagerOutputSchema
      : stage === "check_out" ? checkOutOutputSchema : checkInOutputSchema;
    const mandatoryFields = scenario === "CARE_MANAGER_ESCALATION"
      ? ["escalation_message_delivered", "attendance_confirmed"]
      : stage === "check_out"
        ? ["checkout_status", "caregiver_confirmation"]
        : ["caregiver_identity", "patient_identity", "patient_address", "check_in_status", "caregiver_confirmation"];
    const payload = {
      channel: "phone",
      destination: to,
      caller_id: from,
      recording_allowed: process.env.CHIEFVOICE_RECORDING_ALLOWED === "true",
      live_agent: {
        template_id: liveTemplateId,
        ...(language ? { language } : {}),
        context: {
          ...context,
          mandatory_fields: mandatoryFields,
          current_time_utc: callStartedAt.toISOString(),
          current_local_time: currentLocalTime,
          time_zone: timeZone,
          callback_time_instructions: "If a follow-up is requested, convert a relative delay such as 5 minutes into an absolute ISO 8601 date-time using current_local_time and time_zone. For a clock time such as 10:10, use its next future occurrence in time_zone. Return that absolute timestamp in callback_at; use null if no callback was requested or its time is unclear.",
          attendance_session_id: sessionId,
          call_attempt_id: callAttemptId,
          attendance_stage: stage,
        },
      },
      post_call: {
        template_id: postCallTemplateId,
        context: {
          ...postCallContext,
          identity_matching_instructions: "Compare the spoken names semantically, not by exact full-string equality. A clear, unambiguous part of an expected multi-part name (for example, 'Ram' for 'Ram Kumar') is a match when the rest of the conversation supports the same person. Compare the patient address by distinctive locality and consistent place names; normalize obvious speech-recognition spelling or transliteration errors using the audio/transcript and expected address (for example, 'Subiksha Nagar' for '1 Subiksha Nagar, Chennai, Tamil Nadu'). Do not require every address component to be spoken. Never invent a name or address detail, and do not mark a match when the caller says nothing about it or gives a conflicting detail. Set each identity boolean from the caller's actual words and the evidence in the call.",
          automated_answer_instructions: "If an iPhone or other device answers with voicemail, Live Voicemail, an automated call-screening voice, a recorded greeting, or a prompt to leave a message, treat this as no human answer unless the caregiver clearly takes over and responds. Do not infer attendance or identity from the recording. Return outcome 'no_human_answer', with reported_at and callback_at null, and explain the automated answer briefly in summary.",
          current_time_utc: callStartedAt.toISOString(),
          current_local_time: currentLocalTime,
          time_zone: timeZone,
          callback_time_instructions: "If a follow-up is requested, convert a relative delay such as 5 minutes into an absolute ISO 8601 date-time using current_local_time and time_zone. For a clock time such as 10:10, use its next future occurrence in time_zone. Return that absolute timestamp in callback_at; use null if no callback was requested or its time is unclear.",
          attendance_session_id: sessionId,
          call_attempt_id: callAttemptId,
          attendance_stage: stage,
        },
        ...(postCallWorkflowContext !== undefined ? { workflow_context: postCallWorkflowContext } : {}),
        time_zone: timeZone,
        time_format: "%Y-%m-%dT%H:%M:%S%z",
        include_live_agent_context: true,
        tools: [{ type: "builtin", name: "time" }],
        ...(outputSchema ? { output_schema: outputSchema } : {}),
      },
    };
    return request("/v1/calls/outbound", {
      method: "POST",
      body: payload,
      idempotencyKey: `attendance-${callAttemptId}`,
    });
  }

  function getCallStatus(sessionId) {
    return request(`/v1/calls/${encodeURIComponent(sessionId)}`);
  }

  function getPostCallResult(sessionId) {
    return request(`/v1/calls/${encodeURIComponent(sessionId)}/post-call`);
  }

  function getTranscript(sessionId) {
    return request(`/v1/calls/${encodeURIComponent(sessionId)}/transcript`);
  }

  return { request, createOutboundCall, getCallStatus, getPostCallResult, getTranscript, getRecording };
}

module.exports = { createChiefVoiceClient };
