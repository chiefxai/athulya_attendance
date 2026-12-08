"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { encryptSecret, decryptSecret, validateBaseUrl, caregiverRows, sourceRecords, resolveCaregiverTiming, fetchAthulyaSchedules, resolveAttendanceCallerId } = require("../src/infrastructure/integrations/athulya-platform");

process.env.ATHULYA_CREDENTIALS_ENCRYPTION_KEY = "a".repeat(64);

test("Athulya API credentials encrypt and decrypt with authenticated ciphertext", () => {
  const encrypted = encryptSecret("a-secret-api-key");
  assert.notEqual(encrypted, "a-secret-api-key");
  assert.equal(decryptSecret(encrypted), "a-secret-api-key");
  assert.throws(() => decryptSecret(encrypted.replace(/.$/, encrypted.endsWith("0") ? "1" : "0")));
});

test("Athulya base URLs are restricted to HTTPS Athulya hosts", () => {
  assert.equal(validateBaseUrl("https://homecare.athulyaliving.net/api/"), "https://homecare.athulyaliving.net/api");
  assert.throws(() => validateBaseUrl("http://homecare.athulyaliving.net/api"));
  assert.throws(() => validateBaseUrl("https://athulyaliving.net.attacker.example/api"));
});

test("schedule mapping keeps date-only values and aligns caregiver identifiers", () => {
  const rows = sourceRecords({ data: [{
    schedule_id: 12, schedule_pk: 99, schedule_date: "2026-11-12T00:00:00Z", current_date: "2026-11-11",
    caregiver_ids: "[\"c1\",\"c2\"]", caregiver_names: "Asha, Bala", caregiver_phones: ["+911111111111", "+912222222222"],
  }] });
  assert.equal(rows[0].scheduleDate, "2026-11-12");
  assert.deepEqual(rows[0].caregivers.map(({ id, name }) => ({ id, name })), [{ id: "c1", name: "Asha" }, { id: "c2", name: "Bala" }]);
});

test("schedule fetch uses x-api-key and combines documented filters in query parameters", async () => {
  let requestedUrl;
  let requestedHeaders;
  const records = await fetchAthulyaSchedules({
    apiBaseUrl: "https://homecare.athulyaliving.net/api", apiKey: "secret",
    filters: { from_date: "2026-11-01", to_date: "2026-11-30", branch_id: "b1", client_id: "p1" },
    fetchImpl: async (url, options) => {
      requestedUrl = new URL(url);
      requestedHeaders = options.headers;
      return { ok: true, text: async () => JSON.stringify({ clients: [{ schedule_id: "s1", schedule_date: "2026-11-15" }] }) };
    },
  });
  assert.equal(requestedUrl.searchParams.get("from_date"), "2026-11-01");
  assert.equal(requestedUrl.searchParams.get("to_date"), "2026-11-30");
  assert.equal(requestedUrl.searchParams.get("branch_id"), "b1");
  assert.equal(requestedUrl.searchParams.get("client_id"), "p1");
  assert.equal(requestedUrl.searchParams.has("x-api-key"), false);
  assert.equal(requestedHeaders["x-api-key"], "secret");
  assert.equal(records.length, 1);
});

test("schedule fetch rejects invalid date ranges and unsupported response envelopes", async () => {
  await assert.rejects(() => fetchAthulyaSchedules({ apiBaseUrl: "https://homecare.athulyaliving.net/api", apiKey: "x", filters: { from_date: "2026-12-01", to_date: "2026-11-30" } }));
  await assert.rejects(() => fetchAthulyaSchedules({
    apiBaseUrl: "https://homecare.athulyaliving.net/api", apiKey: "x",
    fetchImpl: async () => ({ ok: true, text: async () => "{}" }),
  }), /schedule array/);
});

test("caregiver fields accept arrays and common delimited source strings", () => {
  assert.deepEqual(caregiverRows({ caregiver_ids: "c1|c2", caregiver_names: ["Asha", "Bala"], caregiver_phones: "111;222" }), [
    { id: "c1", name: "Asha", phone: "111", status: null },
    { id: "c2", name: "Bala", phone: "222", status: null },
  ]);
});

test("attendance sync uses the configured Sarvam agent number when no default caller ID is saved", () => {
  const previousSarvam = process.env.SARVAM_AGENT_PHONE_NUMBER;
  const previousChiefVoice = process.env.CHIEFVOICE_CALLER_ID;
  delete process.env.SARVAM_AGENT_PHONE_NUMBER;
  delete process.env.CHIEFVOICE_CALLER_ID;
  try {
    assert.equal(resolveAttendanceCallerId({ sarvam: { agentPhoneNumber: "+919876543210" } }), "+919876543210");
    assert.equal(resolveAttendanceCallerId({ defaultFromNumber: "+911111111111", sarvam: { agentPhoneNumber: "+919876543210" } }), "+911111111111");
  } finally {
    if (previousSarvam === undefined) delete process.env.SARVAM_AGENT_PHONE_NUMBER;
    else process.env.SARVAM_AGENT_PHONE_NUMBER = previousSarvam;
    if (previousChiefVoice === undefined) delete process.env.CHIEFVOICE_CALLER_ID;
    else process.env.CHIEFVOICE_CALLER_ID = previousChiefVoice;
  }
});

test("multi-day duties use explicit checkout date, not the service period", () => {
  const [row] = sourceRecords([{schedule_id:"multi", schedule_date:"2026-12-07", check_in_time:"08:00:00", check_out_time:"08:00:00", check_out_date:"2026-12-12", service_to_date:"2027-01-31"}]);
  assert.equal(row.scheduleEndDate,"2026-12-12");
  assert.equal(row.scheduleEndTime,"2026-12-12T02:30:00.000Z");
  assert.equal(row.serviceToDate,"2027-01-31");
});
test("offset timestamps use IST day and retain a long checkout instant", () => {
  const [row]=sourceRecords([{schedule_id:"long",check_in_datetime:"2026-12-06T20:00:00Z",check_out_datetime:"2027-01-06T20:00:00Z"}]);
  assert.equal(row.scheduleDate,"2026-12-07");
  assert.equal(row.scheduleEndDate,"2027-01-07");
  assert.equal(row.scheduleEndTime,"2027-01-06T20:00:00.000Z");
});
test("a duty spanning the requested day remains eligible for synchronization",async()=>{
 const rows=await fetchAthulyaSchedules({apiBaseUrl:"https://homecare.athulyaliving.net/api",apiKey:"x",filters:{from_date:"2026-12-09",to_date:"2026-12-09"},fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify([{schedule_id:"long",schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"08:00:00",check_out_date:"2026-12-12"}])})});
 assert.equal(rows.length,1);
});

test("single caregiver fallback and mixed multi-caregiver timing eligibility",()=>{
  const base={schedule_id:"s",schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"08:00:00"};
  const [single]=sourceRecords([{...base,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:null,sc_end_time:null}]}]);
  assert.equal(resolveCaregiverTiming(single,single.caregivers[0]).source,"patient_schedule");
  assert.equal(resolveCaregiverTiming(single,single.caregivers[0]).scheduledEndAt,"2026-12-08T02:30:00.000Z");
  const [multi]=sourceRecords([{...base,caregiver_schedule_count:2,caregiver_schedules:[{caregiver_id:"c1"},{caregiver_id:"c2",sc_start_time:"20:00:00",sc_end_time:"08:00:00"}]}]);
  assert.equal(resolveCaregiverTiming(multi,multi.caregivers[0]).reason,"time_not_assigned");
  assert.equal(resolveCaregiverTiming(multi,multi.caregivers[1]).scheduledStartAt,"2026-12-07T14:30:00.000Z");
  assert.equal(resolveCaregiverTiming(multi,multi.caregivers[1]).scheduledEndAt,"2026-12-08T02:30:00.000Z");
});
test("invalid supplied timing is not replaced by fallback",()=>{
  for(const [start,end,reason] of [["99:00:00","20:00:00","invalid_caregiver_timing"]]){
    const [item]=sourceRecords([{schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"20:00:00",caregiver_schedules:[{caregiver_id:"c1",sc_start_time:start,sc_end_time:end}]}]);
    assert.equal(resolveCaregiverTiming(item,item.caregivers[0]).reason,reason);
  }
  const [item]=sourceRecords([{schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"20:00:00",caregiver_schedule_count:2,caregiver_schedules:[{caregiver_id:"c1"}]}]);
  assert.equal(resolveCaregiverTiming(item,item.caregivers[0]).reason,"time_not_assigned");
});
test("after-midnight caregiver clock aligns to the overnight patient duty",()=>{
  const [item]=sourceRecords([{schedule_date:"2026-12-07",start_time:"20:00:00",end_time:"08:00:00",caregiver_schedules:[{caregiver_id:"c1",sc_start_time:"02:00:00",sc_end_time:"08:00:00"}]}]);
  const timing=resolveCaregiverTiming(item,item.caregivers[0]);
  assert.equal(timing.scheduledStartAt,"2026-12-07T20:30:00.000Z");
  assert.equal(timing.scheduledEndAt,"2026-12-08T02:30:00.000Z");
});


test("nested caregiver assignment identity is preserved independently of staff identity", () => {
  const [item] = sourceRecords([{schedule_id:"SCH-test",schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"20:00:00",caregiver_schedules:[{caregiver_schedule_id:123,caregiver_id:"E-test",sc_start_time:null,sc_end_time:null}]}]);
  assert.equal(item.caregivers[0].caregiverScheduleId,"123");
  assert.equal(item.caregivers[0].id,"E-test");
  assert.equal(resolveCaregiverTiming(item,item.caregivers[0]).source,"patient_schedule");
});

test("single caregiver inherits missing stage; multiple caregivers never inherit",()=>{
  const base={schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"20:00:00"};
  for(const count of [1,2]){
    for(const [start,end] of [["08:00:00",null],[null,"20:00:00"]]){
      const [item]=sourceRecords([{...base,caregiver_schedule_count:count,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:start,sc_end_time:end}]}]);
      const t=resolveCaregiverTiming(item,item.caregivers[0]);
      assert.equal(t.source,count===1?"mixed":"caregiver_schedule");
      assert.equal(t.scheduledStartAt,start||count===1?"2026-12-07T02:30:00.000Z":null);
      assert.equal(t.scheduledEndAt,end||count===1?"2026-12-07T14:30:00.000Z":null);
      assert.equal(t.rawStartTime,start);assert.equal(t.rawEndTime,end);
      if(count===1){
        assert.equal(t.startSource,start?"caregiver_schedule":"patient_schedule");
        assert.equal(t.endSource,end?"caregiver_schedule":"patient_schedule");
      }
    }
  }
});
test("clock-only multi-day individual timing is not guessed, explicit timestamps are retained",()=>{
  const base={schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"08:00:00",check_out_date:"2026-12-12"};
  const [ambiguous]=sourceRecords([{...base,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:"08:00:00",sc_end_time:"08:00:00"}]}]);
  assert.equal(resolveCaregiverTiming(ambiguous,ambiguous.caregivers[0]).source,"unassigned");
  const [explicit]=sourceRecords([{...base,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:"2026-12-07T08:00:00+05:30",sc_end_time:"2026-12-12T08:00:00+05:30"}]}]);
  assert.equal(resolveCaregiverTiming(explicit,explicit.caregivers[0]).scheduledEndAt,"2026-12-12T02:30:00.000Z");
});

 test("single caregiver fallback validates order, overnight dates and supplied values",()=>{
  const base={schedule_date:"2026-12-07",start_time:"08:00:00",end_time:"20:00:00"};
  const resolve=(source,start,end)=>{const [item]=sourceRecords([{...source,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:start,sc_end_time:end}]}]);return resolveCaregiverTiming(item,item.caregivers[0]);};
  const mixed=resolve(base,"09:00:00",null);
  assert.equal(mixed.scheduledStartAt,"2026-12-07T03:30:00.000Z");
  assert.equal(mixed.scheduledEndAt,"2026-12-07T14:30:00.000Z");
  for(const [start,end] of [["20:00:00",null],[null,"08:00:00"],["21:00:00",null],[null,"07:00:00"],["99:00:00",null],[null,"invalid"]]){
    const t=resolve(base,start,end);
    assert.notEqual(t.source,"mixed");
    assert.equal(start?t.scheduledEndAt:t.scheduledStartAt,null);
  }
  const overnight=resolve({...base,start_time:"20:00:00",end_time:"08:00:00"},"02:00:00",null);
  assert.equal(overnight.scheduledStartAt,"2026-12-07T20:30:00.000Z");
  assert.equal(overnight.scheduledEndAt,"2026-12-08T02:30:00.000Z");
  assert.notEqual(resolve({...base,end_time:"08:00:00",check_out_date:"2026-12-12"},"09:00:00",null).source,"mixed");
});

test("authoritative snapshot validates coverage and excludes future duties",async()=>{
 const filters={from_date:"2026-12-07",to_date:"2026-12-07"};
 const data=[{schedule_id:"s",schedule_date:"2026-12-06",start_time:"20:00",end_time:"08:00"},{schedule_id:"s",schedule_date:"2026-12-07",start_time:"08:00",end_time:"20:00"},{schedule_id:"s",schedule_date:"2026-12-08",start_time:"08:00",end_time:"20:00"}];
 const payload={status:"success",date_from:"2026-12-06",date_to:"2026-12-08",total:3,data};
 const request=(body,scope=filters)=>fetchAthulyaSchedules({apiBaseUrl:"https://homecare.athulyaliving.net/api",apiKey:"x",filters:scope,requireCompleteSnapshot:true,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify(body)})});
 const result=await request(payload);
 assert.equal(result.scope.reconcileMissing,true);
 assert.deepEqual(result.records.map(r=>r.scheduleDate),["2026-12-06","2026-12-07"]);
 for(const broken of [{...payload,total:4},{...payload,next_cursor:"more"},{...payload,date_to:"2026-12-06"},{...payload,status:"error"},{...payload,data:[data[0],data[0],data[2]]}]) await assert.rejects(()=>request(broken));
 const empty={...payload,total:0,data:[]};
 assert.equal((await request(empty)).scope.reconcileMissing,true);
 assert.equal((await request(empty,{...filters,care_manager_id:"m1"})).scope.reconcileMissing,false);
});

test("individual caregiver overnight duty overlaps next day even if parent duty ends earlier",async()=>{
 const data=[{schedule_id:"s",schedule_date:"2026-12-06",start_time:"08:00:00",end_time:"20:00:00",caregiver_schedule_count:2,caregiver_schedules:[{caregiver_id:"c1",sc_start_time:"08:00:00",sc_end_time:"20:00:00"},{caregiver_id:"c2",sc_start_time:"20:00:00",sc_end_time:"08:00:00"}]}];
 const result=await fetchAthulyaSchedules({apiBaseUrl:"https://homecare.athulyaliving.net/api",apiKey:"x",filters:{from_date:"2026-12-07",to_date:"2026-12-07"},requireCompleteSnapshot:true,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:"success",date_from:"2026-12-06",date_to:"2026-12-07",total:1,data})})});
 assert.equal(result.records.length,1);
 assert.equal(resolveCaregiverTiming(result.records[0],result.records[0].caregivers[1]).scheduledEndAt,"2026-12-07T02:30:00.000Z");
});

test("caregiver-specific overnight duty remains in next-day ingestion even if parent duty ended yesterday",async()=>{
 const rows=await fetchAthulyaSchedules({
  apiBaseUrl:"https://homecare.athulyaliving.net/api",apiKey:"x",filters:{from_date:"2026-12-08",to_date:"2026-12-08"},
  fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify([{
    schedule_id:"night",schedule_date:"2026-12-07",start_time:"08:00",end_time:"20:00",
    caregiver_schedules:[{caregiver_id:"c1",sc_start_time:"20:00",sc_end_time:"08:00"}]
  }])})
 });
 assert.equal(rows.length,1);
 assert.equal(rows[0].scheduleDate,"2026-12-07");
 assert.equal(resolveCaregiverTiming(rows[0],rows[0].caregivers[0]).scheduledEndAt,"2026-12-08T02:30:00.000Z");
});


test("overnight checkout source authorization is independent of check-in outcome", () => {
  const { overnightCheckoutMatches, authorizedOvernightCheckout } = require("../src/infrastructure/database/postgres-repository");
  const [item] = sourceRecords([{
    schedule_id:"synthetic-overnight",schedule_pk:"synthetic-pk",schedule_date:"2026-12-08",
    start_time:"20:00:00",end_time:"08:00:00",schedule_status:"Completed",patient_id:"p1",
    caregiver_schedules:[{caregiver_schedule_id:"shift1",caregiver_id:"c1",caregiver_phone:"+916000000001",
      status:"Completed",sc_start_time:"20:00:00",sc_end_time:"08:00:00"}],
  }]);
  const caregiver=item.caregivers[0],timing=resolveCaregiverTiming(item,caregiver);
  assert.equal(timing.source,"caregiver_schedule");
  const session={scheduled_start_at:timing.scheduledStartAt,scheduled_end_at:timing.scheduledEndAt,
    employee:{id:"c1",phoneNumber:"+916000000001"},patient:{id:"p1"},active_context:{
      overnightCheckoutRecovery:{source:"premature_completion",caregiverScheduleId:"shift1",
        startAt:timing.scheduledStartAt,endAt:timing.scheduledEndAt}
    }};
  for (const status of ["scheduled","review","missed","not_answered","unresolved","confirmed"]) {
    const row={...session,check_in_status:status};
    assert.equal(overnightCheckoutMatches(row,item,caregiver),true,status);
    assert.equal(authorizedOvernightCheckout(row,item,caregiver),true,status);
  }
  assert.equal(overnightCheckoutMatches(session,item,{...caregiver,status:"Cancelled"}),false);
  assert.equal(overnightCheckoutMatches(session,{...item,source:{...item.source,schedule_status:"Cancelled"}},caregiver),false);
  assert.equal(overnightCheckoutMatches({...session,employee:{...session.employee,id:"other"}},item,caregiver),false);
  assert.equal(overnightCheckoutMatches({...session,employee:{...session.employee,phoneNumber:"+916000000002"}},item,caregiver),false);
  assert.equal(overnightCheckoutMatches({...session,patient:{id:"other"}},item,caregiver),false);
  assert.equal(overnightCheckoutMatches({...session,scheduled_start_at:"2026-12-08T12:00:00.000Z"},item,caregiver),false);
  assert.equal(authorizedOvernightCheckout({...session,active_context:{}},item,caregiver),false);
  assert.equal(authorizedOvernightCheckout({...session,scheduled_end_at:"2026-12-09T03:00:00.000Z"},item,caregiver),false);
});
