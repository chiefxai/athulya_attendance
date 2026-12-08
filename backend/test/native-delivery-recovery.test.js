"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createNativeDeliveryRecovery,MAX_RECOVERIES}=require("../src/infrastructure/queue/native-delivery-recovery");
const env={ENVIRONMENT:"dev",DEV_OUTBOX_LISTENER_ENABLED:"true",NATIVE_TASKS_ENABLED:"true",
  GOOGLE_CLOUD_PROJECT:"chief-voice-515315",CALL_TASK_LOCATION:"asia-south1",
  NATIVE_TASK_CALL_QUEUE:"calls",NATIVE_TASK_JOB_QUEUE:"jobs",NATIVE_TASK_VERIFY_QUEUE:"verify"};
const row={job_id:"id",generation:"gen",job_type:"place_call"};
function fixture(error,updated={state:"published"}) {
  const queries=[],lookups=[],warnings=[];
  const pool={query:async(sql,args)=>{
    queries.push({sql,args});
    return {rows:sql.includes("WITH candidate")?[updated]:[row]};
  }};
  const client={taskPath:(...p)=>p.join("/"),getTask:async(req)=>{lookups.push(req);if(error)throw error;}};
  const recovery=createNativeDeliveryRecovery({pool,client,env,logger:{warn:(...x)=>warnings.push(x),error:(...x)=>warnings.push(x)}});
  return {recovery,queries,lookups,warnings};
}
test("only explicit Dev listener can run delivery recovery",()=>{
  assert.throws(()=>createNativeDeliveryRecovery({env:{...env,ENVIRONMENT:"qa"}}),/not enabled/);
  assert.throws(()=>createNativeDeliveryRecovery({env:{...env,GOOGLE_CLOUD_PROJECT:"other"}}),/Invalid Dev/);
});
test("existing task is retained and lookup uses BASIC metadata",async()=>{
  const f=fixture();
  assert.equal(await f.recovery.recover(),0);
  assert.equal(f.lookups[0].responseView,"BASIC");
  assert.match(f.lookups[0].name,/calls\/job-[a-f0-9]{64}$/);
  assert.equal(f.queries[1].args[2],false);
});
test("confirmed missing task may be republished with a new fenced generation",async()=>{
  const f=fixture({code:5},{state:"pending"});
  assert.equal(await f.recovery.recover(),1);
  assert.deepEqual(f.queries[1].args.slice(0,4),["id","gen",true,MAX_RECOVERIES]);
  assert.match(f.queries[1].sql,/FOR UPDATE OF j SKIP LOCKED/);
  assert.match(f.queries[1].sql,/j.status='queued'/);
  assert.match(f.queries[1].sql,/j.dispatch_owner IS NULL/);
  assert.match(f.queries[1].sql,/o.generation=\$2/);
});
test("permission and network failures do not authorize replacement",async()=>{
  for(const code of [7,14,4]){
    const f=fixture({code});
    assert.equal(await f.recovery.recover(),0);
    assert.equal(f.queries[1].args[2],false);
    assert.equal(f.warnings.length,1);
  }
});
test("exhaustion is surfaced for manual review, not silently reissued",async()=>{
  const f=fixture({code:5},{state:"published",last_error:"delivery_recovery_exhausted"});
  assert.equal(await f.recovery.recover(),0);
  assert.equal(f.warnings.length,1);
  assert.match(f.queries[1].sql,/delivery_recoveries>=\$4/);
});
test("no eligible outstanding task means no recovery timer",async()=>{
  const recovery=createNativeDeliveryRecovery({env,client:{},pool:{query:async()=>({rows:[{delay_ms:null}]})}});
  assert.equal(await recovery.nextDelay(),null);
});
