"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {repairMissingNativeVerification}=require("../src/infrastructure/queue/native-verification-repair");

function fixture(fail=false){
 const queries=[];
 let released=false;
 const client={query:async(sql,args)=>{
   queries.push({sql,args});
   if(sql.includes("INSERT INTO attendance_jobs")){
     if(fail)throw new Error("write failed");
     return {rowCount:2};
   }
   return {};
 },release:()=>{released=true;}};
 return {pool:{connect:async()=>client},queries,released:()=>released};
}
test("verification repair commits a durable native job only for unresolved calls with slots",async()=>{
 const f=fixture();
 assert.equal(await repairMissingNativeVerification(f.pool,12),2);
 assert.equal(f.queries[0].sql,"BEGIN");
 assert.equal(f.queries[1].sql,"SET LOCAL attendance.native_tasks = 'on'");
 const sql=f.queries[2].sql;
 assert.match(sql,/JOIN outbound_call_slots/);
 assert.match(sql,/a\.provider='sarvam' AND a\.ended_at IS NULL/);
 assert.match(sql,/NOT EXISTS/);
 assert.match(sql,/ON CONFLICT \(idempotency_key\) DO NOTHING/);
 assert.match(sql,/'verify_call'/);
 assert.doesNotMatch(sql,/place_call|DELETE FROM outbound_call_slots/);
 assert.deepEqual(f.queries[2].args,[12]);
 assert.equal(f.queries[3].sql,"COMMIT");
 assert.ok(f.released());
});
test("failed verification repair rolls back and releases connection",async()=>{
 const f=fixture(true);
 await assert.rejects(repairMissingNativeVerification(f.pool),/write failed/);
 assert.equal(f.queries.at(-1).sql,"ROLLBACK");
 assert.ok(f.released());
});
