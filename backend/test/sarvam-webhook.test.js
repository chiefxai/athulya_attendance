"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSarvamWebhook } = require("../src/infrastructure/integrations/sarvam-webhook");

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
