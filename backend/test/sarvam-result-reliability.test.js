"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeSarvamWebhook } = require("../src/infrastructure/integrations/sarvam-webhook");
const { processChiefVoiceResult } = require("../src/domain/attendance/chiefvoice-result");

for (const role of ["employee", "care_manager"]) {
  for (const invalid of [false, true]) {
    test("Sarvam preserves completion and artifacts on invalid extraction: " + role + " invalid=" + invalid, async () => {
      const tx = {};
      let claimed = false;
      const calls = [];
      const attempt = { id: "internal", sessionId: "session", organizationId: "org", stage: "check_out", callTargetRole: role };
      const repository = {
        async claimChiefVoiceWebhookEvent({ client }) { assert.equal(client, tx); if (claimed) return false; claimed = true; return true; },
        async updateCallByProviderId(event, client) { assert.equal(client, tx); assert.equal(event.status, "completed"); assert.equal(event.interactionId, "20261204/demo"); assert.equal(event.durationSeconds, 6); calls.push("completion"); return attempt; },
        async clearSarvamAgentContext(id, client) { assert.equal(client, tx); calls.push("clear"); },
        async getAttendanceSession(id, client) { assert.equal(client, tx); return { checkOutStatus: "calling", language: "ta" }; },
        async saveTranscript(args, client) { assert.equal(client, tx); assert.equal(args.text, "agent: Hello"); calls.push("transcript"); },
        async setStageStatus(id, stage, status, patch, client) { assert.equal(client, tx); assert.equal(stage, "check_out"); assert.equal(status, "review"); assert.equal(patch.reason, invalid ? "sarvam_post_call_result_invalid" : "sarvam_result_stage_mismatch"); calls.push("review"); },
        async saveCallOutcome() { assert.fail("Invalid extraction must not be saved as a validated outcome"); },
      };
      const queue = {
        transaction: fn => fn(tx),
        async enqueue(type, payload, options) { assert.equal(options.client, tx); assert.equal(type, "sync_sarvam_artifacts"); assert.equal(options.idempotencyKey, "sarvam-artifacts:internal:0"); calls.push("artifacts"); },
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
      assert.equal(result.reviewRequired, true);
      assert.deepEqual(calls, ["completion", "clear", "artifacts", "transcript", "review"]);
      assert.deepEqual(await processChiefVoiceResult({ event, repository, queue }), { duplicate: true });
      assert.equal(calls.length, 5);
    });
  }
}
