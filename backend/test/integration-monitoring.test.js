"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {parseIntegrationQuery,getIntegrationDelivery,listIntegrationDelivery,getIntegrationActivity,providerConfigured}=require("../src/infrastructure/database/integration-monitoring");
test("rejects invalid dates, statuses and pagination",()=>{
 assert.deepEqual(parseIntegrationQuery({date:"2026-12-05",status:"failed",page:"1",limit:"10"}),{date:"2026-12-05",status:"failed",page:1,limit:10});
 for(const query of [{date:"2026-02-30"},{status:"bad"},{page:-1},{limit:101}])assert.equal(parseIntegrationQuery({date:"2026-12-05",...query}),null);
});
test("provider configuration needs all required fields, not just key",()=>{
 const sarvam={orgId:"o",workspaceId:"w",appId:"a",connectionId:"c",agentPhoneNumber:"+910000000000",appVersion:"1"};
 assert.equal(providerConfigured({sarvamApiKeyConfigured:true,sarvam}),true);
 assert.equal(providerConfigured({sarvamApiKeyConfigured:true,sarvam:{...sarvam,connectionId:""}}),false);
 assert.equal(providerConfigured({sarvamApiKeyConfigured:false,sarvam}),false);
 assert.equal(providerConfigured({sarvamApiKeyConfigured:true,sarvam:{...sarvam,appVersion:"0"}}),false);
});
test("delivery summary counts event date and all statuses without a row cap",async()=>{
 const pool={query:async(sql,args)=>{assert.deepEqual(args,["org","2026-12-05","Asia/Kolkata"]);assert.match(sql,/e\.event_at</);assert.match(sql,/awaiting_api_specification/);return {rows:[{total:501,synced:500,failed:1}]};}};
 assert.equal((await getIntegrationDelivery(pool,"org",{date:"2026-12-05",timeZone:"Asia/Kolkata"})).total,501);
});
test("delivery drilldown is scoped and paginated",async()=>{
 const calls=[],pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:sql.startsWith("SELECT COUNT")?[{total:11}]:[]};}};
 const result=await listIntegrationDelivery(pool,"org",{date:"2026-12-05",timeZone:"Asia/Kolkata",status:"failed",page:1,limit:10});
 assert.equal(result.total,11);assert.deepEqual(calls[0].args,["org","2026-12-05","Asia/Kolkata","failed",10,10]);assert.match(calls[0].sql,/s\.organization_id=e\.organization_id/);
});
test("live activity queries use only organization and no historical date",async()=>{
 const calls=[],pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{}]};}};
 await getIntegrationActivity(pool,"org");assert.equal(calls.length,3);
 for(const call of calls)assert.deepEqual(call.args,["org"]);
 assert.match(calls[1].sql,/call_provider.status/);assert.match(calls[2].sql,/failedBacklog/);
});
