"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSarvamWebhook } = require("../src/infrastructure/integrations/sarvam-webhook");
const { processChiefVoiceResult } = require("../src/domain/attendance/chiefvoice-result");

for (const role of ["employee", "care_manager"]) {
  for (const invalid of [false, true]) {
    test("Sarvam preserves completion and routes no-caller-speech extraction: " + role + " invalid=" + invalid, async () => {
      const tx = {};
      let claimed = false;
      const calls = [];
      const attempt = { id: "internal", sessionId: "session", organizationId: "org", stage: "check_out", callTargetRole: role };
      const expectedReview = !invalid;
      const repository = {
        async claimChiefVoiceWebhookEvent({ client }) { assert.equal(client, tx); if (claimed) return false; claimed = true; return true; },
        async updateCallByProviderId(event, client) { assert.equal(client, tx); assert.equal(event.status, "completed"); assert.equal(event.interactionId, "20261204/demo"); assert.equal(event.durationSeconds, 6); calls.push("completion"); return attempt; },
        async clearSarvamAgentContext(id, client) { assert.equal(client, tx); calls.push("clear"); },
        async getAttendanceSession(id, client) { assert.equal(client, tx); return { checkOutStatus: "calling", language: "ta" }; },
        async saveTranscript(args, client) { assert.equal(client, tx); assert.equal(args.text, "agent: Hello"); calls.push("transcript"); },
        async setStageStatus(id, stage, status, patch, client) {
          assert.equal(client, tx);
          assert.equal(stage, "check_out");
          calls.push(status);
          if (status === "review") assert.equal(patch.reason, "sarvam_result_stage_mismatch");
          if (status === "processing") assert.equal(patch.reason, "chiefvoice_post_call_completed");
        },
        async saveCallOutcome(id, outcome, client) { assert.equal(client, tx); assert.equal(id, "internal"); assert.ok(outcome); calls.push("outcome"); },
      };
      const queue = {
        transaction: fn => fn(tx),
        async enqueue(type, payload, options) {
          assert.equal(options.client, tx);
          calls.push(type);
          if (type === "sync_sarvam_artifacts") {
            assert.equal(options.idempotencyKey, "sarvam-artifacts:internal:0");
          } else if (role === "care_manager") {
            assert.equal(type, "process_call_result");
            assert.equal(options.idempotencyKey, "call-result:internal");
          } else {
            assert.equal(type, "extract_intent");
            assert.equal(options.idempotencyKey, "extract:internal");
          }
        },
      };
      const event = normalizeSarvamWebhook({
        attempt_id: "provider", status: "connected", duration: 6.14, interaction_id: "20261204/demo",
        interaction_transcript: [{ role: "agent", en_text: "Hello" }],
        final_agent_variables: invalid ? null : {
          schema_version: "1.0", stage: "check_in", outcome: "no_human_answer",
          reported_at: null, callback_at: null, exception_code: "no_human_answer",
          summary: "No response", transcript_summary: "No response",
          identity: { caregiver_name_matches: false, patient_name_matches: false, patient_address_matches: false },
        },
      }, { routeAttemptId: "internal" });
      assert.equal(event.resultInvalid, invalid);
      const result = await processChiefVoiceResult({ event, repository, queue });
      assert.equal(Boolean(result.reviewRequired), expectedReview);
      if (expectedReview) {
        assert.equal(result.reviewReason, "sarvam_result_stage_mismatch");
        assert.deepEqual(calls, ["completion", "clear", "sync_sarvam_artifacts", "transcript", "review"]);
      } else {
        assert.deepEqual(calls, role === "care_manager"
          ? ["completion", "clear", "sync_sarvam_artifacts", "transcript", "outcome", "process_call_result"]
          : ["completion", "clear", "sync_sarvam_artifacts", "transcript", "outcome", "processing", "extract_intent"]);
      }
      assert.deepEqual(await processChiefVoiceResult({ event, repository, queue }), { duplicate: true });
      const expectedCallCount = expectedReview ? 5 : (role === "care_manager" ? 6 : 7);
      assert.equal(calls.length, expectedCallCount);
    });
  }
}
