"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { processChiefVoiceResult, processChiefVoiceFailure } = require("../src/domain/attendance/chiefvoice-result");

for (const failure of [false, true]) {
  test("Sarvam webhook reuses transaction client: failure=" + failure, async () => {
    const client = {};
    const attempt = { id: "internal", sessionId: "session", stage: "check_in", callTargetRole: "employee" };
    const repository = {
      async claimChiefVoiceWebhookEvent(args) { assert.equal(args.client, client); return true; },
      async updateCallByProviderId(event, c) { assert.equal(c, client); assert.equal(event.interactionId, "interaction"); return attempt; },
      async clearSarvamAgentContext(id, c) { assert.equal(c, client); },
      async getAttendanceSession(id, c) { assert.equal(c, client); return { language: "en" }; },
      async saveTranscript(args, c) { assert.equal(c, client); },
      async setStageStatus(id, stage, status, patch, c) { assert.equal(c, client); },
    };
    const queue = {
      transaction: fn => fn(client),
      async enqueue(type, payload, options) { assert.equal(options.client, client); },
    };
    const event = { provider: "sarvam", eventId: "event", providerCallId: "provider", callAttemptId: "internal",
      interactionId: "interaction", transcript: "test", resultInvalid: true, status: "completed",
      ...(failure ? { eventType: "call.failed", failure: { code: "busy", retryable: false } } : { eventType: "call.completed" }) };
    const handler = failure ? processChiefVoiceFailure : processChiefVoiceResult;
    const result = await handler({ event, repository, queue });
    assert.equal(result.duplicate, false);
  });
}
