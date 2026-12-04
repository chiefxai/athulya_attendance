"use strict";

function normalizeSarvamWebhook(payload, { eventId, routeAttemptId } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Sarvam webhook body must be a JSON object");
  const attemptId = String(payload.attempt_id || "").trim();
  const status = String(payload.status || "").trim().toLowerCase();
  if (!attemptId || attemptId.length > 200) throw new Error("Sarvam webhook is missing a valid attempt_id");
  if (eventId && eventId !== attemptId) throw new Error("Sarvam webhook attempt ID does not match the callback route");
  if (!new Set(["connected", "no_answer", "busy", "failed"]).has(status)) throw new Error("Sarvam webhook status is unsupported");
  if (typeof payload.duration === "number" && (!Number.isFinite(payload.duration) || payload.duration < 0)) throw new Error("Sarvam webhook duration is invalid");
  const transcript = Array.isArray(payload.interaction_transcript)
    ? payload.interaction_transcript.map((turn) => {
      if (!turn || typeof turn !== "object") return "";
      const role = String(turn.role || "").trim().slice(0, 20);
      const text = String(turn.en_text || turn.indic_text || "").trim();
      return text ? `${role || "speaker"}: ${text}` : "";
    }).filter(Boolean).join("\n").slice(0, 1_000_000) || null
    : null;
  // Extraction is not the transport envelope. Preserve the terminal event
  // even if the provider's analysis is missing or malformed.
  const suppliedResult = payload.final_agent_variables ?? payload.output_agent_variables;
  const malformedResult = suppliedResult == null || typeof suppliedResult !== "object" || Array.isArray(suppliedResult);
  const sourceResult = malformedResult ? {} : suppliedResult;
  const allowedResultFields = new Set([
    "schema_version", "stage", "outcome", "reported_at", "callback_at", "exception_code", "summary", "transcript_summary", "identity",
    "escalation_message_delivered",
    "attendance_confirmed", "care_manager_outcome", "callback_at", "reported_at",
    "caregiver_name_matches", "patient_name_matches", "patient_address_matches", "employeeIntent", "employee_intent",
    "employeeNameConfirmed", "employee_name_confirmed", "patientNameConfirmed", "patient_name_confirmed",
    "addressConfirmed", "address_confirmed", "employeeVerified", "employee_verified", "clientVerified", "client_verified",
    "reachedPatient", "reached_patient", "dutyComplete", "duty_complete", "reportedArrivalTime", "reported_arrival_time",
    "reportedDepartureTime", "reported_departure_time", "reportedArrivalTimeMentioned", "reported_arrival_time_mentioned",
    "reportedDepartureTimeMentioned", "reported_departure_time_mentioned", "requestedCallbackAt", "requested_callback_at",
    "exceptionCode", "exception_code", "arrival_status", "staff_name", "patient_name", "patient_address",
    "expected_arrival_time", "identity_verified", "follow_up_required", "conversation_summary",
    "patient_name_stated", "patient_address_stated", "caregiver_name_matches",
  ]);
  const result = Object.fromEntries(Object.entries(sourceResult).filter(([key]) => allowedResultFields.has(key)));
  // Sarvam's builder exposes output variables as flat string/enum fields, while
  // the app's versioned attendance contract keeps identity checks nested and
  // boolean. Normalize those fields here so the webhook contract stays stable.
  let malformedFields = false;
  const asBoolean = (value) => {
    if (typeof value === "boolean") return value;
    if (typeof value !== "string") return undefined;
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
    return undefined;
  };
  for (const field of ["attendance_confirmed", "escalation_message_delivered", "caregiver_name_matches", "patient_name_matches", "patient_address_matches"]) {
    if (field in result) {
      const normalized = asBoolean(result[field]);
      if (result[field] != null && normalized === undefined) malformedFields = true;
      result[field] = normalized;
    }
  }
  if (!result.identity && ("patient_name_matches" in result || "patient_address_matches" in result || "caregiver_name_matches" in result)) {
    result.identity = {
      ...(asBoolean(result.caregiver_name_matches) === undefined ? {} : { caregiver_name_matches: asBoolean(result.caregiver_name_matches) }),
      ...(asBoolean(result.patient_name_matches) === undefined ? {} : { patient_name_matches: asBoolean(result.patient_name_matches) }),
      ...(asBoolean(result.patient_address_matches) === undefined ? {} : { patient_address_matches: asBoolean(result.patient_address_matches) }),
    };
  }
  for (const field of ["reported_at", "callback_at"]) {
    if (typeof result[field] === "string" && !result[field].trim()) result[field] = null;
  }
  if (typeof result.exception_code === "string" && ["", "none", "null"].includes(result.exception_code.trim().toLowerCase())) {
    result.exception_code = null;
  }
  let resultInvalid = false;
  if (result.schema_version === "1.0") {
    const validTimestamp = (value) => value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
    const validSummary = typeof result.summary === "string" && typeof result.transcript_summary === "string";
    const validIdentity = result.stage !== "check_in"
      || (result.identity && typeof result.identity === "object"
        && !Array.isArray(result.identity)
        && ["caregiver_name_matches", "patient_name_matches", "patient_address_matches"].every((key) => typeof result.identity[key] === "boolean")
        && Object.keys(result.identity).every((key) => ["caregiver_name_matches", "patient_name_matches", "patient_address_matches"].includes(key)))
      || (typeof result.caregiver_name_matches === "boolean"
        && (result.patient_name_stated === null || typeof result.patient_name_stated === "string")
        && (result.patient_address_stated === null || typeof result.patient_address_stated === "string"));
    const attendanceOutcomes = result.stage === "check_in"
      ? ["arrived", "not_arrived", "no_human_answer", "unclear", "wrong_assignment"]
      : ["checked_out", "still_on_duty", "no_human_answer", "unclear", "wrong_assignment"];
    const careManagerOutput = ["check_in", "check_out"].includes(result.stage)
      && ["attendance_confirmed", "attendance_not_confirmed", "not_arrived", "still_on_duty", "notified", "unable_to_contact", "unclear"].includes(result.outcome)
      && (result.attendance_confirmed == null || typeof result.attendance_confirmed === "boolean")
      && validTimestamp(result.reported_at) && validTimestamp(result.callback_at)
      && typeof result.summary === "string" && typeof result.transcript_summary === "string";
    const attendanceOutput = ["check_in", "check_out"].includes(result.stage)
      && attendanceOutcomes.includes(result.outcome)
      && validIdentity
      && validTimestamp(result.reported_at)
      && validTimestamp(result.callback_at)
      && (result.exception_code === null || typeof result.exception_code === "string")
      && validSummary;
    resultInvalid = !attendanceOutput && !careManagerOutput;
  } else {
    resultInvalid = true;
  }
  if (typeof result.arrival_status === "string" && !["arrived", "not_arrived", "unclear"].includes(result.arrival_status)) {
    resultInvalid = true;
  }
  for (const field of ["identity_verified", "follow_up_required", "employeeNameConfirmed", "employee_name_confirmed", "patientNameConfirmed", "patient_name_confirmed", "addressConfirmed", "address_confirmed", "employeeVerified", "employee_verified", "clientVerified", "client_verified", "reachedPatient", "reached_patient", "dutyComplete", "duty_complete"]) {
    if (result[field] != null && typeof result[field] !== "boolean") resultInvalid = true;
  }
  for (const field of ["attendance_confirmed", "escalation_message_delivered"]) {
    if (result[field] != null && typeof result[field] !== "boolean") resultInvalid = true;
  }
  for (const field of ["patient_name_stated", "patient_address_stated"]) {
    if (result[field] != null && typeof result[field] !== "string") resultInvalid = true;
  }
  const metadata = payload.webhook_config?.metadata;
  const echoedAttemptId = String(metadata?.call_attempt_id || "").trim();
  if (routeAttemptId && echoedAttemptId && echoedAttemptId !== routeAttemptId) throw new Error("Sarvam callback correlation mismatch");
  const callAttemptId = echoedAttemptId || routeAttemptId || "";
  if (!callAttemptId || callAttemptId.length > 200) throw new Error("Sarvam webhook is missing call_attempt_id correlation metadata");
  if (status !== "connected") {
    const failureCode = status === "no_answer" ? "no_answer" : status === "busy" ? "busy" : "sarvam_provider_failure";
    return {
      provider: "sarvam", eventId: attemptId, eventType: "call.failed", providerCallId: attemptId,
      status: status === "no_answer" ? "no-answer" : status,
      durationSeconds: payload.duration == null ? null : Math.round(payload.duration),
      endedAt: new Date().toISOString(), failure: { stage: "call", code: failureCode, retryable: status === "failed", attempts: null },
      rawEvent: { EndTime: new Date().toISOString() },
      callAttemptId,
    };
  }
  const channel = payload.channel_info && typeof payload.channel_info === "object" ? payload.channel_info : {};
  return {
    provider: "sarvam", eventId: attemptId, eventType: "call.completed", providerCallId: attemptId,
    status: "completed", durationSeconds: payload.duration == null ? null : Math.round(payload.duration),
    endedAt: new Date().toISOString(), postCallResult: result, transcript,
    resultInvalid: resultInvalid || malformedResult || malformedFields,
    transcriptLanguage: null,
    interactionId: payload.interaction_id == null ? null : String(payload.interaction_id).slice(0, 200),
    rawEvent: { StartTime: null, EndTime: new Date().toISOString(), channelProvider: String(channel.channel_provider || "").slice(0, 40) },
    callAttemptId,
  };
}

// Only use route correlation after authenticating the per-call token.
async function authenticateSarvamEvent({ payload, callAttemptId, repository }) {
  let event;
  try { event = normalizeSarvamWebhook(payload, { routeAttemptId: callAttemptId }); }
  catch (error) { throw Object.assign(error, { status: 400, safeCode: "invalid_sarvam_payload" }); }
  const attempt = await repository.getCallAttempt(callAttemptId);
  if (!attempt || attempt.provider !== "sarvam") {
    throw Object.assign(new Error("Provider attempt correlation mismatch"), { status: 400, safeCode: "provider_attempt_mismatch" });
  }
  if (!attempt.providerCallId && attempt.status === "placing") {
    throw Object.assign(new Error("Provider attempt is not yet persisted"), { status: 503, safeCode: "provider_attempt_pending" });
  }
  if (attempt.providerCallId !== event.providerCallId) {
    throw Object.assign(new Error("Provider attempt correlation mismatch"), { status: 400, safeCode: "provider_attempt_mismatch" });
  }
  return event;
}

module.exports = { normalizeSarvamWebhook, authenticateSarvamEvent };
