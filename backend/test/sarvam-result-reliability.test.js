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
          if (status === "review") {
            assert.equal(patch.reason, "sarvam_result_stage_mismatch");
            assert.equal(patch.expectedStage,"check_out");
            assert.equal(patch.returnedStage,"check_in");
          }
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

test("user-labeled iPhone voicemail with invalid extraction follows the no-answer path", async () => {
  const tx = {};
  const calls = [];
  const attempt = { id: "internal-voicemail", sessionId: "session", organizationId: "org", stage: "check_in", callTargetRole: "employee" };
  const repository = {
    async claimChiefVoiceWebhookEvent() { return true; },
    async updateCallByProviderId() { return attempt; },
    async clearSarvamAgentContext() { calls.push("clear"); },
    async getAttendanceSession() { return { checkInStatus: "calling", language: "ta" }; },
    async saveTranscript() { calls.push("transcript"); },
    async saveCallOutcome(_id, outcome) { calls.push("outcome"); assert.equal(outcome.employeeIntent, undefined); },
    async setStageStatus(_id, _stage, status, patch) { calls.push(status); if (status === "processing") assert.equal(patch.reason, "chiefvoice_post_call_completed"); },
  };
  const queue = {
    transaction: fn => fn(tx),
    async enqueue(type) { calls.push(type); },
  };
  const event = normalizeSarvamWebhook({
    attempt_id: "provider-voicemail", status: "connected", duration: 8, interaction_id: "20261204/voicemail",
    interaction_transcript: [{ role: "user", en_text: "Your call has been forwarded to voicemail." }],
    final_agent_variables: null,
  }, { routeAttemptId: "internal-voicemail" });
  assert.equal(event.resultInvalid, true);
  const result = await processChiefVoiceResult({ event, repository, queue });
  assert.equal(result.reviewRequired, undefined);
  assert.deepEqual(calls, ["clear", "sync_sarvam_artifacts", "transcript", "outcome", "processing", "extract_intent"]);
});

test("manual verification preserves stage mismatch evidence without changing attendance or scheduling retries",async()=>{
  const writes=[], tx={};
  const attempt={id:"manual",organizationId:"org",sessionId:"closed",stage:"check_in",callTargetRole:"employee",
    manualVerification:{scheduledAt:"2026-12-07T14:30:00Z"}};
  const repository={
    claimChiefVoiceWebhookEvent:async()=>true,
    updateCallByProviderId:async()=>attempt,
    clearSarvamAgentContext:async()=>{},
    saveTranscript:async()=>writes.push("transcript"),
    saveCallOutcome:async(id,outcome)=>{assert.equal(id,attempt.id);writes.push(outcome);},
    setStageStatus:async()=>{throw new Error("manual verification must not mutate attendance");},
  };
  const queue={transaction:fn=>fn(tx),enqueue:async(type)=>{assert.equal(type,"sync_sarvam_artifacts");writes.push(type);}};
  const event={provider:"sarvam",eventId:"event",providerCallId:"provider",eventType:"call.analysis.completed",status:"completed",
    interactionId:"interaction",transcript:"user: I am at work",postCallResult:{stage:"check_out",outcome:"checked_out"}};
  const result=await processChiefVoiceResult({event,repository,queue});
  assert.equal(result.reviewReason,"sarvam_result_stage_mismatch");
  assert.deepEqual(writes.slice(0,2),["sync_sarvam_artifacts","transcript"]);
  assert.equal(writes[2].reviewRequired,true);
  assert.equal(writes[2].expectedStage,"check_in");
  assert.equal(writes[2].returnedStage,"check_out");
});

test("manual checkout callback is recorded for review without automatic dispatch", async () => {
  const tx = {}, writes = [];
  const attempt = {id:"manual",organizationId:"org",sessionId:"closed",stage:"check_out",
    attemptNumber:3,callTargetRole:"employee",manualVerification:{taskId:"task",scheduledAt:"2026-12-12T02:30:00Z"}};
  let claimed = false;
  const repository = {
    claimChiefVoiceWebhookEvent: async () => { if (claimed) return false; claimed=true; return true; },
    updateCallByProviderId: async () => attempt,
    clearSarvamAgentContext: async () => {},
    saveTranscript: async () => {},
    saveCallOutcome: async () => {},
    recordManualVerificationCallback: async (a, date, client) => {
      assert.equal(a,attempt); assert.equal(client,tx); writes.push(date);
    },
  };
  const queue = {transaction: fn=>fn(tx),enqueue: async ()=>{throw new Error("unexpected dispatch");}};
  const event = {provider:"sarvam",eventId:"event",providerCallId:"provider",status:"completed",
    endedAt:"2026-12-12T16:25:00Z",transcript:"user: Tomorrow at 8 PM",
    postCallResult:{stage:"check_out",outcome:"still_on_duty",callback_at:"2026-12-13T20:00:00+05:30",
      identity:{caregiver_name_matches:true}}};
  assert.equal((await processChiefVoiceResult({event,repository,queue})).reviewRequired,true);
  assert.deepEqual(await processChiefVoiceResult({event,repository,queue}),{duplicate:true});
  assert.deepEqual(writes,["2026-12-13T14:30:00.000Z"]);
});
