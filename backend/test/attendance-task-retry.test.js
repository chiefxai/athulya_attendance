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
