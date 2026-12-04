"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSarvamWebhook, authenticateSarvamEvent } = require("../src/infrastructure/integrations/sarvam-webhook");

const attemptId = "sarvam-generated-attempt-123";
const internalId = "123e4567-e89b-42d3-a456-426614174000";
const completedPayload = () => ({
  attempt_id: attemptId,
  status: "connected",
  duration: 42,
  interaction_id: "20261130/session-123",
  webhook_config: { metadata: { call_attempt_id: internalId } },
  final_agent_variables: {
    schema_version: "1.0",
    stage: "check_in",
    outcome: "arrived",
    reported_at: "2026-11-30T08:10:00+05:30",
    callback_at: null,
    exception_code: null,
    summary: "Caregiver arrived.",
    transcript_summary: "Caregiver confirmed arrival.",
    identity: { caregiver_name_matches: true, patient_name_matches: true, patient_address_matches: true },
  },
});

test("normalizes Sarvam completion with provider ID, internal correlation, and interaction ID", () => {
  const event = normalizeSarvamWebhook(completedPayload(), { eventId: attemptId });
  assert.equal(event.provider, "sarvam");
  assert.equal(event.providerCallId, attemptId);
  assert.equal(event.callAttemptId, internalId);
  assert.equal(event.interactionId, "20261130/session-123");
  assert.equal(event.resultInvalid, false);
});

test("rejects unsupported status and missing internal call correlation", () => {
  assert.throws(() => normalizeSarvamWebhook({ ...completedPayload(), status: "ringing" }));
  const payload = completedPayload();
  delete payload.webhook_config;
  assert.throws(() => normalizeSarvamWebhook(payload));
});

test("marks malformed structured results for manual review instead of accepting attendance", () => {
  const payload = completedPayload();
  payload.final_agent_variables.identity.patient_name_matches = "yes";
  const event = normalizeSarvamWebhook(payload);
  assert.equal(event.resultInvalid, true);
});

test("normalizes Sarvam flat output fields to the internal attendance identity contract", () => {
  const payload = completedPayload();
  payload.final_agent_variables = {
    schema_version: "1.0",
    stage: "check_in",
    outcome: "arrived",
    reported_at: "2026-11-30T08:10:00+05:30",
    callback_at: "",
    exception_code: "none",
    summary: "Caregiver arrived.",
    transcript_summary: "Caregiver stated the patient details.",
    caregiver_name_matches: "true",
    patient_name_stated: "Patient name spoken",
    patient_address_stated: "Locality spoken",
  };
  const event = normalizeSarvamWebhook(payload);
  assert.equal(event.resultInvalid, false);
  assert.equal(event.postCallResult.identity.caregiver_name_matches, true);
  assert.equal(event.postCallResult.patient_name_stated, "Patient name spoken");
  assert.equal(event.postCallResult.patient_address_stated, "Locality spoken");
  assert.equal(event.postCallResult.callback_at, null);
  assert.equal(event.postCallResult.exception_code, null);
});

test("normalizes flat care-manager booleans from Sarvam", () => {
  const payload = completedPayload();
  payload.final_agent_variables = {
    schema_version: "1.0",
    stage: "check_out",
    outcome: "notified",
    escalation_message_delivered: "true",
    attendance_confirmed: "false",
    reported_at: "",
    callback_at: null,
    exception_code: "no_human_answer",
    summary: "Manager received the alert.",
    transcript_summary: "The manager acknowledged the attendance alert.",
  };
  const event = normalizeSarvamWebhook(payload);
  assert.equal(event.resultInvalid, false);
  assert.equal(event.postCallResult.escalation_message_delivered, true);
  assert.equal(event.postCallResult.attendance_confirmed, false);
  assert.equal(event.postCallResult.reported_at, null);
});

test("authenticated route permits missing echoed metadata, but rejects conflicting metadata", async () => {
  const repository = { getCallAttempt: async () => ({ provider: "sarvam", providerCallId: attemptId }) };
  const payload = completedPayload();
  delete payload.webhook_config;
  const event = await authenticateSarvamEvent({ payload, callAttemptId: internalId, repository });
  assert.equal(event.callAttemptId, internalId);
  payload.webhook_config = { metadata: { call_attempt_id: "wrong" } };
  await assert.rejects(authenticateSarvamEvent({ payload, callAttemptId: internalId, repository }), { status: 400 });
});

test("early webhook is retryable, mismatched provider ID is rejected", async () => {
  const payload = completedPayload();
  const repository = { getCallAttempt: async () => ({ provider: "sarvam", status: "placing", providerCallId: null }) };
  await assert.rejects(authenticateSarvamEvent({ payload, callAttemptId: internalId, repository }), { status: 503 });
  repository.getCallAttempt = async () => ({ provider: "sarvam", providerCallId: "wrong" });
  await assert.rejects(authenticateSarvamEvent({ payload, callAttemptId: internalId, repository }), { status: 400 });
});

test("malformed extraction does not reject an authenticated terminal envelope", async () => {
  const repository = { getCallAttempt: async () => ({ provider: "sarvam", providerCallId: attemptId }) };
  for (const final_agent_variables of [null, [], "bad", {}, { ...completedPayload().final_agent_variables, duty_complete: "bad" }, { ...completedPayload().final_agent_variables, patient_name_stated: true }, { ...completedPayload().final_agent_variables, arrival_status: "unexpected" }]) {
    const event = await authenticateSarvamEvent({ payload: {
      ...completedPayload(), final_agent_variables,
      interaction_transcript: [{ role: "agent", en_text: "Hello" }],
    }, callAttemptId: internalId, repository });
    assert.equal(event.status, "completed");
    assert.equal(event.resultInvalid, true);
    assert.equal(event.durationSeconds, 42);
    assert.equal(event.transcript, "agent: Hello");
    assert.equal(event.interactionId, "20261130/session-123");
  }
});

test("busy, no-answer and failed callbacks ignore malformed extraction", () => {
  for (const status of ["busy", "no_answer", "failed"]) {
    const event = normalizeSarvamWebhook({ ...completedPayload(), status, duration: null, final_agent_variables: [] });
    assert.equal(event.eventType, "call.failed");
    assert.equal(event.failure.retryable, status === "failed");
    assert.equal(event.status, status === "no_answer" ? "no-answer" : status);
    assert.equal(event.durationSeconds, null);
  }
});
