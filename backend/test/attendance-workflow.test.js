"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createAttendanceHandlers,
  chooseAttendanceAction,
  inferRequestedCallbackAt,
  chiefVoiceTemplateScenario,
  isAllowedDevCallRecipient,
} = require("../src/domain/attendance/workflow");
const { createChiefVoiceClient } = require("../src/infrastructure/integrations/chiefvoice-client");

test("selects the correct live and follow-up template scenario", () => {
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_in", attemptNumber: 1 }), "CHECK_IN");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_out", attemptNumber: 1 }), "CHECK_OUT");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_in", attemptNumber: 2, consecutiveNoAnswer: 1 }), "CHECK_IN_RETRY");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_out", attemptNumber: 2, consecutiveNoAnswer: 1 }), "CHECK_OUT_RETRY");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_in", attemptNumber: 2, consecutiveNoAnswer: 0 }), "CHECK_IN_FOLLOW_UP");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_out", attemptNumber: 2, consecutiveNoAnswer: 0 }), "CHECK_OUT_FOLLOW_UP");
  assert.equal(chiefVoiceTemplateScenario({ stage: "check_out", context: { call_purpose: "care_manager_escalation" } }), "CARE_MANAGER_ESCALATION");
});

test("check-in delay requests a follow-up instead of confirming attendance", () => {
  const decision = chooseAttendanceAction("check_in", {
    employeeIntent: "will_arrive_later",
    requestedCallbackAt: "2026-11-17T04:00:00.000Z",
  });
  assert.equal(decision.action, "follow_up");
  assert.equal(decision.runAt, "2026-11-17T04:00:00.000Z");
});

test("check-in requires Sarvam to confirm both patient identity fields", () => {
  const confirmed = {
    employeeIntent: "arrival_confirmed",
    patientNameConfirmed: true,
    addressConfirmed: true,
    reachedPatient: true,
    reportedArrivalTime: "2026-11-17T04:00:00.000Z",
  };
  assert.equal(chooseAttendanceAction("check_in", confirmed).action, "confirm_stage");
  assert.deepEqual(chooseAttendanceAction("check_in", { ...confirmed, patientNameConfirmed: false }), {
    action: "review", reason: "check_in_not_confirmed",
  });
  assert.deepEqual(chooseAttendanceAction("check_in", { ...confirmed, addressConfirmed: false }), {
    action: "review", reason: "check_in_not_confirmed",
  });
});

test("check-out while still on duty requests a follow-up instead of completing attendance", () => {
  const decision = chooseAttendanceAction("check_out", {
    employeeIntent: "still_on_duty",
    requestedCallbackAt: "2026-11-17T04:05:00.000Z",
  });
  assert.equal(decision.action, "follow_up");
  assert.equal(decision.runAt, "2026-11-17T04:05:00.000Z");
});

test("check-out without an explicitly reported exact time requires review", async () => {
  const attempt = {
    id: "attempt-checkout-no-time", sessionId: "session-checkout-no-time", stage: "check_out",
    provider: "sarvam", status: "completed", endedAt: "2026-12-04T12:00:00.000Z",
    outcome: { employeeIntent: "departure_confirmed", dutyComplete: true, reportedDepartureTimeMentioned: false },
  };
  const saved = [];
  const queued = [];
  const repository = {
    getCallAttempt: async () => attempt,
    getAttendanceSession: async () => ({ id: attempt.sessionId, scheduledEndAt: "2026-12-04T11:55:00.000Z", activeContext: {} }),
    getTranscriptForCall: async () => ({ text: "customer: Yes, I checked out." }),
    saveCallOutcome: async (_id, outcome) => saved.push(outcome),
  };
  const handlers = createAttendanceHandlers({ repository, queue: { enqueue: async (...args) => queued.push(args) }, chiefvoice: {}, backend: {} });

  await handlers.extract_intent({ callAttemptId: attempt.id });

  assert.equal(saved[0].employeeIntent, "unclear");
  assert.equal(saved[0].reportedDepartureTime, null);
  assert.equal(saved[0].exceptionCode, "reported_departure_time_missing");
  assert.equal(queued[0][0], "evaluate_attendance");
});

test("agent-only Sarvam transcript is treated as no caller speech", async () => {
  const attempt = {
    id: "attempt-agent-only", sessionId: "session-agent-only", stage: "check_in",
    provider: "sarvam", status: "completed", endedAt: "2026-12-04T12:00:00.000Z",
    outcome: { employeeIntent: "unclear", requestedCallbackAt: null },
  };
  const saved = [];
  const queued = [];
  const repository = {
    getCallAttempt: async () => attempt,
    getAttendanceSession: async () => ({ id: attempt.sessionId, scheduledStartAt: "2026-12-04T11:55:00.000Z", activeContext: {} }),
    getTranscriptForCall: async () => ({ text: "agent: Hello, Mock Caregiver. Have you reached the patient's house?" }),
    saveCallOutcome: async (_id, outcome) => saved.push(outcome),
  };
  const handlers = createAttendanceHandlers({ repository, queue: { enqueue: async (...args) => queued.push(args) }, chiefvoice: {}, backend: {} });

  await handlers.extract_intent({ callAttemptId: attempt.id });

  assert.equal(saved[0].employeeIntent, "no_human_answer");
  assert.equal(saved[0].reportedArrivalTime, null);
  assert.equal(queued[0][0], "evaluate_attendance");
});

test("callback time can be inferred from an English transcript", () => {
  const reference = new Date("2026-11-17T04:00:00.000Z");
  assert.equal(
    inferRequestedCallbackAt("Please call me in five minutes.", reference),
    "2026-11-17T04:05:00.000Z",
  );
});

test("callback time can be inferred from a Tamil transcript", () => {
  const reference = new Date("2026-11-17T04:00:00.000Z");
  assert.equal(
    inferRequestedCallbackAt("ஐந்து நிமிடங்கள் கழித்து அழைக்கவும்", reference),
    "2026-11-17T04:05:00.000Z",
  );
});

test("an unclear delay is not silently treated as confirmed attendance", () => {
  const decision = chooseAttendanceAction("check_in", {
    employeeIntent: "will_arrive_later",
  });
  assert.equal(decision.action, "follow_up");
  assert.equal(decision.runAt, null);
});

test("provider capacity deferrals retry without starting an unreserved call", async () => {
  const jobs = [];
  let markCallPlacingCalls = 0;
  const repository = {
    getAttendanceSession: async () => ({
      id: "session-capacity", organizationId: "athulya", sessionStatus: "active",
      checkInStatus: "scheduled", checkInTask: { id: "task-capacity" },
      employee: { name: "Mock Caregiver", phoneNumber: "+916384670687" },
    }),
    createCallAttempt: async () => ({ id: "attempt-capacity", shouldPlace: true, status: "scheduled" }),
    reserveOutboundCallSlot: async () => ({ reserved: false, reason: "dispatch_capacity", retryAfterMs: 5_000 }),
    markCallPlacing: async () => { markCallPlacingCalls += 1; return true; },
  };
  const queue = { enqueue: async (...args) => jobs.push(args) };
  const handlers = createAttendanceHandlers({ repository, queue, chiefvoice: {}, backend: {} });

  await handlers.place_call({ sessionId: "session-capacity", taskId: "task-capacity", stage: "check_in", attemptNumber: 1 });

  assert.equal(markCallPlacingCalls, 0);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0][0], "place_call");
  assert.equal(jobs[0][1].capacityWaitCount, 1);
  assert.ok(jobs[0][2].runAt.getTime() >= Date.now() + 4_900);
});

test("explicit provider no-answer placement failures enter the retry result flow", async (t) => {
  const previous = process.env.CALL_PROVIDER;
  process.env.CALL_PROVIDER = "sarvam";
  t.after(() => previous === undefined ? delete process.env.CALL_PROVIDER : process.env.CALL_PROVIDER = previous);
  const jobs = [];
  const statusChanges = [];
  let noAnswerFailure;
  let placementFailureMarked = false;
  const session = {
    id: "session-no-answer", organizationId: "athulya", sessionStatus: "active",
    checkInStatus: "scheduled", checkInTask: { id: "task-no-answer" },
    employee: { name: "Mock Caregiver", phoneNumber: "+916384670687" },
    patient: { name: "Mock Patient", address: "Chennai" }, activeContext: { checkIn: {} },
  };
  const repository = {
    getAttendanceSession: async () => session,
    createCallAttempt: async () => ({ id: "attempt-no-answer", shouldPlace: true, status: "scheduled" }),
    reserveOutboundCallSlot: async () => ({ reserved: true }),
    markCallPlacing: async () => true,
    setStageStatus: async (_id, _stage, status, patch) => statusChanges.push({ status, patch }),
    setSarvamAttemptTargetPhone: async () => {},
    setSarvamWebhookTokenHash: async () => {},
    setSarvamAgentVariables: async () => {},
    getOrganizationCallSettings: async () => ({}),
    markCallNoAnswer: async (_id, failure) => { noAnswerFailure = failure; },
    releaseOutboundCallSlot: async () => {},
    markCallPlacementFailed: async () => { placementFailureMarked = true; },
  };
  const handlers = createAttendanceHandlers({
    repository,
    queue: { enqueue: async (...job) => jobs.push(job) },
    chiefvoice: { createOutboundCall: async () => { throw new Error("Caregiver not answered"); } },
    backend: {},
  });

  await handlers.place_call({ sessionId: session.id, taskId: "task-no-answer", stage: "check_in", attemptNumber: 1 });

  assert.deepEqual(noAnswerFailure, { code: "no_answer" });
  assert.equal(placementFailureMarked, false);
  assert.equal(statusChanges.at(-1).status, "retry");
  assert.equal(statusChanges.at(-1).patch.reason, "provider_no_answer");
  assert.equal(jobs[0][0], "process_call_result");
  assert.equal(jobs[0][1].callAttemptId, "attempt-no-answer");
});

test("outbound attendance request stays within ChiefVoice's combined context limit", async (t) => {
  const envNames = ["CHIEFVOICE_TEMPLATE_CHECK_IN_LIVE_ID", "CHIEFVOICE_TEMPLATE_CHECK_IN_POST_CALL_ID", "APP_TIMEZONE", "CALL_PROVIDER"];
  const previous = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  t.after(() => envNames.forEach((name) => previous[name] === undefined ? delete process.env[name] : process.env[name] = previous[name]));
  process.env.CHIEFVOICE_TEMPLATE_CHECK_IN_LIVE_ID = "check-in-live";
  process.env.CHIEFVOICE_TEMPLATE_CHECK_IN_POST_CALL_ID = "check-in-post";
  process.env.APP_TIMEZONE = "Asia/Kolkata";
  process.env.CALL_PROVIDER = "chiefvoice";

  const session = {
    id: "session-1", organizationId: "athulya", sessionStatus: "scheduled",
    checkInStatus: "scheduled", checkInTask: { id: "task-1" },
    scheduledStartAt: "2026-11-24T09:00:00+05:30", scheduledEndAt: "2026-11-24T17:00:00+05:30",
    language: "ta", fromNumber: "+911234567890",
    employee: { name: "Test Caregiver", phoneNumber: "+919876543210" },
    patient: { name: "Test Patient", address: "12 Example Road, Chennai, Tamil Nadu" },
    assignmentMetadata: { assignmentId: "assignment-1", source: "test" },
    activeContext: { checkIn: {} },
  };
  let serializedContextBytes;
  const chiefvoice = createChiefVoiceClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      const normalizeChiefVoiceSchema = (node) => ({
        type: node.type,
        ...(node.description !== undefined ? { description: node.description } : {}),
        properties: Object.fromEntries(Object.entries(node.properties || {}).map(([key, value]) => [key, normalizeChiefVoiceSchema(value)])),
        required: node.required || [],
        ...(node.items ? { items: normalizeChiefVoiceSchema(node.items) } : {}),
        ...(node.enum ? { enum: node.enum } : {}),
        additionalProperties: node.additionalProperties ?? false,
      });
      serializedContextBytes = Buffer.byteLength(JSON.stringify({
        live_agent_context: body.live_agent.context,
        post_call_context: body.post_call.context,
        post_call_workflow_id: null,
        post_call_output_schema: normalizeChiefVoiceSchema(body.post_call.output_schema),
        post_call_tools: body.post_call.tools,
        post_call_time_zone: body.post_call.time_zone,
        post_call_time_format: body.post_call.time_format,
        include_live_agent_context: body.post_call.include_live_agent_context,
        workflow_context: body.post_call.workflow_context ?? body.post_call.context,
      }));
      return { ok: true, status: 202, text: async () => JSON.stringify({ session_id: "provider-session-1" }) };
    },
  });
  const repository = {
    getAttendanceSession: async () => session,
    createCallAttempt: async () => ({ id: "attempt-1", shouldPlace: true, status: "scheduled" }),
    reserveOutboundCallSlot: async () => true,
    markCallPlacing: async () => true,
    setStageStatus: async () => {},
    getOrganizationCallSettings: async () => ({}),
    attachProviderCallId: async () => {},
  };
  const handlers = createAttendanceHandlers({
    repository,
    queue: { enqueue: async () => {} },
    chiefvoice,
    backend: {},
  });

  await handlers.place_call({ sessionId: session.id, taskId: "task-1", stage: "check_in", attemptNumber: 1 });

  assert.ok(serializedContextBytes < 10_000, `ChiefVoice context payload was ${serializedContextBytes} bytes (10 KB safety budget)`);
});


test("Placement rejects invalid caregiver phone numbers before requesting a provider call in every environment", async (t) => {
  const previous = { environment: process.env.ENVIRONMENT, provider: process.env.CALL_PROVIDER };
  t.after(() => {
    for (const [name, value] of [["ENVIRONMENT", previous.environment], ["CALL_PROVIDER", previous.provider]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.CALL_PROVIDER = "sarvam";
  const statusChanges = [];
  let providerRequests = 0;
  let placementFailure = false;
  const session = {
    id: "session-non-mock", organizationId: "athulya", sessionStatus: "active",
    checkInStatus: "scheduled", checkInTask: { id: "task-non-mock" },
    employee: { name: "Other Caregiver", phoneNumber: "invalid" },
    patient: { name: "Mock Patient", address: "Chennai" }, activeContext: { checkIn: {} },
  };
  const repository = {
    getAttendanceSession: async () => session,
    getOrganizationCallSettings: async () => ({}),
    createCallAttempt: async () => ({ id: "attempt-non-mock", shouldPlace: true, status: "scheduled" }),
    reserveOutboundCallSlot: async () => ({ reserved: true }),
    markCallPlacing: async () => true,
    markCallPlacementFailed: async () => { placementFailure = true; },
    releaseOutboundCallSlot: async () => {},
    setStageStatus: async (_id, _stage, status, patch) => statusChanges.push({ status, patch }),
  };
  const handlers = createAttendanceHandlers({
    repository,
    queue: { enqueue: async () => {} },
    chiefvoice: { createOutboundCall: async () => { providerRequests += 1; return { attempt_id: "unexpected" }; } },
    backend: {},
  });

  for (const environment of ["qa", "dev", "prod"]) {
    process.env.ENVIRONMENT = environment;
    placementFailure = false;
    await handlers.place_call({ sessionId: session.id, taskId: "task-non-mock", stage: "check_in", attemptNumber: 1 });
    assert.equal(providerRequests, 0);
    assert.equal(placementFailure, true);
    assert.equal(statusChanges.at(-1).status, "review");
    assert.equal(statusChanges.at(-1).patch.reason, "caregiver_phone_unavailable");
  }
});

test("check-out callback_needed schedules the agreed caregiver callback", () => {
  const callbackAt = "2026-12-04T10:15:00.000Z";
  const decision = chooseAttendanceAction("check_out", {
    employeeIntent: "still_on_duty",
    exceptionCode: "callback_needed",
    requestedCallbackAt: callbackAt,
  });
  assert.deepEqual(decision, { action: "follow_up", runAt: callbackAt });
});

test("unrelated checkout exceptions still require review", () => {
  const decision = chooseAttendanceAction("check_out", {
    employeeIntent: "still_on_duty",
    exceptionCode: "identity_mismatch",
    requestedCallbackAt: "2026-12-04T10:15:00.000Z",
  });
  assert.deepEqual(decision, { action: "review", reason: "identity_mismatch" });
});

test("Dev mock-call allowlist permits only the configured Mock Caregiver and manager", (t) => {
  const previous = { environment: process.env.ENVIRONMENT, allowed: process.env.DEV_CALL_ALLOWED_PHONES, mode: process.env.DEV_CALL_RECIPIENT_MODE };
  t.after(() => {
    if (previous.mode === undefined) delete process.env.DEV_CALL_RECIPIENT_MODE;
    else process.env.DEV_CALL_RECIPIENT_MODE = previous.mode;
    if (previous.environment === undefined) delete process.env.ENVIRONMENT;
    else process.env.ENVIRONMENT = previous.environment;
    if (previous.allowed === undefined) delete process.env.DEV_CALL_ALLOWED_PHONES;
    else process.env.DEV_CALL_ALLOWED_PHONES = previous.allowed;
  });
  process.env.ENVIRONMENT = "dev";
  process.env.DEV_CALL_RECIPIENT_MODE = "allowlist";
  process.env.DEV_CALL_ALLOWED_PHONES = "+916384670687, +919999900001";
  assert.equal(isAllowedDevCallRecipient("+916384670687"), true);
  assert.equal(isAllowedDevCallRecipient("+919999900001"), true);
  assert.equal(isAllowedDevCallRecipient("+919876543210"), false);
  assert.equal(isAllowedDevCallRecipient("+919876543210", { ENVIRONMENT: "prod" }), true);
  assert.equal(isAllowedDevCallRecipient("+916384670687", { ENVIRONMENT: "dev" }), false);
});

test("Dev placement suppresses an unapproved caregiver before requesting a provider call", async (t) => {
  const previous = { environment: process.env.ENVIRONMENT, allowed: process.env.DEV_CALL_ALLOWED_PHONES, mode: process.env.DEV_CALL_RECIPIENT_MODE, provider: process.env.CALL_PROVIDER };
  t.after(() => {
    for (const [name, value] of [["ENVIRONMENT", previous.environment], ["DEV_CALL_ALLOWED_PHONES", previous.allowed], ["CALL_PROVIDER", previous.provider], ["DEV_CALL_RECIPIENT_MODE", previous.mode]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.ENVIRONMENT = "dev";
  process.env.DEV_CALL_RECIPIENT_MODE = "allowlist";
  process.env.DEV_CALL_ALLOWED_PHONES = "+916384670687,+919999900001";
  process.env.CALL_PROVIDER = "sarvam";
  const statusChanges = [];
  let providerRequests = 0;
  let placementFailure = false;
  const session = {
    id: "session-non-mock", organizationId: "athulya", sessionStatus: "active",
    checkInStatus: "scheduled", checkInTask: { id: "task-non-mock" },
    employee: { name: "Other Caregiver", phoneNumber: "+919876543210" },
    patient: { name: "Mock Patient", address: "Chennai" }, activeContext: { checkIn: {} },
  };
  const repository = {
    getAttendanceSession: async () => session,
    getOrganizationCallSettings: async () => ({}),
    createCallAttempt: async () => ({ id: "attempt-non-mock", shouldPlace: true, status: "scheduled" }),
    reserveOutboundCallSlot: async () => ({ reserved: true }),
    markCallPlacing: async () => true,
    markCallPlacementFailed: async () => { placementFailure = true; },
    releaseOutboundCallSlot: async () => {},
    setStageStatus: async (_id, _stage, status, patch) => statusChanges.push({ status, patch }),
  };
  const handlers = createAttendanceHandlers({
    repository,
    queue: { enqueue: async () => {} },
    chiefvoice: { createOutboundCall: async () => { providerRequests += 1; return { attempt_id: "unexpected" }; } },
    backend: {},
  });

  await handlers.place_call({ sessionId: session.id, taskId: "task-non-mock", stage: "check_in", attemptNumber: 1 });

  assert.equal(providerRequests, 0);
  assert.equal(placementFailure, true);
  assert.equal(statusChanges.at(-1).status, "review");
  assert.equal(statusChanges.at(-1).patch.reason, "dev_recipient_not_allowlisted");
});

test("Dev live recipient mode accepts valid Indian mobiles outside the test allowlist", () => {
  const env = { ENVIRONMENT: "dev", DEV_CALL_RECIPIENT_MODE: "live" };
  assert.equal(isAllowedDevCallRecipient("+919876543210", env), true);
  assert.equal(isAllowedDevCallRecipient("+916000000002", env), true);
  assert.equal(isAllowedDevCallRecipient("invalid", env), false);
  assert.equal(isAllowedDevCallRecipient("+15551234567", env), false);
  assert.equal(isAllowedDevCallRecipient("+919876543210", { ...env, DEV_CALL_RECIPIENT_MODE: "typo" }), false);
  assert.equal(isAllowedDevCallRecipient("+919876543210", { ENVIRONMENT: "dev" }), false);
});

test("check-out callback_needed schedules the agreed caregiver callback", () => {
  const callbackAt = "2026-12-04T10:15:00.000Z";
  const decision = chooseAttendanceAction("check_out", {
    employeeIntent: "still_on_duty",
    exceptionCode: "callback_needed",
    requestedCallbackAt: callbackAt,
  });
  assert.deepEqual(decision, { action: "follow_up", runAt: callbackAt });
});

test("unrelated checkout exceptions still require review", () => {
  const decision = chooseAttendanceAction("check_out", {
    employeeIntent: "still_on_duty",
    exceptionCode: "identity_mismatch",
    requestedCallbackAt: "2026-12-04T10:15:00.000Z",
  });
  assert.deepEqual(decision, { action: "review", reason: "identity_mismatch" });
});

test("manual closed-duty check-in dials only the authorized stage with current timing",async()=>{
  const previousProvider=process.env.CALL_PROVIDER;
  process.env.CALL_PROVIDER="sarvam";
  try{
    const currentStart="2026-12-07T14:30:00.000Z",currentEnd="2026-12-08T02:30:00.000Z";
    const manualVerification={taskId:"task",scheduledStartAt:currentStart,scheduledEndAt:currentEnd};
    const attempt={id:"attempt",sessionId:"session",stage:"check_in",attemptNumber:2,status:"scheduled",manualVerification};
    const writes=[], calls=[];
    const repository={
      getAttendanceSession:async()=>({id:"session",organizationId:"org",sessionStatus:"cancelled",checkInStatus:"review",
        checkInTask:{id:"task"},employee:{name:"Synthetic caregiver",phoneNumber:"+916000000001"},patient:{name:"Synthetic patient"},
        language:"ta",scheduledStartAt:"2026-12-07T02:30:00.000Z",scheduledEndAt:currentStart,activeContext:{}}),
      getCallAttempt:async()=>attempt,createCallAttempt:async()=>{throw new Error("must reuse authorized attempt");},
      reserveOutboundCallSlot:async()=>true,
      markClosedDutyVerificationPlacing:async id=>{assert.equal(id,"attempt");return true;},
      setStageStatus:async()=>{throw new Error("must not modify historical stage");},
      setSarvamAttemptTargetPhone:async()=>true,
      setSarvamWebhookTokenHash:async()=>{},
      setSarvamAgentVariables:async(id,vars)=>writes.push(vars),
      attachProviderCallId:async()=>{},
    };
    const queue={enqueue:async()=>{throw new Error("unexpected follow-up");}};
    const chiefvoice={createOutboundCall:async payload=>{calls.push(payload);return {id:"provider-id"};}};
    const handlers=createAttendanceHandlers({repository,queue,chiefvoice,backend:{}});
    // Respect an externally configured Dev allowlist, if one is present.
    if(!isAllowedDevCallRecipient("+916000000001")) return;
    await handlers.place_call({sessionId:"session",taskId:"task",stage:"check_in",attemptNumber:2,manualVerificationAttemptId:"attempt"},{cloudTask:true});
    assert.equal(calls.length,1);
    assert.equal(writes[0].attendance_stage,"check_in");
    assert.equal(writes[0].scheduled_check_in_at,currentStart);
    assert.equal(writes[0].scheduled_check_out_at,currentEnd);
    assert.equal(calls[0].stage,"check_in");
    await handlers.process_call_result({callAttemptId:"attempt"});
    await handlers.extract_intent({callAttemptId:"attempt"});
  }finally{if(previousProvider===undefined)delete process.env.CALL_PROVIDER;else process.env.CALL_PROVIDER=previousProvider;}
});
