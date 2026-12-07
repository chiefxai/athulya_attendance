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
    assert.equal((await queue.claimCallDispatch(job.id,owner)).state,"claimed");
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
