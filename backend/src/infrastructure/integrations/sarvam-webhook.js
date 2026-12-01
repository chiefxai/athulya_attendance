"use strict";

function normalizeSarvamWebhook(payload, { eventId } = {}) {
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
  const sourceResult = payload.final_agent_variables || payload.output_agent_variables || {};
  if (!sourceResult || typeof sourceResult !== "object" || Array.isArray(sourceResult)) throw new Error("Sarvam webhook final_agent_variables must be an object");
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
  ]);
  const result = Object.fromEntries(Object.entries(sourceResult).filter(([key]) => allowedResultFields.has(key)));
  let resultInvalid = false;
  if (result.schema_version === "1.0") {
    const validTimestamp = (value) => value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
    const validSummary = typeof result.summary === "string" && typeof result.transcript_summary === "string";
    const validIdentity = result.stage !== "check_in" || (result.identity && typeof result.identity === "object"
      && !Array.isArray(result.identity)
      && ["caregiver_name_matches", "patient_name_matches", "patient_address_matches"].every((key) => typeof result.identity[key] === "boolean")
      && Object.keys(result.identity).every((key) => ["caregiver_name_matches", "patient_name_matches", "patient_address_matches"].includes(key)));
    const attendanceOutcomes = result.stage === "check_in"
      ? ["arrived", "not_arrived", "no_human_answer", "unclear", "wrong_assignment"]
      : ["checked_out", "still_on_duty", "no_human_answer", "unclear", "wrong_assignment"];
    const careManagerOutput = ["check_in", "check_out"].includes(result.stage)
      && ["attendance_confirmed", "callback_requested", "not_confirmed", "notified", "unable_to_contact", "unclear"].includes(result.outcome)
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
    throw new Error("Sarvam webhook arrival_status is unsupported");
  }
  for (const field of ["identity_verified", "follow_up_required", "employeeNameConfirmed", "employee_name_confirmed", "patientNameConfirmed", "patient_name_confirmed", "addressConfirmed", "address_confirmed", "employeeVerified", "employee_verified", "clientVerified", "client_verified", "reachedPatient", "reached_patient", "dutyComplete", "duty_complete"]) {
    if (result[field] != null && typeof result[field] !== "boolean") throw new Error(`Sarvam webhook ${field} must be a boolean`);
  }
  const metadata = payload.webhook_config?.metadata;
  const callAttemptId = String(metadata?.call_attempt_id || "").trim();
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
    resultInvalid,
    transcriptLanguage: null,
    interactionId: payload.interaction_id == null ? null : String(payload.interaction_id).slice(0, 200),
    rawEvent: { StartTime: null, EndTime: new Date().toISOString(), channelProvider: String(channel.channel_provider || "").slice(0, 40) },
    callAttemptId,
  };
}

module.exports = { normalizeSarvamWebhook };
