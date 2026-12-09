"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { PostgresJobQueue } = require("../src/infrastructure/database/postgres-queue");
const { PostgresRepository } = require("../src/infrastructure/database/postgres-repository");
const { processDueJobs } = require("../src/workers/worker-runner");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

// Only the disposable CI database is allowed; never point this test at Dev or production.
const url = process.env.DISPATCH_TEST_DATABASE_URL;
test("PostgreSQL dispatch migration, concurrent claims, sequence guards and missing webhook reconciliation", {skip: !url}, async (t) => {
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:8});
  t.after(()=>pool.end());
  const repository=new PostgresRepository(pool), queue=new PostgresJobQueue(pool);
  const org="dispatch-test";
  const makeSession=()=>repository.createAttendanceSession({
    organizationId:org,assignmentId:randomUUID(),callProvider:"sarvam",language:"en",
    employee:{name:"Synthetic",phoneNumber:"+916000000001"},patient:{name:"Synthetic"},
    fromNumber:"+918000000001",scheduledStartAt:new Date(Date.now()-60_000),scheduledEndAt:new Date(Date.now()+60_000),
  });
  const session=await makeSession();
  const jobPayload={sessionId:session.id,stage:"check_in",attemptNumber:1};
  const a=await queue.enqueue("place_call",jobPayload,{idempotencyKey:randomUUID()});
  const b=await queue.enqueue("place_call",{...jobPayload,attemptNumber:2},{idempotencyKey:randomUUID()});
  await pool.query("UPDATE attendance_jobs SET status='running',lease_owner='test-worker',lease_until=NOW()+INTERVAL '2 minutes' WHERE id=ANY($1::uuid[])",[[a.id,b.id]]);
  const actions=await Promise.all([queue.beginCallDispatch(a.id,"test-worker"),queue.beginCallDispatch(b.id,"test-worker")]);
  assert.deepEqual(actions.slice().sort(),["deferred","dispatch"]);
  const winner=actions[0]==="dispatch"?a:b, loser=actions[0]==="dispatch"?b:a;
  await queue.complete(winner.id,"test-worker");
  const row=(await pool.query("SELECT status,dispatch_state FROM attendance_jobs WHERE id=$1",[winner.id])).rows[0];
  assert.deepEqual(row,{status:"done",dispatch_state:"pending"});
  const claims=await Promise.all([queue.claimCallDispatch(winner.id,"first"),queue.claimCallDispatch(winner.id,"second")]);
  assert.equal(claims.filter(c=>c.state==="claimed").length,1);
  const owner=claims[0].state==="claimed"?"first":"second";
  await queue.finishCallDispatch(winner.id,owner,false);
  assert.equal((await queue.claimCallDispatch(winner.id,"retry")).state,"claimed");
  await queue.finishCallDispatch(winner.id,"retry",true);
  assert.equal((await queue.claimCallDispatch(winner.id,"duplicate")).state,"consumed");
  assert.equal((await pool.query("SELECT status FROM attendance_jobs WHERE id=$1",[loser.id])).rows[0].status,"queued");

  const legacySession=await makeSession();
  const legacy=await queue.enqueue("place_call",{sessionId:legacySession.id,stage:"check_out",attemptNumber:112},{idempotencyKey:randomUUID()});
  await pool.query("UPDATE attendance_jobs SET status='done' WHERE id=$1",[legacy.id]);
  await pool.query(await fs.readFile(path.join(__dirname,"../migrations/031_call_dispatch_tracking.sql"),"utf8"));
  assert.equal((await pool.query("SELECT dispatch_state FROM attendance_jobs WHERE id=$1",[legacy.id])).rows[0].dispatch_state,"legacy_unverified");
  await repository.setStageStatus(legacySession.id,"check_out","retry",{reason:"not_answered",nextCallAt:new Date(Date.now()-10_000).toISOString()});
  assert.equal((await repository.listDueFollowUpCalls()).some(x=>x.sessionId===legacySession.id),false);
  const blocked=await queue.enqueue("place_call",{sessionId:legacySession.id,stage:"check_out",attemptNumber:1},{idempotencyKey:randomUUID()});
  await pool.query("UPDATE attendance_jobs SET status='running',lease_owner='legacy-test' WHERE id=$1",[blocked.id]);
  assert.equal(await queue.beginCallDispatch(blocked.id,"legacy-test"),"deferred");

  const attemptArgs={organizationId:org,sessionId:session.id,stage:"check_in",scheduledAt:new Date()};
  assert.equal(await repository.createCallAttempt({...attemptArgs,attemptNumber:112}),null);
  const first=await repository.createCallAttempt({...attemptArgs,attemptNumber:1});
  assert.equal(first.consecutiveNoAnswerBefore,0);
  assert.equal(await repository.createCallAttempt({...attemptArgs,attemptNumber:2}),null);
  const same=await repository.createCallAttempt({...attemptArgs,attemptNumber:1});
  assert.equal(same.id,first.id);
  const placements=await Promise.all([repository.markCallPlacing(first.id),repository.markCallPlacing(first.id)]);
  assert.equal(placements.filter(Boolean).length,1);

  const secondSession=await makeSession();
  const second=await repository.createCallAttempt({...attemptArgs,sessionId:secondSession.id,attemptNumber:1});
  assert.equal(await repository.markCallPlacing(second.id),true);
  const phoneClaims=await Promise.all([repository.setSarvamAttemptTargetPhone(first.id,"+916000000001"),repository.setSarvamAttemptTargetPhone(second.id,"+916000000001")]);
  assert.equal(phoneClaims.filter(Boolean).length,1);
  const connected=phoneClaims[0]?first:second;
  await repository.attachProviderCallId(connected.id,randomUUID(),{status:"starting"},"sarvam");
  await repository.setStageStatus(connected.sessionId,"check_in","calling",{currentCallAttemptId:connected.id});
  await pool.query("UPDATE attendance_call_attempts SET updated_at=NOW()-INTERVAL '30 minutes' WHERE id=$1",[connected.id]);
  const expired=await queue.transaction(client=>repository.expireStaleSarvamCalls({client,olderThanMinutes:20}));
  assert.ok(expired.some(x=>x.id===connected.id));
  assert.equal((await repository.getCallAttempt(connected.id)).status,"timeout_unknown");
  assert.equal((await repository.getAttendanceSession(connected.sessionId)).checkInStatus,"review");
  assert.equal((await repository.getCallAttempt(connected.id)).endedAt,null);

  const limitSession=await makeSession();
  const limitArgs={...attemptArgs,sessionId:limitSession.id};
  const missed=await repository.createCallAttempt({...limitArgs,attemptNumber:1});
  await pool.query("UPDATE attendance_call_attempts SET status='busy',ended_at=NOW(),consecutive_no_answer_before=2 WHERE id=$1",[missed.id]);
  await repository.setStageStatus(limitSession.id,"check_in","retry",{reason:"not_answered",nextCallAt:new Date(Date.now()-10_000).toISOString()});
  assert.equal((await repository.createCallAttempt({...limitArgs,attemptNumber:2,consecutiveNoAnswer:0,maxConsecutiveNoAnswer:3})).blockedReason,"call_retry_budget_exhausted");
});

test("import-only worker claims only due sync jobs, not calls or maintenance", {skip: !url}, async (t) => {
  assert.equal(new URL(url).pathname, "/attendance_dispatch_test");
  const pool = new Pool({connectionString:url,max:4});
  t.after(()=>pool.end());
  const queue = new PostgresJobQueue(pool);
  const enqueue = (type, runAt = new Date()) => queue.enqueue(type, {}, {idempotencyKey:randomUUID(),runAt});
  const call = await enqueue("place_call");
  const maintenance = await enqueue("scheduled_maintenance");
  const artifact = await enqueue("sync_sarvam_artifacts");
  const future = await enqueue("sync_athulya_schedules", new Date(Date.now()+600_000));
  const sync = await enqueue("sync_athulya_schedules");
  const options = {jobTypes:["sync_athulya_schedules"]};
  const claims = await Promise.all([queue.claim("import-1",options),queue.claim("import-2",options)]);
  assert.equal(claims.filter(Boolean).length,1);
  const claimed = claims.find(Boolean);
  assert.equal(claimed.id,sync.id);
  await queue.complete(sync.id,claimed.lease_owner);
  const rows=(await pool.query("SELECT id,status,attempts FROM attendance_jobs WHERE id=ANY($1::uuid[])",[[call.id,maintenance.id,artifact.id,future.id]])).rows;
  assert.equal(rows.length,4);
  assert.ok(rows.every(row=>row.status==="queued" && row.attempts===0));
  assert.equal(await queue.claim("import-3",options),null);
  const next = await enqueue("sync_athulya_schedules");
  await pool.query("UPDATE attendance_jobs SET status='running', lease_owner='expired', lease_until=NOW()-INTERVAL '1 minute' WHERE id=ANY($1::uuid[])",[[next.id,call.id]]);
  const handled = [];
  const batch = await processDueJobs({queue,jobTypes:options.jobTypes,maxJobs:1,handlers:{
    sync_athulya_schedules: async (_payload,{job})=>handled.push(job.id),
  }});
  assert.deepEqual(handled,[next.id]);
  assert.deepEqual(batch,{processed:1,failed:0,maxJobs:1});
  assert.equal((await pool.query("SELECT lease_owner FROM attendance_jobs WHERE id=$1",[call.id])).rows[0].lease_owner,"expired");
  await assert.rejects(queue.claim("invalid",{jobTypes:[]}));
});

test("native jobs park six of ten due calls and wake one per confirmed slot release", {skip: !url}, async (t) => {
  assert.equal(new URL(url).pathname, "/attendance_dispatch_test");
  const pool = new Pool({connectionString:url,max:8});
  t.after(()=>pool.end());
  const repository = new PostgresRepository(pool);
  const queue = new PostgresJobQueue(pool);
  queue.nativePublisher = {flush:async()=>({})};
  const providerKey = "native-test-"+randomUUID();
  const org = "native-test";
  const active = [];
  const parked = [];
  for (let n=0;n<10;n++) {
    const session=await repository.createAttendanceSession({
      organizationId:org,assignmentId:randomUUID(),callProvider:"sarvam",language:"en",
      employee:{name:"Synthetic",phoneNumber:"+916000000001"},patient:{name:"Synthetic"},
      fromNumber:"+918000000001",scheduledStartAt:new Date(Date.now()-60_000),scheduledEndAt:new Date(Date.now()+60_000),
    });
    const attempt=await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:"check_in",attemptNumber:1,scheduledAt:new Date()});
    const job=await queue.enqueue("place_call",{sessionId:session.id,stage:"check_in",attemptNumber:1},{idempotencyKey:randomUUID()});
    const {generation}=(await pool.query("SELECT generation FROM attendance_native_task_outbox WHERE job_id=$1",[job.id])).rows[0];
    const worker="native-"+n;
    const owner="dispatch-"+n;
    assert.equal((await queue.claim(worker,{jobId:job.id,generation})).id,job.id);
    assert.equal(await queue.beginCallDispatch(job.id,worker),"dispatch");
    assert.equal((await queue.claimCallDispatch(job.id,owner,worker)).state,"claimed");
    const slot=await repository.reserveOutboundCallSlot({callAttemptId:attempt.id,organizationId:org,maxConcurrentCalls:4,maxConcurrentDispatches:10,maxCallsPerSecond:0,providerKey});
    if (slot===false) {
      assert.equal(await queue.deferNativeCall(job,worker,owner,{waitForCapacity:true,maxConcurrentCalls:4,providerKey}),true);
      parked.push({job,attempt,generation});
      assert.equal(await queue.claim("stale",{jobId:job.id,generation}),null);
    } else {
      assert.ok(slot===true||slot.reserved);
      active.push(attempt);
      await queue.finishCallDispatch(job.id,owner,true);
      await queue.complete(job.id,worker);
    }
  }
  assert.equal(active.length,4);
  assert.equal(parked.length,6);
  const parkedCount=async()=>Number((await pool.query("SELECT COUNT(*) FROM attendance_jobs WHERE native_wait_provider=$1",[providerKey])).rows[0].count);
  assert.equal(await parkedCount(),6);
  for (const attempt of active) {
    const before=await parkedCount();
    await queue.transaction(client=>repository.releaseOutboundCallSlot(attempt.id,client));
    assert.equal(await parkedCount(),before-1);
    await queue.transaction(client=>repository.releaseOutboundCallSlot(attempt.id,client));
    assert.equal(await parkedCount(),before-1);
  }
  assert.equal(await parkedCount(),2);
  assert.equal(await queue.reconcileNativeCapacity(4,providerKey),2);
  assert.equal(await parkedCount(),0);
  for(const {job,generation} of parked) {
    const row=(await pool.query("SELECT generation FROM attendance_native_task_outbox WHERE job_id=$1",[job.id])).rows[0];
    assert.ok(row);
    assert.notEqual(row.generation,generation);
    assert.equal(await queue.claim("stale",{jobId:job.id,generation}),null);
    assert.equal((await queue.claim("fresh",{jobId:job.id,generation:row.generation})).id,job.id);
  }
});


test("Athulya completion before checkout is audited and cannot initiate a call", {skip: !url}, async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool);
  const org="athulya-lifecycle",scheduleId=randomUUID(),schedulePk=randomUUID();
  const assignment={organizationId:org,scheduleId,schedulePk,caregiverId:"test",staff:{id:"test",name:"Synthetic",phoneNumber:"+916000000001"},patient:{id:"p",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:new Date(Date.now()-3600000),scheduledEndAt:new Date(Date.now()+5*86400000),sourceStatus:"scheduled"};
  const {session}=await repository.createAthulyaAttendanceSession(assignment);
  await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:assignment.scheduledStartAt.toISOString()});
  const queue=new PostgresJobQueue(pool);
  const job=await queue.enqueue("place_call",{sessionId:session.id,taskId:session.checkOutTask.id,stage:"check_out",attemptNumber:1},{idempotencyKey:randomUUID(),runAt:assignment.scheduledEndAt});
  assert.equal(await repository.cancelActiveAthulyaAttendanceSessions({organizationId:org,scheduleId,schedulePk,sourceStatus:"completed"}),1);
  const stopped=(await pool.query("SELECT status,dispatch_state FROM attendance_jobs WHERE id=$1",[job.id])).rows[0];
  assert.equal(stopped.status,"done");
  assert.equal(stopped.dispatch_state,"cancelled");
  const current=await repository.getAttendanceSession(session.id);
  assert.equal(current.checkInStatus,"confirmed");assert.equal(current.checkOutStatus,"scheduled");assert.equal(current.sessionStatus,"cancelled");
  const audit=(await pool.query("SELECT event_data FROM attendance_audit_events WHERE session_id=$1 AND event_type='attendance.athulya_schedule_completed'",[session.id])).rows[0];
  assert.equal(audit.event_data.completionBeforeScheduledEnd,true);
  assert.equal(await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:"check_out",attemptNumber:1,scheduledAt:new Date()}),null);
});
test("confirmed check-in survives source status changes and an untouched five-day checkout extension",{skip:!url},async(t)=>{
 assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
 const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
 const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
 const org="athulya-multiday",scheduleId=randomUUID(),schedulePk=randomUUID();
 const assignment={organizationId:org,scheduleId,schedulePk,caregiverId:"test",staff:{id:"test",name:"Synthetic",phoneNumber:"+916000000001"},patient:{id:"p",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:new Date(Date.now()-3600000),scheduledEndAt:new Date(Date.now()+86400000),sourceStatus:"scheduled"};
 const {session}=await repository.createAthulyaAttendanceSession(assignment);
 await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:assignment.scheduledStartAt.toISOString()});
 const job=await queue.enqueue("place_call",{sessionId:session.id,taskId:session.checkOutTask.id,stage:"check_out",attemptNumber:1,callTargetRole:"employee"},{idempotencyKey:"call:"+session.id+":check_out:employee:1",runAt:assignment.scheduledEndAt});
 const same=await repository.createAthulyaAttendanceSession({...assignment,sourceStatus:"in_progress"});
 assert.equal(same.session.id,session.id);
 const later=new Date(Date.now()+5*86400000);
 const changed=await repository.createAthulyaAttendanceSession({...assignment,sourceStatus:"in_progress",scheduledEndAt:later});
 assert.equal(changed.session.id,session.id);assert.equal(changed.session.checkInStatus,"confirmed");
 assert.equal(new Date(changed.session.scheduledEndAt).getTime(),later.getTime());
 assert.equal(changed.session.checkOutTask.id,session.checkOutTask.id);
 const updated=(await pool.query("SELECT run_at,status FROM attendance_jobs WHERE id=$1",[job.id])).rows[0];
 assert.equal(updated.status,"queued");assert.equal(new Date(updated.run_at).getTime(),later.getTime());
 const outbox=(await pool.query("SELECT run_at,status FROM attendance_schedule_outbox WHERE job_id=$1",[job.id])).rows[0];
 assert.equal(outbox.status,"pending");assert.equal(new Date(outbox.run_at).getTime(),later.getTime());
 await pool.query("UPDATE attendance_jobs SET status=\'running\',attempts=1 WHERE id=$1",[job.id]);
 const blocked=await repository.createAthulyaAttendanceSession({...assignment,scheduledEndAt:new Date(Date.now()+7*86400000)});
 assert.equal(blocked.session,null);
 assert.equal((await repository.getAttendanceSession(session.id)).checkInStatus,"confirmed");
});

test("adding a second caregiver revokes fallback and stops queued dispatch without erasing attendance",{skip:!url},async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
  const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
  const org="athulya-timing-test",scheduleId=randomUUID(),schedulePk=randomUUID();
  const base={schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:"2030-01-02",start_time:"08:00:00",end_time:"20:00:00",schedule_status:"Pending",patient_id:"synthetic",client_name:"Synthetic"};
  const c1={caregiver_id:"c1",caregiver_name:"Synthetic one",caregiver_phone:"+916000000001",status:"Pending",sc_start_time:null,sc_end_time:null};
  const c2={caregiver_id:"c2",caregiver_name:"Synthetic two",caregiver_phone:"+916000000002",status:"Pending",sc_start_time:"12:00:00",sc_end_time:"20:00:00"};
  const [initial]=sourceRecords([{...base,caregiver_schedules:[c1]}]);
  await repository.upsertAthulyaSchedules(org,[initial]);
  const timing=resolveCaregiverTiming(initial,initial.caregivers[0]);
  const assignment={organizationId:org,scheduleId,schedulePk,caregiverId:"c1",staff:{id:"c1",name:"Synthetic one",phoneNumber:"+916000000001"},patient:{id:"synthetic",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,sourceStatus:"pending"};
  const {session}=await repository.createAthulyaAttendanceSession(assignment);
  assert.equal(await repository.athulyaSessionTimingCurrent((await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[session.id])).rows[0]),true);
  await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:timing.scheduledStartAt});
  const job=await queue.enqueue("place_call",{sessionId:session.id,taskId:session.checkOutTask.id,stage:"check_out",attemptNumber:1},{idempotencyKey:randomUUID(),runAt:timing.scheduledEndAt});
  const [changed]=sourceRecords([{...base,caregiver_schedules:[c1,c2]}]);
  await repository.upsertAthulyaSchedules(org,[changed]);
  const current=await repository.getAttendanceSession(session.id);
  assert.equal(current.sessionStatus,"cancelled");
  assert.equal(current.checkInStatus,"confirmed");
  assert.equal((await pool.query("SELECT dispatch_state FROM attendance_jobs WHERE id=$1",[job.id])).rows[0].dispatch_state,"cancelled");
  assert.equal(await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:"check_out",attemptNumber:1,scheduledAt:new Date()}),null);
  const listed=(await repository.listAthulyaSchedules(org)).find(s=>s.athulyaScheduleId===scheduleId);
  assert.equal(listed.caregivers.find(c=>c.id==="c1").timing.source,"unassigned");
  assert.equal(listed.caregivers.find(c=>c.id==="c2").timing.source,"caregiver_schedule");
  await repository.upsertAthulyaSchedules(org,[initial]);
  assert.equal((await repository.createAthulyaAttendanceSession(assignment)).session,null);
});


test("Athulya partial stages are independent and timing correction preserves confirmed attendance",{skip:!url},async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool);
  const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
  const org="athulya-partial-stages",date="2030-01-02";
  for(const missingStage of ["check_in","check_out"]){
    const scheduleId=randomUUID(),schedulePk=randomUUID();
    const caregiver={caregiver_schedule_id:123,caregiver_id:"c1",caregiver_name:"Synthetic caregiver",caregiver_phone:"+916000000001",status:"Pending",sc_start_time:missingStage==="check_in"?null:"08:00:00",sc_end_time:missingStage==="check_out"?null:"20:00:00"};
    const source={schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:date,start_time:"08:00:00",end_time:"20:00:00",schedule_status:"Pending",patient_id:"p",client_name:"Synthetic",caregiver_schedule_count:2,caregiver_schedules:[caregiver]};
    const [item]=sourceRecords([source]);
    await repository.upsertAthulyaSchedules(org,[item]);
    const timing=resolveCaregiverTiming(item,item.caregivers[0]);
    const input={organizationId:org,scheduleId,schedulePk,caregiverId:"c1",staff:{id:"c1",name:"Synthetic caregiver",phoneNumber:"+916000000001"},patient:{id:"p",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,sourceStatus:"pending",metadata:{athulyaScheduleDate:date}};
    const {session}=await repository.createAthulyaAttendanceSession(input);
    const validStage=missingStage==="check_in"?"check_out":"check_in";
    assert.equal(missingStage==="check_in"?session.scheduledStartAt:session.scheduledEndAt,null);
    assert.equal((missingStage==="check_in"?session.checkInTask:session.checkOutTask).status,"not_assigned");
    const row=(await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[session.id])).rows[0];
    assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,missingStage),false);
    assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,validStage),true);
    assert.equal(await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:missingStage,attemptNumber:1,scheduledAt:new Date()}),null);
    await repository.setStageStatus(session.id,validStage,"confirmed",{reportedAt:validStage==="check_in"?timing.scheduledStartAt:timing.scheduledEndAt});
    const [full]=sourceRecords([{...source,caregiver_schedules:[{...caregiver,sc_start_time:"08:00:00",sc_end_time:"20:00:00"}]}]);
    await repository.upsertAthulyaSchedules(org,[full]);
    const fullTiming=resolveCaregiverTiming(full,full.caregivers[0]);
    const corrected=await repository.createAthulyaAttendanceSession({...input,scheduledStartAt:fullTiming.scheduledStartAt,scheduledEndAt:fullTiming.scheduledEndAt});
    assert.equal(corrected.session.id,session.id);
    assert.equal(validStage==="check_in"?corrected.session.checkInStatus:corrected.session.checkOutStatus,"confirmed");
    const task=missingStage==="check_in"?corrected.session.checkInTask:corrected.session.checkOutTask;
    assert.equal(task.status,"scheduled");assert.equal(task.dispatchGeneration,1);
    assert.equal(await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:missingStage,attemptNumber:1,scheduledAt:new Date(),stageGeneration:0}),null);
    const attempt=await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:missingStage,attemptNumber:1,scheduledAt:new Date(),stageGeneration:1});
    assert.ok(attempt?.id);
  }
});

test("single caregiver mixed fallback stores original nulls and permits both resolved stages",{skip:!url},async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool);
  const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
  const org="athulya-single-stage-fallback",date="2030-01-02";
  for(const missing of ["check_in","check_out"]){
    const scheduleId=randomUUID(),schedulePk=randomUUID();
    const caregiver={caregiver_schedule_id:456,caregiver_id:"c1",caregiver_name:"Synthetic caregiver",caregiver_phone:"+916000000001",status:"Pending",sc_start_time:missing==="check_in"?null:"09:00:00",sc_end_time:missing==="check_out"?null:"19:00:00"};
    const [item]=sourceRecords([{schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:date,start_time:"08:00:00",end_time:"20:00:00",schedule_status:"Pending",patient_id:"p",client_name:"Synthetic",caregiver_schedule_count:1,caregiver_schedules:[caregiver]}]);
    await repository.upsertAthulyaSchedules(org,[item]);
    const timing=resolveCaregiverTiming(item,item.caregivers[0]);
    assert.equal(timing.source,"mixed");
    const stored=(await pool.query(`SELECT c.* FROM athulya_schedule_caregivers c JOIN athulya_schedules s ON s.id=c.schedule_id WHERE s.organization_id=$1 AND s.athulya_schedule_id=$2`,[org,scheduleId])).rows[0];
    assert.equal(stored.timing_source,"mixed");
    assert.equal(stored.raw_start_time,caregiver.sc_start_time);
    assert.equal(stored.raw_end_time,caregiver.sc_end_time);
    assert.ok(stored.effective_start_at && stored.effective_end_at);
    const {session}=await repository.createAthulyaAttendanceSession({organizationId:org,scheduleId,schedulePk,caregiverId:"c1",staff:{id:"c1",name:"Synthetic caregiver",phoneNumber:"+916000000001"},patient:{id:"p",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,sourceStatus:"pending",metadata:{athulyaScheduleDate:date}});
    assert.equal(session.checkInTask.status,"scheduled");
    assert.equal(session.checkOutTask.status,"scheduled");
    const row=(await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[session.id])).rows[0];
    assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,"check_in"),true);
    assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,"check_out"),true);
  }
});

test("complete source snapshot retires absent same-day duties, preserves history and does not touch other days",{skip:!url},async(t)=>{
 assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
 const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
 const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
 const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
 const org="snapshot-"+randomUUID(),date="2030-01-02",id=randomUUID(),pk=randomUUID();
 const caregiver={caregiver_id:"old",caregiver_name:"Synthetic old",caregiver_phone:"+916000000001",status:"Pending",sc_start_time:null,sc_end_time:null};
 const raw={schedule_id:id,schedule_pk:pk,schedule_date:date,start_time:"08:00:00",end_time:"20:00:00",schedule_status:"Pending",patient_id:"p",client_name:"Synthetic",caregiver_schedules:[caregiver]};
 const initial=sourceRecords([raw,{...raw,schedule_date:"2030-01-03"}]);
 await repository.upsertAthulyaSchedules(org,initial);
 const timing=resolveCaregiverTiming(initial[0],initial[0].caregivers[0]);
 const assignment={organizationId:org,scheduleId:id,schedulePk:pk,caregiverId:"old",staff:{id:"old",name:"Synthetic old",phoneNumber:"+916000000001"},patient:{id:"p",name:"Synthetic"},fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,metadata:{athulyaScheduleDate:date},sourceStatus:"pending",requireCurrentSource:true};
 const {session}=await repository.createAthulyaAttendanceSession(assignment);
 assert.ok(session);
 await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:timing.scheduledStartAt});
 const job=await queue.enqueue("place_call",{sessionId:session.id,taskId:session.checkOutTask.id,stage:"check_out",attemptNumber:1},{idempotencyKey:randomUUID(),runAt:timing.scheduledEndAt});
 const scope={fromDate:date,toDate:date,coverageFrom:date,observedAt:new Date(),reconcileMissing:true};
 await repository.upsertAthulyaSchedules(org,[],{...scope,reconcileMissing:false});
 assert.equal((await repository.listAthulyaSchedules(org,{fromDate:date,toDate:date})).length,1);
 const replacement=sourceRecords([{...raw,schedule_id:id+"-new",caregiver_schedules:[{...caregiver,caregiver_id:"new",caregiver_name:"Synthetic new"}]}]);
 await repository.upsertAthulyaSchedules(org,replacement,{...scope,observedAt:new Date(scope.observedAt.getTime()+1)});
 const listed=await repository.listAthulyaSchedules(org,{fromDate:date,toDate:date});
 assert.equal(listed.length,1);assert.equal(listed[0].caregivers[0].id,"new");
 assert.equal((await repository.listAthulyaSchedules(org,{fromDate:"2030-01-03",toDate:"2030-01-03"})).length,1);
 const closed=await repository.getAttendanceSession(session.id);
 assert.equal(closed.sessionStatus,"cancelled");assert.equal(closed.checkInStatus,"confirmed");
 assert.equal((await pool.query("SELECT dispatch_state FROM attendance_jobs WHERE id=$1",[job.id])).rows[0].dispatch_state,"cancelled");
 const row=(await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[session.id])).rows[0];
 assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,"check_out"),false);
 assert.equal((await repository.createAthulyaAttendanceSession(assignment)).session,null);
 assert.equal((await repository.listScheduledAthulyaCallItems(org,{date})).length,0);
 await assert.rejects(()=>repository.upsertAthulyaSchedules(org,initial,scope),/superseded/);
 await repository.upsertAthulyaSchedules(org,[],{...scope,observedAt:new Date(scope.observedAt.getTime()+2)});
 assert.equal((await repository.listAthulyaSchedules(org,{fromDate:date,toDate:date})).length,0);
 assert.equal((await repository.listAthulyaSchedules(org,{fromDate:"2030-01-03",toDate:"2030-01-03"})).length,1);
});

test("native source cancellation invalidates both queued and capacity-parked jobs",{skip:!url},async(t)=>{
 assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
 const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
 const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
 queue.nativePublisher={flush:async()=>({})};
 const session=await repository.createAttendanceSession({organizationId:"qa-native-source-"+randomUUID(),assignmentId:randomUUID(),callProvider:"sarvam",language:"en",employee:{name:"Synthetic",phoneNumber:"+916000000001"},patient:{name:"Synthetic"},fromNumber:"+918000000001",scheduledStartAt:new Date(Date.now()+3600000),scheduledEndAt:new Date(Date.now()+7200000)});
 const jobs=[];
 for(const stage of ["check_in","check_out"]){
   const job=await queue.enqueue("place_call",{sessionId:session.id,stage,attemptNumber:1},{idempotencyKey:randomUUID(),runAt:new Date(Date.now()+3600000)});
   const {generation}=(await pool.query("SELECT generation FROM attendance_native_task_outbox WHERE job_id=$1",[job.id])).rows[0];
   jobs.push({id:job.id,generation});
 }
 await queue.transaction(client=>client.query("UPDATE attendance_jobs SET native_wait_provider='synthetic-parked' WHERE id=$1",[jobs[1].id]));
 const previous=process.env.NATIVE_TASKS_ENABLED;
 try{
   process.env.NATIVE_TASKS_ENABLED="true";
   await queue.transaction(client=>repository.stopAthulyaPendingJobs([session.id],client));
 }finally{if(previous===undefined)delete process.env.NATIVE_TASKS_ENABLED;else process.env.NATIVE_TASKS_ENABLED=previous;}
 for(const job of jobs){
   assert.equal(await queue.nativeDeliveryState(job.id,job.generation),null);
   const row=(await pool.query("SELECT status,dispatch_state,native_wait_provider FROM attendance_jobs WHERE id=$1",[job.id])).rows[0];
   assert.deepEqual(row,{status:"done",dispatch_state:"cancelled",native_wait_provider:null});
   assert.equal(await queue.claim("obsolete",{jobId:job.id,generation:job.generation}),null);
 }
});

for (const checkInStatus of ["confirmed","review"]) test("single-caregiver overnight checkout recovers once after premature completion: "+checkInStatus, {skip:!url}, async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  // Exercise the original legacy case and the Dev native path without any
  // external Cloud Tasks calls. Only the disposable test database is touched.
  const native=checkInStatus==="review";
  if(native){
    const previous=process.env.NATIVE_TASKS_ENABLED;
    process.env.NATIVE_TASKS_ENABLED="true";
    t.after(()=>{if(previous===undefined)delete process.env.NATIVE_TASKS_ENABLED;else process.env.NATIVE_TASKS_ENABLED=previous;});
    t.mock.method(require("../src/infrastructure/queue/native-task-publisher"),"createNativeTaskPublisher",()=>({flush:async()=>({})}));
  }
  const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
  const {sourceRecords,resolveCaregiverTiming,localDateInTimeZone}=require("../src/infrastructure/integrations/athulya-platform");
  const org="overnight-recovery-"+randomUUID(),scheduleId=randomUUID(),schedulePk=randomUUID();
  const start=new Date(Math.floor((Date.now()-3600000)/1000)*1000);
  const end=new Date(start.getTime()+86400000),date=localDateInTimeZone(start);
  const caregiver={caregiver_id:"c1",caregiver_name:"Synthetic",caregiver_phone:"+916000000001",status:"Pending"};
  const raw={schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:date,
    start_time:start.toISOString(),end_time:end.toISOString(),schedule_status:"Pending",
    patient_id:"p1",client_name:"Synthetic patient",caregiver_schedules:[caregiver]};
  const [initial]=sourceRecords([raw]);
  const timing=resolveCaregiverTiming(initial,initial.caregivers[0]);
  assert.equal(timing.source,"patient_schedule");
  await repository.upsertAthulyaSchedules(org,[initial]);
  const {session}=await repository.createAthulyaAttendanceSession({
    organizationId:org,scheduleId,schedulePk,caregiverId:"c1",staff:{id:"c1",name:"Synthetic",phoneNumber:"+916000000001"},
    patient:{id:"p1",name:"Synthetic patient"},fromNumber:"+918000000001",language:"en",
    scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,
    metadata:{athulyaScheduleDate:date},sourceStatus:"pending"});
  const checkInContext=checkInStatus==="confirmed"?{reportedAt:timing.scheduledStartAt}:{reason:"sarvam_result_stage_mismatch"};
  await repository.setStageStatus(session.id,"check_in",checkInStatus,checkInContext);
  const old=await queue.enqueue("place_call",{sessionId:session.id,taskId:session.checkOutTask.id,stage:"check_out",attemptNumber:1,callTargetRole:"employee"},
    {idempotencyKey:`call:${session.id}:check_out:employee:1`,runAt:end});
  // Same caregiver, same recurring source ID, different duty date, exactly
  // the same boundary instant as the previous duty's checkout.
  const nextDate=localDateInTimeZone(end),nextEnd=new Date(end.getTime()+12*3600000);
  const [nextItem]=sourceRecords([{...raw,schedule_date:nextDate,start_time:end.toISOString(),end_time:nextEnd.toISOString()}]);
  await repository.upsertAthulyaSchedules(org,[nextItem]);
  const nextTiming=resolveCaregiverTiming(nextItem,nextItem.caregivers[0]);
  assert.equal(nextTiming.scheduledStartAt,timing.scheduledEndAt);
  const {session:next}=await repository.createAthulyaAttendanceSession({
    organizationId:org,scheduleId,schedulePk,caregiverId:"c1",staff:{id:"c1",name:"Synthetic",phoneNumber:"+916000000001"},
    patient:{id:"p1",name:"Synthetic patient"},fromNumber:"+918000000001",language:"en",
    scheduledStartAt:nextTiming.scheduledStartAt,scheduledEndAt:nextTiming.scheduledEndAt,
    metadata:{athulyaScheduleDate:nextDate},sourceStatus:"pending"});
  assert.notEqual(next.id,session.id);
  const nextJob=await queue.enqueue("place_call",{sessionId:next.id,taskId:next.checkInTask.id,stage:"check_in",attemptNumber:1,callTargetRole:"employee"},
    {idempotencyKey:`call:${next.id}:check_in:employee:1`,runAt:end});
  if(!native){
    await repository.cancelActiveAthulyaAttendanceSessions({organizationId:org,scheduleId,schedulePk,scheduleDate:date,sourceStatus:"completed"});
    assert.equal((await repository.getAttendanceSession(session.id)).sessionStatus,"cancelled");
  }
  const [completed]=sourceRecords([{...raw,schedule_status:"Completed",caregiver_schedules:[{...caregiver,status:"Completed"}]}]);
  await repository.upsertAthulyaSchedules(org,[completed]);
  await repository.upsertAthulyaSchedules(org,[completed]);
  const current=await repository.getAttendanceSession(session.id);
  assert.equal(current.sessionStatus,"active");
  assert.equal(current.checkInStatus,checkInStatus);
  assert.equal(current.activeContext.checkIn.reportedAt,checkInContext.reportedAt);
  if(native) assert.equal(current.activeContext.checkIn.reason,"sarvam_result_stage_mismatch");
  assert.equal(current.checkOutStatus,"scheduled");
  assert.equal(current.checkOutTask.dispatchGeneration,1);
  const jobs=(await pool.query("SELECT * FROM attendance_jobs WHERE payload->>'sessionId'=$1 AND job_type='place_call'",[session.id])).rows;
  assert.equal(jobs.length,2);
  assert.equal(jobs.find(j=>j.id===old.id).dispatch_state,"cancelled");
  const queued=jobs.filter(j=>j.status==="queued");
  assert.equal(queued.length,1);
  assert.equal(queued[0].payload.stageGeneration,1);
  assert.equal(new Date(queued[0].run_at).toISOString(),timing.scheduledEndAt);
  if(native){
    const outbox=(await pool.query("SELECT state,run_at FROM attendance_native_task_outbox WHERE job_id=$1",[queued[0].id])).rows[0];
    assert.equal(outbox.state,"pending");
    assert.equal(new Date(outbox.run_at).toISOString(),timing.scheduledEndAt);
    assert.equal((await pool.query("SELECT 1 FROM attendance_native_task_outbox WHERE job_id=$1",[old.id])).rowCount,0);
    assert.equal((await pool.query("SELECT 1 FROM attendance_native_task_outbox WHERE job_id=$1",[nextJob.id])).rowCount,1);
  }else{
    const outbox=(await pool.query("SELECT action,run_at FROM attendance_schedule_outbox WHERE job_id=$1",[queued[0].id])).rows[0];
    assert.equal(outbox.action,"upsert");
    assert.equal(new Date(outbox.run_at).toISOString(),timing.scheduledEndAt);
  }
  assert.equal((await pool.query("SELECT status FROM attendance_jobs WHERE id=$1",[nextJob.id])).rows[0].status,"queued");
  const nextRow=(await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[next.id])).rows[0];
  assert.equal(await repository.athulyaSessionTimingCurrent(nextRow,pool,"check_in"),true);
  const row=(await pool.query("SELECT * FROM attendance_sessions WHERE id=$1",[session.id])).rows[0];
  assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,"check_in"),false);
  assert.equal(await repository.athulyaSessionTimingCurrent(row,pool,"check_out"),true);
  let pendingCheckoutJobId=queued[0].id;
  if(native){
    // Simulate the already-dispatched legacy rejection against the disposable
    // database. No actual provider request or Cloud Tasks publication occurs.
    await pool.query("UPDATE attendance_jobs SET status='done',dispatch_state='consumed',completed_at=NOW() WHERE id=$1",[queued[0].id]);
    const first=await repository.createCallAttempt({organizationId:org,sessionId:session.id,stage:"check_out",
      attemptNumber:1,stageGeneration:1,scheduledAt:end,recoveringDispatch:true});
    assert.ok(first?.id);
    await repository.markCallPlacementFailed(first.id,"Recipient is not allowlisted for Dev mock-call testing");
    await repository.setStageStatus(session.id,"check_out","review",{reason:"dev_recipient_not_allowlisted",callAttemptId:first.id});
    const clock=t.mock.method(Date,"now",()=>end.getTime()+1000);
    try{
      const listing=await repository.listScheduledAthulyaCallItems(org,{date:nextDate});
      const item=listing.find(item=>item.taskId===session.checkOutTask.id);
      assert.equal(item.latestAllowlistRejected,true);
      assert.equal(item.recoveredCheckoutRetry,true);
      await repository.markCallPlacementFailed(first.id,"network timeout");
      const [blocked]=await repository.inspectAttendanceTaskRetries(org,[session.checkOutTask.id]);
      assert.equal(blocked.reason,"placement_reconciliation_required");
      assert.equal((await repository.listScheduledAthulyaCallItems(org,{date:nextDate})).find(item=>item.taskId===session.checkOutTask.id).recoveredCheckoutRetry,false);
      await repository.markCallPlacementFailed(first.id,"Recipient is not allowlisted for Dev mock-call testing");
      await queue.transaction(async client=>{
        const [eligible]=await repository.inspectAttendanceTaskRetries(org,[session.checkOutTask.id],client);
        assert.equal(eligible.eligible,true);
        assert.equal(eligible.nextAttemptNumber,2);
        assert.equal(eligible.dispatchGeneration,1);
        const retry=await repository.createAttendanceTaskRetry({organizationId:org,taskId:eligible.taskId,
          sessionId:eligible.sessionId,stage:eligible.stage,attemptNumber:eligible.nextAttemptNumber,actorId:"synthetic-admin",client});
        const job=await queue.enqueue("place_call",{sessionId:session.id,taskId:eligible.taskId,stage:"check_out",
          attemptNumber:retry.attemptNumber,callTargetRole:"employee",technicalFailureRetry:true,stageGeneration:eligible.dispatchGeneration},
          {idempotencyKey:randomUUID(),client});
        pendingCheckoutJobId=job.id;
      });
      assert.equal((await repository.getCallAttempt(first.id)).status,"placement_failed");
      const recovered=await repository.getAttendanceSession(session.id);
      assert.equal(recovered.checkInStatus,"review");
      assert.equal(recovered.activeContext.checkIn.reason,"sarvam_result_stage_mismatch");
      assert.equal(recovered.checkOutStatus,"retry");
      assert.equal((await pool.query("SELECT state FROM attendance_native_task_outbox WHERE job_id=$1",[pendingCheckoutJobId])).rows[0].state,"pending");
      const [duplicate]=await repository.inspectAttendanceTaskRetries(org,[session.checkOutTask.id]);
      assert.equal(duplicate.reason,"retry_already_pending");
    }finally{clock.mock.restore();}
  }
  const [cancelled]=sourceRecords([{...raw,schedule_status:"Cancelled"}]);
  await repository.upsertAthulyaSchedules(org,[cancelled]);
  assert.equal((await repository.getAttendanceSession(session.id)).sessionStatus,"cancelled");
  assert.equal((await pool.query("SELECT dispatch_state FROM attendance_jobs WHERE id=$1",[pendingCheckoutJobId])).rows[0].dispatch_state,"cancelled");
  await repository.upsertAthulyaSchedules(org,[completed]);
  assert.equal((await repository.getAttendanceSession(session.id)).sessionStatus,"cancelled");
  assert.equal((await pool.query("SELECT status FROM attendance_jobs WHERE id=$1",[nextJob.id])).rows[0].status,"queued");
});


test("overlap attendance includes the original verified occurrence after its source end extends", {skip:!url},async(t)=>{
 assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
 const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
 const repository=new PostgresRepository(pool);
 const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
 const org="continuing-duty-"+randomUUID(),scheduleId=randomUUID(),schedulePk=randomUUID(),date="2030-01-02";
 const raw={schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:date,start_time:"08:00",end_time:"20:00",
  schedule_status:"Pending",patient_id:"p1",client_name:"Synthetic patient",
  caregiver_schedules:[{caregiver_id:"c1",caregiver_name:"Synthetic",caregiver_phone:"+916000000001",status:"Pending"}]};
 const [initial]=sourceRecords([raw]);
 const timing=resolveCaregiverTiming(initial,initial.caregivers[0]);
 await repository.upsertAthulyaSchedules(org,[initial]);
 const {session}=await repository.createAthulyaAttendanceSession({organizationId:org,scheduleId,schedulePk,caregiverId:"c1",
  staff:{id:"c1",name:"Synthetic",phoneNumber:"+916000000001"},patient:{id:"p1",name:"Synthetic patient"},
  fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,
  metadata:{athulyaScheduleDate:date},sourceStatus:"pending"});
 await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:timing.scheduledStartAt});
 const [extended]=sourceRecords([{...raw,check_out_date:"2030-01-05"}]);
 await repository.upsertAthulyaSchedules(org,[extended]);
 const rows=await repository.listAttendanceSessions(org,{dateMode:"overlap",fromDate:"2030-01-04",toDate:"2030-01-04"});
 assert.equal(rows.length,1);
 assert.equal(rows[0].sessionId,session.id);
 assert.equal(rows[0].checkIn.status,"confirmed");
 assert.equal(rows[0].checkIn.reportedAt,timing.scheduledStartAt);
 assert.equal((await repository.listAttendanceSessions(org,{dateMode:"stage",fromDate:"2030-01-04",toDate:"2030-01-04"})).length,0);
 assert.equal((await repository.listAttendanceSessions(org,{dateMode:"overlap",fromDate:"2030-01-06",toDate:"2030-01-06"})).length,0);
});


test("overlap attendance returns all caregivers of a visible overnight group without carrying unrelated duties", {skip:!url}, async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool);
  const {sourceRecords,resolveCaregiverTiming}=require("../src/infrastructure/integrations/athulya-platform");
  const org="overnight-group-"+randomUUID(), scheduleId=randomUUID(), schedulePk=randomUUID(), date="2030-01-02";
  const raw={schedule_id:scheduleId,schedule_pk:schedulePk,schedule_date:date,start_time:"08:00",end_time:"20:00",
    schedule_status:"Pending",patient_id:"p1",client_name:"Synthetic patient",caregiver_schedule_count:3,
    caregiver_schedules:[
      {caregiver_id:"day",caregiver_schedule_id:"day1",caregiver_name:"Day caregiver",caregiver_phone:"+916000000001",status:"Pending",sc_start_time:"08:00",sc_end_time:"20:00"},
      {caregiver_id:"night1",caregiver_schedule_id:"night1",caregiver_name:"Night caregiver 1",caregiver_phone:"+916000000002",status:"Pending",sc_start_time:"20:00",sc_end_time:"08:00"},
      {caregiver_id:"night2",caregiver_schedule_id:"night2",caregiver_name:"Night caregiver 2",caregiver_phone:"+916000000003",status:"Pending",sc_start_time:"20:00",sc_end_time:"08:00"}
    ]};
  const [item]=sourceRecords([raw]);
  await repository.upsertAthulyaSchedules(org,[item]);
  const sessions=[];
  for(const c of item.caregivers){
    const timing=resolveCaregiverTiming(item,c);
    const {session}=await repository.createAthulyaAttendanceSession({organizationId:org,scheduleId,schedulePk,caregiverId:c.id,
      staff:{id:c.id,name:c.name,phoneNumber:c.phone},patient:{id:"p1",name:"Synthetic patient"},
      fromNumber:"+918000000001",language:"en",scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,
      metadata:{athulyaScheduleDate:date},sourceStatus:"pending"});
    sessions.push(session);
    await repository.setStageStatus(session.id,"check_in","confirmed",{reportedAt:timing.scheduledStartAt});
    if(c.id==="day") await repository.setStageStatus(session.id,"check_out","confirmed",{reportedAt:timing.scheduledEndAt});
  }
  // Legacy attendance rows without explicit duty date must still match the same occurrence.
  await pool.query("UPDATE attendance_sessions SET assignment_metadata=assignment_metadata-'athulyaScheduleDate' WHERE id=$1",[sessions[0].id]);
  const [unrelated]=sourceRecords([{...raw,schedule_id:randomUUID(),schedule_pk:randomUUID(),caregiver_schedule_count:1,caregiver_schedules:[raw.caregiver_schedules[0]]}]);
  await repository.upsertAthulyaSchedules(org,[unrelated]);
  const otherTiming=resolveCaregiverTiming(unrelated,unrelated.caregivers[0]);
  const {session:other}=await repository.createAthulyaAttendanceSession({organizationId:org,scheduleId:unrelated.source.schedule_id,schedulePk:unrelated.source.schedule_pk,caregiverId:"day",
    staff:{id:"day",name:"Day caregiver",phoneNumber:"+916000000001"},patient:{id:"p1",name:"Synthetic patient"},
    fromNumber:"+918000000001",language:"en",scheduledStartAt:otherTiming.scheduledStartAt,scheduledEndAt:otherTiming.scheduledEndAt,
    metadata:{athulyaScheduleDate:date},sourceStatus:"pending"});
  const first=await repository.listAttendanceSessions(org,{dateMode:"overlap",fromDate:date,toDate:date});
  const next=await repository.listAttendanceSessions(org,{dateMode:"overlap",fromDate:"2030-01-03",toDate:"2030-01-03"});
  assert.ok(first.some(r=>r.sessionId===other.id));
  assert.deepEqual(next.map(r=>r.sessionId).sort(),sessions.map(r=>r.id).sort());
  const day=next.find(r=>r.sessionId===sessions[0].id);
  assert.equal(day.checkIn.status,"confirmed");
  assert.equal(day.checkOut.status,"confirmed");
  assert.equal(day.checkIn.reportedAt,first.find(r=>r.sessionId===day.sessionId).checkIn.reportedAt);
  const stages=await repository.listAttendanceSessions(org,{dateMode:"stage",fromDate:"2030-01-03",toDate:"2030-01-03"});
  assert.deepEqual(stages.map(r=>r.sessionId).sort(),sessions.slice(1).map(r=>r.id).sort());
  assert.equal((await repository.listAttendanceSessions(org,{dateMode:"overlap",fromDate:"2030-01-04",toDate:"2030-01-04"})).length,0);
});


test("native followup repair creates a single fenced intent and skips existing or stale work", {skip: !url}, async(t)=>{
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});t.after(()=>pool.end());
  const repository=new PostgresRepository(pool),queue=new PostgresJobQueue(pool);
  queue.nativePublisher={flush:async()=>({})};
  const {createNativeFollowupRecovery}=require("../src/infrastructure/queue/native-followup-recovery");
  const {createNativeFollowupHandler}=require("../src/workers/native-followup-handler");
  const env={ENVIRONMENT:"dev",NATIVE_TASKS_ENABLED:"true",GOOGLE_CLOUD_PROJECT:"chief-voice-515315",DEV_OUTBOX_LISTENER_ENABLED:"true"};
  const recovery=createNativeFollowupRecovery({pool,env});
  const handler=createNativeFollowupHandler({repository,queue,env});
  const session=await repository.createAttendanceSession({
    organizationId:"native-followup-test",assignmentId:randomUUID(),callProvider:"sarvam",language:"en",
    employee:{name:"Synthetic",phoneNumber:"+916000000002"},patient:{name:"Synthetic"},
    fromNumber:"+918000000001",scheduledStartAt:new Date(Date.now()-60000),scheduledEndAt:new Date(Date.now()+60000),
  });
  const {rows:[task]}=await pool.query("SELECT id FROM attendance_stage_tasks WHERE assignment_session_id=$1 AND stage='check_in'",[session.id]);
  await repository.setStageStatus(session.id,"check_in","follow_up",{reason:"employee_requested_callback",nextCallAt:new Date(Date.now()-120000).toISOString()});
  await pool.query("UPDATE attendance_stage_tasks SET updated_at=NOW()-INTERVAL '2 minutes' WHERE id=$1",[task.id]);
  assert.equal(await recovery.recover(50,task.id),1);
  assert.equal(await recovery.recover(50,task.id),0);
  assert.equal(await recovery.nextDelay(task.id),null);
  const {rows:[repair]}=await pool.query("SELECT * FROM attendance_jobs WHERE job_type='recover_native_followup' AND payload->>'taskId'=$1",[task.id]);
  assert.ok((await pool.query("SELECT 1 FROM attendance_native_task_outbox WHERE job_id=$1",[repair.id])).rowCount);
  await handler(repair.payload);
  const jobs=()=>pool.query("SELECT * FROM attendance_jobs WHERE job_type='place_call' AND payload->>'sessionId'=$1",[session.id]);
  assert.equal((await jobs()).rowCount,1);
  await handler(repair.payload);
  assert.equal((await jobs()).rowCount,1);
  await repository.setStageStatus(session.id,"check_in","confirmed",{});
  await handler(repair.payload);
  assert.equal((await jobs()).rowCount,1);
});

test("native dispatch fences expired owners and quarantines ambiguous placement", {skip: !url}, async (t) => {
  assert.equal(new URL(url).pathname,"/attendance_dispatch_test");
  const pool=new Pool({connectionString:url,max:4});
  t.after(()=>pool.end());
  const queue=new PostgresJobQueue(pool);
  queue.nativePublisher={flush:async()=>({})};
  const {createNativeLeaseRecovery}=require("../src/infrastructure/queue/native-lease-recovery");
  const recovery=createNativeLeaseRecovery({pool,env:{ENVIRONMENT:"dev",NATIVE_TASKS_ENABLED:"true",
    DEV_OUTBOX_LISTENER_ENABLED:"true",GOOGLE_CLOUD_PROJECT:"chief-voice-515315",MAX_CONCURRENT_CALLS:"4"},
    logger:{error:()=>{}}});
  async function makeJob() {
    const job=await queue.enqueue("place_call",{sessionId:randomUUID(),stage:"check_in",attemptNumber:1},{idempotencyKey:randomUUID()});
    const {generation}=(await pool.query("SELECT generation FROM attendance_native_task_outbox WHERE job_id=$1",[job.id])).rows[0];
    return {job,generation};
  }
  const {job,generation}=await makeJob();
  assert.ok(await queue.claim("old-worker",{jobId:job.id,generation}));
  assert.equal(await queue.beginCallDispatch(job.id,"old-worker"),"dispatch");
  await pool.query("UPDATE attendance_jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",[job.id]);
  assert.equal((await queue.claimCallDispatch(job.id,"stale-dispatch","old-worker")).state,"unavailable");
  const fresh=await queue.claim("new-worker",{jobId:job.id,generation});
  assert.ok(fresh);
  assert.equal((await queue.claimCallDispatch(job.id,"stale-dispatch","old-worker")).state,"unavailable");
  assert.equal((await queue.claimCallDispatch(job.id,"fresh-dispatch","new-worker")).state,"claimed");
  await pool.query("UPDATE attendance_jobs SET lease_until=NOW()-INTERVAL '1 second',dispatch_lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",[job.id]);
  assert.equal(await queue.claim("duplicate",{jobId:job.id,generation}),null);
  assert.equal((await queue.claimCallDispatch(job.id,"duplicate-dispatch","new-worker")).state,"unavailable");
  await recovery.recover();
  const recovered=(await pool.query("SELECT status,dispatch_state,dispatch_owner,last_error FROM attendance_jobs WHERE id=$1",[job.id])).rows[0];
  assert.deepEqual(recovered,{status:"dead",dispatch_state:"legacy_unverified",dispatch_owner:null,last_error:"native_dispatch_reconciliation_required"});
  assert.equal(await queue.nativeDeliveryState(job.id,generation),null);
  const failed=await makeJob();
  const active=await queue.claim("error-worker",{jobId:failed.job.id,generation:failed.generation});
  assert.equal(await queue.beginCallDispatch(active.id,"error-worker"),"dispatch");
  assert.equal((await queue.claimCallDispatch(active.id,"error-dispatch","error-worker")).state,"claimed");
  await queue.fail(active,"error-worker",Error("unknown external placement outcome"));
  const state=(await pool.query("SELECT status,dispatch_state,last_error FROM attendance_jobs WHERE id=$1",[active.id])).rows[0];
  assert.deepEqual(state,{status:"dead",dispatch_state:"legacy_unverified",last_error:"native_dispatch_reconciliation_required"});
  assert.equal(await queue.nativeDeliveryState(active.id,failed.generation),null);
});
