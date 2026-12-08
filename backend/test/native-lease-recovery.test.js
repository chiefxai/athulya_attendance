"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createNativeLeaseRecovery}=require("../src/infrastructure/queue/native-lease-recovery");
const env={ENVIRONMENT:"dev",NATIVE_TASKS_ENABLED:"true",DEV_OUTBOX_LISTENER_ENABLED:"true",
  GOOGLE_CLOUD_PROJECT:"chief-voice-515315",MAX_CONCURRENT_CALLS:"4"};
function fixture(fail=false){
 const queries=[],warnings=[];
 const client={query:async(sql,args)=>{
   queries.push({sql,args});
   if(sql.includes("WITH candidates")){
     if(fail)throw Error("failed");
     return {rowCount:2,rows:[{id:"a",status:"queued"},{id:"b",status:"dead",dispatch_state:"legacy_unverified"}]};
   }
   return {rowCount:1,rows:[]};
 },release:()=>queries.push({sql:"RELEASE"})};
 const pool={connect:async()=>client,query:async()=>({rows:[{delay_ms:null}]})};
 return {queries,warnings,recovery:createNativeLeaseRecovery({env,pool,logger:{error:(...x)=>warnings.push(x)}})};
}
test("requires explicit Dev activation and configured capacity",()=>{
 assert.throws(()=>createNativeLeaseRecovery({env:{...env,ENVIRONMENT:"qa"}}),/not enabled/);
 assert.throws(()=>createNativeLeaseRecovery({env:{...env,MAX_CONCURRENT_CALLS:""}}),/capacity/);
});
test("no expired execution candidates means no timer",async()=>{
 assert.equal(await fixture().recovery.nextDelay(),null);
});
test("expired jobs are fenced and ambiguous dispatch is quarantined",async()=>{
 const f=fixture();
 assert.deepEqual(await f.recovery.recover(),{recovered:2,missing:1,woken:1});
 const sql=f.queries[3].sql;
 assert.match(sql,/j\.lease_until IS NOT NULL/);
 assert.match(sql,/j\.dispatch_lease_until/);
 assert.match(sql,/FOR UPDATE OF j SKIP LOCKED/);
 assert.match(sql,/j\.attempts>=j\.max_attempts/);
 assert.match(sql,/THEN 'legacy_unverified'/);
 assert.match(sql,/lease_owner=NULL/);
 assert.equal(f.warnings.length,1);
 assert.equal(f.queries[1].sql,"SET LOCAL attendance.native_tasks = 'on'");
 assert.deepEqual(f.queries[2].args,["attendance-native-capacity:sarvam"]);
 assert.match(f.queries[4].sql,/NOT EXISTS/);
 assert.match(f.queries[4].sql,/ON CONFLICT DO NOTHING/);
 assert.deepEqual(f.queries[5].args,[4]);
 assert.match(f.queries[5].sql,/COUNT\(\*\)::int FROM outbound_call_slots/);
 assert.doesNotMatch(f.queries.map(q=>q.sql).join("\n"),/DELETE FROM outbound_call_slots/);
 assert.equal(f.queries.at(-2).sql,"COMMIT");
});
test("failed recovery rolls back",async()=>{
 const f=fixture(true);
 await assert.rejects(f.recovery.recover(),/failed/);
 assert.equal(f.queries.at(-2).sql,"ROLLBACK");
 assert.equal(f.queries.at(-1).sql,"RELEASE");
});
