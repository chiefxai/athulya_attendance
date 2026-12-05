"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {getPerformanceAnalytics}=require("../src/infrastructure/database/call-analytics");
test("performance analytics reuse scoped attempt cohort and date",async()=>{
 const calls=[],pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}};
 assert.deepEqual(await getPerformanceAnalytics(pool,"org",{date:"2026-12-05",timeZone:"Asia/Kolkata"}),{languages:[],retries:[]});
 for(const call of calls){assert.deepEqual(call.args,["org","2026-12-05","Asia/Kolkata"]);assert.match(call.sql,/a\.organization_id=\$1/);assert.match(call.sql,/normalized\.status <> 'scheduled'/);}
 assert.match(calls[0].sql,/GROUP BY language/);
 assert.match(calls[1].sql,/previous\.attempt_number<a\.attempt_number/);
 assert.match(calls[1].sql,/previous\.organization_id=\$1/);
 assert.match(calls[1].sql,/COUNT\(DISTINCT \(session_id,stage\)\)/);
});
