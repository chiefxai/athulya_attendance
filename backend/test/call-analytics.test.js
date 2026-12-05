"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {parseCallAnalyticsQuery,getCallAnalytics,listCallAnalytics,getLiveCallQueue}=require("../src/infrastructure/database/call-analytics");
test("validates calendar day, filter, hour and pagination",()=>{
 assert.deepEqual(parseCallAnalyticsQuery({date:"2026-12-05",hour:"0",outcome:"answered",page:"2",limit:"10"}),{date:"2026-12-05",hour:0,outcome:"answered",page:2,limit:10});
 for(const invalid of [{date:"2026-02-30"},{hour:"24"},{outcome:"bad"},{page:"-1"},{limit:"101"}]) assert.equal(parseCallAnalyticsQuery({date:"2026-12-05",...invalid}),null);
});
test("aggregate queries use organization and IST date parameters",async()=>{
 const calls=[];const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{}]};}};
 await getCallAnalytics(pool,"org1",{date:"2026-12-05",timeZone:"Asia/Kolkata"});
 assert.equal(calls.length,3);for(const call of calls)assert.deepEqual(call.args,["org1","2026-12-05","Asia/Kolkata"]);
 assert.match(calls[0].sql,/normalized.status <> 'scheduled'/);
 assert.match(calls[2].sql,/dispatch_started_at IS NOT NULL/);
});
test("attempt drilldown uses parameterized filters and stable pagination",async()=>{
 const calls=[];const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:sql.includes("COUNT(*)::int AS total FROM")?[{total:41}]:[]};}};
 const result=await listCallAnalytics(pool,"org1",{date:"2026-12-05",timeZone:"Asia/Kolkata",outcome:"failed",hour:8,page:1,limit:25});
 assert.equal(result.total,41);assert.deepEqual(calls[0].args,["org1","2026-12-05","Asia/Kolkata","failed",8,25,25]);assert.match(calls[0].sql,/ORDER BY created_at DESC,id LIMIT/);
});
test("queue reads are scoped and do not count legacy unverified as queued future jobs",async()=>{
 const calls=[];const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{}]};}};
 await getLiveCallQueue(pool,"org1");assert.equal(calls.length,2);
 assert.match(calls[0].sql,/legacy_unverified/);assert.match(calls[0].sql,/s.organization_id=\$1/);assert.match(calls[1].sql,/organization_id=\$1/);
});
