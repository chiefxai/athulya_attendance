"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresRepository } = require("../src/infrastructure/database/postgres-repository");

function makeRepository({ task = {}, attempts = [], pendingJob = false } = {}) {
  const pool = {
    async query(sql, values) {
      if (sql.includes("FROM attendance_stage_tasks t") && sql.includes("FOR UPDATE OF t,s")) {
        return { rows: task.missing ? [] : [{
          id: values[0], assignment_session_id: "session-1", stage: "check_in",
          status: "review", session_status: "active",
          scheduled_at: new Date(Date.now() - 86_400_000).toISOString(), next_call_at: null, ...task,
        }] };
      }
      if (sql.includes("FROM attendance_call_attempts")) return { rows: attempts };
      if (sql.includes("FROM attendance_jobs")) return { rowCount: pendingJob ? 1 : 0, rows: pendingJob ? [{}] : [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    async connect() { throw new Error("connect should not be called"); },
  };
  return new PostgresRepository(pool);
}

const failedAttempt = { id: "attempt-1", attempt_number: 1, status: "placement_failed", provider_call_id: null };

test("task retry dry run accepts an active review task with an unplaced latest attempt", async () => {
  const repository = makeRepository({ attempts: [failedAttempt] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
  assert.equal(result.nextAttemptNumber, 2);
  assert.equal(result.latestAttemptId, "attempt-1");
});

test("task retry dry run rejects a task that already has a provider call ID", async () => {
  const repository = makeRepository({ attempts: [{ ...failedAttempt, provider_call_id: "provider-call-1" }] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "provider_call_already_exists");
});

test("task retry dry run rejects tasks with an active queued or running placement", async () => {
  const repository = makeRepository({ attempts: [failedAttempt], pendingJob: true });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.hasPendingJob, true);
  assert.equal(result.reason, "retry_already_pending");
});

test("task retry dry run rejects closed sessions", async () => {
  const repository = makeRepository({ task: { session_status: "cancelled" }, attempts: [failedAttempt] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "session_not_retryable");
});


test("task retry accepts a review task after an answered call that needs another check", async () => {
  const repository = makeRepository({
    task: { status: "review", session_status: "exception" },
    attempts: [{ id: "attempt-review", attempt_number: 2, status: "completed", provider_call_id: "provider-call-2" }],
  });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
  assert.equal(result.nextAttemptNumber, 3);
});

test("task retry accepts failed tasks after the scheduled time", async () => {
  const repository = makeRepository({
    task: { status: "failed", session_status: "active" },
    attempts: [{ id: "attempt-failed", attempt_number: 1, status: "failed", provider_call_id: null }],
  });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
});

test("task retry rejects future tasks and future callbacks", async () => {
  const futureTask = makeRepository({
    task: { scheduled_at: new Date(Date.now() + 86_400_000).toISOString() },
    attempts: [failedAttempt],
  });
  const [notDue] = await futureTask.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(notDue.reason, "task_not_retryable");

  const futureCallback = makeRepository({
    task: { next_call_at: new Date(Date.now() + 86_400_000).toISOString() },
    attempts: [failedAttempt],
  });
  const [notYet] = await futureCallback.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(notYet.reason, "retry_scheduled_in_future");
});

test("an existing due not-queued task with no attempts can be retried",async()=>{
 const [result]=await makeRepository({task:{status:"scheduled"}}).inspectAttendanceTaskRetries("org-1",["task-1"]);
 assert.equal(result.eligible,true);assert.equal(result.nextAttemptNumber,1);
});
test("retry preserves stage generation and rejects an active manager call or ambiguous timeout",async()=>{
 const task={status:"scheduled",dispatch_generation:3};
 const [allowed]=await makeRepository({task}).inspectAttendanceTaskRetries("org-1",["task-1"]);
 assert.equal(allowed.dispatchGeneration,3);
 for(const status of ["ringing","timeout_unknown"]){
   const [blocked]=await makeRepository({task,attempts:[{attempt_number:1,status,call_target_role:"care_manager"}]}).inspectAttendanceTaskRetries("org-1",["task-1"]);
   assert.equal(blocked.eligible,false);assert.equal(blocked.reason,"retry_already_pending");
 }
});
test("retry rejects removed source and unassigned stages",async()=>{
 const repository=makeRepository({task:{status:"scheduled",assignment_metadata:{source:"athulya_schedule_sync"}}});
 repository.athulyaSessionTimingCurrent=async()=>false;
 const [removed]=await repository.inspectAttendanceTaskRetries("org-1",["task-1"]);
 assert.equal(removed.reason,"source_not_retryable");
 const [unassigned]=await makeRepository({task:{status:"not_assigned",scheduled_at:null}}).inspectAttendanceTaskRetries("org-1",["task-1"]);
 assert.equal(unassigned.eligible,false);
});

test("source-only retry uses current snapshot and rejects outdated, closed or historical assignments",async()=>{
 const now=new Date();
 const day=require("../src/infrastructure/integrations/athulya-platform").localDateInTimeZone(now);
 const due=new Date(now.getTime()-1000).toISOString();
 const end=new Date(now.getTime()+60000).toISOString();
 const raw={schedule_id:"S",schedule_pk:"P",schedule_date:day,check_in_datetime:due,check_out_datetime:end,schedule_status:"In Progress",patient_id:"p",caregiver_schedules:[{caregiver_id:"C",caregiver_phone:"916000000001",sc_start_time:due,sc_end_time:end}]};
 const pool={
   query:async()=>({rows:[{raw_source_data:raw}]}),
   async connect(){throw new Error("connect should not be called");},
 };
 const repo=new PostgresRepository(pool);
 repo.getActiveStaffDirectoryRecord=async()=>({id:"C",phoneNumber:"+916000000001",language:"ta"});
 repo.getActivePatientDirectoryRecord=async()=>({id:"p",name:"Synthetic",language:"ta"});
 repo.getOrganizationCallSettings=async()=>({defaultFromNumber:"+918000000001"});
 repo.createAthulyaAttendanceSession=async input=>{assert.equal(input.requireCurrentSource,true);assert.equal(input.onlyIfNoHistory,true);return {session:{checkInTask:{id:"task"}}};};
 const request={scheduleId:"source",caregiverId:"C",stage:"check_in",scheduledAt:due};
 // A previous-day instant is intentionally rejected around midnight.
 if(require("../src/infrastructure/integrations/athulya-platform").localDateInTimeZone(new Date(due))===day){
   assert.equal(await repo.prepareUnqueuedAthulyaRetry("org",request),"task");
   repo.createAthulyaAttendanceSession=async()=>({session:null});
   await assert.rejects(()=>repo.prepareUnqueuedAthulyaRetry("org",request),/already exists/);
 }
 await assert.rejects(()=>repo.prepareUnqueuedAthulyaRetry("org",{...request,scheduledAt:end}),/current-day/);
 raw.schedule_status="Cancelled";
 await assert.rejects(()=>repo.prepareUnqueuedAthulyaRetry("org",request),/closed/);
});

test("closed-duty verification uses the current stage timing, not the historical task",async()=>{
  const {localDateInTimeZone}=require("../src/infrastructure/integrations/athulya-platform");
  const now=Date.now(), due=new Date(now-60_000).toISOString(), future=new Date(now+60_000).toISOString();
  const row={id:"closed-session",task_id:"task",stage:"check_in",task_status:"review",
    session_status:"cancelled",call_provider:"sarvam",closure_event:"attendance.athulya_schedule_completed",
    scheduled_at:new Date(now-12*60*60_000).toISOString(),external_assignment_id:"S",dispatch_generation:0,
    assignment_metadata:{source:"athulya_schedule_sync",athulyaSchedulePk:"P",athulyaCaregiverId:"C"},
    employee:{id:"C",phoneNumber:"+916000000001"},patient:{id:"p"},
    raw_source_data:{schedule_id:"S",schedule_pk:"P",patient_id:"p",schedule_date:localDateInTimeZone(new Date(due)),
      schedule_status:"Completed",check_in_datetime:due,check_out_datetime:future,
      caregiver_schedules:[{caregiver_id:"C",caregiver_phone:"916000000001",status:"Completed",sc_start_time:due,sc_end_time:future}]}};
  let attempts=[{id:"previous",stage:"check_in",call_target_role:"employee",attempt_number:1,status:"completed"}], duplicate=false, pending=false;
  const pool={async connect(){throw new Error("unexpected connect");},async query(sql){
    if(sql.includes("pg_advisory_xact_lock"))return {rows:[]};
    if(sql.includes("FOR UPDATE OF s,t"))return {rows:[row]};
    if(sql.includes("FROM attendance_sessions s WHERE s.organization_id"))return {rowCount:duplicate?1:0,rows:[]};
    if(sql.includes("FROM attendance_call_attempts a WHERE a.session_id"))return {rows:attempts};
    if(sql.includes("FROM attendance_jobs"))return {rowCount:pending?1:0,rows:[]};
    throw new Error("Unexpected query: "+sql);
  }};
  const repo=new PostgresRepository(pool);
  const inspect=at=>repo.inspectClosedDutyVerification("org","task",at,pool);
  const result=await inspect(due);
  assert.equal(result.eligible,true);
  assert.equal(result.context.historicalTimingChanged,true);
  assert.equal(result.context.scheduledAt,due);
  assert.equal(result.nextAttemptNumber,2);
  assert.equal((await inspect(row.scheduled_at)).reason,"manual_verification_timing_changed");
  row.task_status="confirmed";
  assert.equal((await inspect(due)).eligible,true,"historical confirmation is preserved; current timing requires review");
  const old=row.scheduled_at;row.scheduled_at=due;
  assert.equal((await inspect(due)).reason,"attendance_already_confirmed");
  row.scheduled_at=old;row.task_status="review";
  row.stage="check_out";
  assert.equal((await inspect(future)).reason,"task_not_due");
  row.stage="check_in";
  pending=true;assert.equal((await inspect(due)).reason,"retry_already_pending");pending=false;
  attempts=[{id:"previous",stage:"check_out",status:"timeout_unknown"}];
  assert.equal((await inspect(due)).reason,"retry_already_pending");
  attempts=[{id:"previous",stage:"check_in",status:"placement_failed",provider_call_id:null,
    raw_provider_event:{error:"Recipient is not allowlisted for Dev mock-call testing"},attempt_number:1}];
  assert.equal((await inspect(due)).eligible,true);
  attempts[0].raw_provider_event={error:"network timeout"};
  assert.equal((await inspect(due)).reason,"retry_already_pending");
  attempts[0].raw_provider_event={error:"Recipient is not allowlisted for Dev mock-call testing"};
  attempts[0].provider_call_id="provider-call";
  assert.equal((await inspect(due)).reason,"retry_already_pending");
  attempts=[];
  duplicate=true;assert.equal((await inspect(due)).reason,"manual_verification_multiple_sessions");duplicate=false;
  row.raw_source_data.schedule_status="Cancelled";
  assert.equal((await inspect(due)).reason,"source_not_retryable");
  row.raw_source_data.schedule_status="Completed";
  const setDuty=(start,end)=>{
    row.raw_source_data.schedule_date=localDateInTimeZone(new Date(start));
    row.raw_source_data.check_in_datetime=start;
    row.raw_source_data.check_out_datetime=end;
    row.raw_source_data.caregiver_schedules[0].sc_start_time=start;
    row.raw_source_data.caregiver_schedules[0].sc_end_time=end;
  };
  const dayMs=86_400_000;
  const olderStart=new Date(now-2*dayMs).toISOString(), oldEnd=new Date(now-dayMs-60_000).toISOString();
  setDuty(olderStart,oldEnd);
  assert.equal((await inspect(olderStart)).reason,"manual_verification_window_expired");
  assert.equal((await repo.inspectClosedDutyVerification("org","task",olderStart,pool,"queued-attempt")).reason,"manual_verification_window_expired");
  const recentEnd=new Date(now-dayMs+60_000).toISOString();
  setDuty(olderStart,recentEnd);
  assert.equal((await inspect(olderStart)).eligible,true,"recent checkout keeps an older check-in eligible");
});

test("recovered checkout retries only the proven pre-provider allowlist rejection", async () => {
  const task={stage:"check_out",scheduled_at:new Date(Date.now()-3600000).toISOString(),dispatch_generation:1,
    active_context:{overnightCheckoutRecovery:{source:"premature_completion"},
      checkOut:{reason:"dev_recipient_not_allowlisted",callAttemptId:"attempt-1"}}};
  const safe={...failedAttempt,raw_provider_event:{error:"Recipient is not allowlisted for Dev mock-call testing"}};
  const inspect=async (attempts=[safe], overrides={})=>{
    const repo=makeRepository({task:{...task,...overrides},attempts});
    repo.athulyaSessionTimingCurrent=async()=>true;
    return (await repo.inspectAttendanceTaskRetries("org-1",["task-1"]))[0];
  };
  const allowed=await inspect();
  assert.equal(allowed.eligible,true);
  assert.equal(allowed.nextAttemptNumber,2);
  assert.equal(allowed.dispatchGeneration,1);
  for (const changed of [
    {...safe,raw_provider_event:{error:"network timeout"}},
    {...safe,raw_provider_event:null},
    {...safe,reserved:true},
    {...safe,answered_at:new Date().toISOString()},
    {...safe,ended_at:new Date().toISOString()},
  ]) assert.equal((await inspect([changed])).eligible,false);
  assert.equal((await inspect([{...safe,provider_call_id:"provider-id"}])).reason,"provider_call_already_exists");
  assert.equal((await inspect([safe],{scheduled_at:new Date(Date.now()-25*3600000).toISOString()})).eligible,false);
  assert.equal((await inspect([safe],{active_context:{...task.active_context,checkOut:{reason:"call_placement_unknown",callAttemptId:"attempt-1"}}})).eligible,false);
  const pending=makeRepository({task,attempts:[safe],pendingJob:true});
  assert.equal((await pending.inspectAttendanceTaskRetries("org-1",["task-1"]))[0].reason,"retry_already_pending");
});

test("Athulya ingestion suppresses exact operational duty under another source ID", async () => {
  const queries=[];
  const client={async query(sql,values){
    queries.push(sql);
    if(sql.includes("external_assignment_id<>$2")){
      assert.deepEqual(values,["org","SCH-new","E1324","80495","2026-12-12T02:30:00.000Z","2026-12-13T02:30:00.000Z"]);
      return {rowCount:1,rows:[{id:"original"}]};
    }
    if(sql==="BEGIN" || sql==="COMMIT" || sql.includes("SET LOCAL") || sql.includes("pg_advisory_xact_lock")) return {rows:[]};
    throw new Error("Unexpected SQL: "+sql);
  },release(){}};
  const repository=new PostgresRepository({query:async()=>{throw new Error("Use transaction client");},connect:async()=>client});
  const result=await repository.createAthulyaAttendanceSession({
    organizationId:"org",scheduleId:"SCH-new",schedulePk:"new",caregiverId:"E1324",
    staff:{id:"E1324"},patient:{id:"80495"},fromNumber:"test",language:"ta",
    scheduledStartAt:"2026-12-12T02:30:00.000Z",scheduledEndAt:"2026-12-13T02:30:00.000Z",
  });
  assert.deepEqual(result,{session:null,skippedReason:"duplicate_operational_duty"});
  assert.ok(queries.some(sql=>sql.includes("pg_advisory_xact_lock")));
  assert.equal(queries.at(-1),"COMMIT");
});
