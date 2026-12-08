"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createNativeFollowupHandler}=require("../src/workers/native-followup-handler");
const {createNativeFollowupRecovery}=require("../src/infrastructure/queue/native-followup-recovery");
const env={ENVIRONMENT:"dev",NATIVE_TASKS_ENABLED:"true",GOOGLE_CLOUD_PROJECT:"chief-voice-515315",DEV_OUTBOX_LISTENER_ENABLED:"true"};
const payload={taskId:"t",recoveryKey:"native-followup:t:1:key"};
const base={task_id:"t",session_id:"s",organization_id:"org",stage:"check_in",role:"employee",
 status:"follow_up",context:{reason:"employee_requested_callback"},last_status:"busy",last_no_answer_before:4,
 next_number:2,dispatch_generation:1,due_at:"2026-12-08T12:00:00Z",evaluation_key:"evaluate:s:not-answered:check_in"};
function fixture(due,settings={}){
 const calls=[],changes=[];
 const tx={query:async()=>({rows:[{settings}]})};
 const queue={nativePublisher:{},transaction:fn=>fn(tx),enqueue:async(type,payload,options)=>calls.push({type,payload,options})};
 const repository={setStageStatus:async(...args)=>changes.push(args)};
 const handler=createNativeFollowupHandler({repository,queue,env,readCurrent:async()=>due});
 return {calls,changes,handler,tx};
}
test("stale snapshots do not create a call",async()=>{
 const f=fixture(null);await f.handler(payload);assert.equal(f.calls.length,0);
});
test("employee callback preserves requested time and resets no-answer count",async()=>{
 const f=fixture(base);await f.handler(payload);
 assert.equal(f.calls[0].options.idempotencyKey,"call:s:check_in:employee:2");
 assert.equal(f.calls[0].payload.consecutiveNoAnswer,0);
 assert.equal(f.calls[0].options.runAt.toISOString(),base.due_at.replace("Z",".000Z"));
 assert.equal(f.calls[0].options.client,f.tx);
});
test("manager callback uses the existing callback-specific key",async()=>{
 const f=fixture({...base,role:"care_manager",context:{reason:"care_manager_requested_callback"}});
 await f.handler(payload);assert.equal(f.calls[0].options.idempotencyKey,"call:s:check_in:care_manager:callback:2");
});
test("retry exhaustion escalates rather than dialing",async()=>{
 const f=fixture({...base,status:"retry",context:{reason:"not_answered"},last_no_answer_before:2},{callRetry:{maxConsecutiveNoAnswer:3}});
 await f.handler(payload);assert.equal(f.changes[0][2],"not_answered");
 assert.equal(f.calls[0].type,"evaluate_session");assert.equal(f.changes[0].at(-1),f.tx);
});
test("not answered stage restores evaluation with original idempotency key",async()=>{
 const f=fixture({...base,status:"not_answered"});await f.handler(payload);
 assert.equal(f.calls[0].type,"evaluate_session");assert.equal(f.calls[0].options.idempotencyKey,base.evaluation_key);
});
test("listener idle with no candidates has no deadline",async()=>{
 const recovery=createNativeFollowupRecovery({env,pool:{query:async()=>({rows:[{delay_ms:null}]})}});
 assert.equal(await recovery.nextDelay(),null);
});
