"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { executeCloudCallTask, createCloudCallTaskHttpHandler } = require("../src/domain/attendance/cloud-call-task");
const { retryCountForStage } = require("../src/domain/attendance/retry-policy");
const { createScheduledMaintenanceHandler } = require("../src/workers/scheduled-maintenance");
const { createAttendanceHandlers } = require("../src/domain/attendance/workflow");
const { processDueJobs } = require("../src/workers/worker-runner");
const jobId = "123e4567-e89b-42d3-a456-426614174000";

test("legacy delivery cannot call the provider", async () => {
  assert.equal(await executeCloudCallTask({ queue: {}, placeCallHandler: () => assert.fail("legacy call") }), 503);
});
test("execution trusts persisted payload and acknowledges duplicate deliveries without redial", async () => {
  const payload = { sessionId: "stored", stage: "check_out", attemptNumber: 3 };
  let consumed = false, calls = 0, owner;
  const queue = {
    claimCallDispatch: async (id, token) => {
      assert.equal(id, jobId); owner = token;
      return consumed ? { state: "consumed" } : { state: "claimed", payload };
    },
    finishCallDispatch: async (id, token, success) => { assert.equal(id,jobId); assert.equal(token,owner); consumed=success; },
  };
  const placeCallHandler = async (p, options) => { calls++; assert.deepEqual(p,payload); assert.equal(options.cloudTask,true); };
  assert.equal(await executeCloudCallTask({jobId,queue,placeCallHandler}),204);
  assert.equal(await executeCloudCallTask({jobId,queue,placeCallHandler}),204);
  assert.equal(calls,1);
});
test("busy execution lease returns 503 without placement", async () => {
  assert.equal(await executeCloudCallTask({jobId,queue:{claimCallDispatch:async()=>({state:"unavailable"})},placeCallHandler:()=>assert.fail("busy lease")}),503);
});
for (const [error, status, consumed] of [
  [Object.assign(new Error("capacity"),{status:429,safeToRetry:true}),429,false],
  [new Error("database"),500,false],
  [Object.assign(new Error("unknown provider result"),{safeToRetry:false}),204,true],
]) {
  test("dispatch execution releases or consumes its lease safely: "+status,async()=>{
    const queue={
      claimCallDispatch:async()=>({state:"claimed",payload:{}}),
      finishCallDispatch:async(_id,_owner,value)=>assert.equal(value,consumed),
    };
    assert.equal(await executeCloudCallTask({jobId,queue,placeCallHandler:async()=>{throw error}}),status);
  });
}
test("pending Cloud Tasks and legacy backlog block maintenance recovery",async()=>{
  const due={sessionId:"s",stage:"check_out",callTargetRole:"employee",maxCallAttempt:2,maxJobAttempt:112,lastAttemptStatus:"noanswer",lastNoAnswerBefore:1,reason:"not_answered"};
  for(const state of [{hasPendingDispatch:true},{hasRunningJob:true}]){
    const repository={listDueFollowUpCalls:async()=>[{...due,...state}],listPendingCareManagerEscalations:async()=>[]};
    const queue={enqueue:()=>assert.fail("duplicate recovery"),reschedule:()=>assert.fail("duplicate reschedule")};
    await createScheduledMaintenanceHandler({repository,queue,callRetry:{maxConsecutiveNoAnswer:3}})();
  }
});
test("recovery uses the actual call attempt sequence and counts busy",async()=>{
  const calls=[];
  const repository={listDueFollowUpCalls:async()=>[{sessionId:"s",stage:"check_out",callTargetRole:"employee",maxCallAttempt:2,maxJobAttempt:112,lastAttemptStatus:"busy",lastNoAnswerBefore:1,reason:"not_answered"}],listPendingCareManagerEscalations:async()=>[]};
  await createScheduledMaintenanceHandler({repository,queue:{enqueue:async(...args)=>calls.push(args)},callRetry:{maxConsecutiveNoAnswer:3}})();
  assert.equal(calls.length,1); assert.equal(calls[0][1].attemptNumber,3); assert.equal(calls[0][1].consecutiveNoAnswer,2);
  assert.equal(calls[0][2].idempotencyKey,"call:s:check_out:employee:3");
});
test("callback resets and technical failures preserve the appropriate retry budget",()=>{
  assert.equal(retryCountForStage({reason:"employee_requested_callback",lastNoAnswerBefore:2,lastAttemptStatus:"completed"}),0);
  assert.equal(retryCountForStage({reason:"care_manager_requested_callback",lastNoAnswerBefore:2}),0);
  assert.equal(retryCountForStage({reason:"chiefvoice_call_failed_retry",lastNoAnswerBefore:1,lastAttemptStatus:"failed"}),1);
  assert.equal(retryCountForStage({reason:"automated_answer_no_human_retry",lastNoAnswerBefore:1,lastAttemptStatus:"completed"}),2);
});
test("Cloud Tasks capacity deferral retries the existing delivery instead of creating another job",async()=>{
  const repository={
    getAttendanceSession:async()=>({id:"s",organizationId:"o",sessionStatus:"active",checkInStatus:"scheduled",checkInTask:{id:"t"}}),
    createCallAttempt:async()=>({id:"a",status:"scheduled",shouldPlace:true,consecutiveNoAnswerBefore:0}),
    reserveOutboundCallSlot:async()=>({reserved:false,reason:"dispatch_capacity"}),
    markCallPlacing:()=>assert.fail("must not place"),
  };
  const handlers=createAttendanceHandlers({repository,queue:{enqueue:()=>assert.fail("must not enqueue")},chiefvoice:{},backend:{}});
  await assert.rejects(handlers.place_call({sessionId:"s",taskId:"t",stage:"check_in",attemptNumber:1},{cloudTask:true}),{status:429});
});
test("worker persists dispatch intent before external task creation and does not complete a deferred job",async()=>{
  for(const action of ["dispatch","deferred","skip"]){
    const calls=[];let job={id:jobId,job_type:"place_call",payload:{}};
    const queue={claim:async()=>{const next=job;job=null;return next;},beginCallDispatch:async()=>{calls.push("intent");return action;},complete:async()=>calls.push("complete"),heartbeat:async()=>{}};
    await processDueJobs({queue,handlers:{},dispatchCall:async()=>calls.push("external"),maxJobs:1});
    assert.deepEqual(calls,action==="dispatch"?["intent","external","complete"]:action==="deferred"?["intent"]:["intent","complete"]);
  }
});
test("Sarvam timeout reconciliation never enqueues a synthetic no-answer result",async()=>{
  const tx={};
  const repository={expireStaleSarvamCalls:async({client})=>{assert.equal(client,tx);return [{id:"unknown"}]},listDueFollowUpCalls:async()=>[],listPendingCareManagerEscalations:async()=>[]};
  await createScheduledMaintenanceHandler({repository,queue:{transaction:fn=>fn(tx),enqueue:()=>assert.fail("must not retry unknown")},callRetry:{maxConsecutiveNoAnswer:3}})();
});

test("worker HTTP adapter rejects invalid credentials and disabled legacy execution before claiming a job", async () => {
  const secret = "x".repeat(32);
  const queue = { claimCallDispatch: async () => assert.fail("must not claim") };
  const res = { code: 0, status(code) { this.code = code; return this; }, json() { return this; }, send() { return this; } };
  for (const [token, enabled, status] of [["wrong", true, 401], [secret, false, 503]]) {
    const handler = createCloudCallTaskHttpHandler({ queue, placeCallHandler: async () => assert.fail("must not dial"), enabled, env: { CALL_TASK_SHARED_SECRET: secret } });
    await handler({ get: () => token, body: { jobId } }, res);
    assert.equal(res.code, status);
  }
});
test("worker HTTP adapter passes only the persisted job payload to the call handler", async () => {
  const secret = "x".repeat(32);
  let consumed = false;
  const queue = { claimCallDispatch: async () => consumed ? { state: "consumed" } : { state: "claimed", payload: { sessionId: "stored" } }, finishCallDispatch: async (_id, _owner, ok) => { consumed = ok; } };
  let calls = 0;
  const handler = createCloudCallTaskHttpHandler({ queue, placeCallHandler: async p => { calls++; assert.deepEqual(p, { sessionId: "stored" }); }, env: { CALL_TASK_SHARED_SECRET: secret } });
  const res = { code: 0, status(code) { this.code = code; return this; }, json() { return this; }, send() { return this; } };
  const req = { get: () => secret, body: { jobId, payload: { sessionId: "untrusted" } } };
  await handler(req, res); assert.equal(res.code, 204);
  await handler(req, res); assert.equal(res.code, 204); assert.equal(calls, 1);
});
