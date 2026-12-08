"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeTaskPublisher } = require("../src/infrastructure/queue/native-task-publisher");
const env = {NATIVE_TASKS_ENABLED:"true",GOOGLE_CLOUD_PROJECT:"qa",NATIVE_TASK_WORKER_ORIGIN:"https://worker.run.app",CALL_TASK_INVOKER_SERVICE_ACCOUNT:"worker@qa.iam.gserviceaccount.com",CALL_TASK_SHARED_SECRET:"x".repeat(32),NATIVE_TASK_CALL_QUEUE:"calls",NATIVE_TASK_JOB_QUEUE:"jobs",NATIVE_TASK_VERIFY_QUEUE:"verify"};
test("disabled by default, even without cloud configuration",()=>assert.equal(createNativeTaskPublisher({env:{}}),null));
test("scheduled delivery uses deterministic names, authenticated identity and no caller payload",async()=>{
 const tasks=[];
 const client={queuePath:(...p)=>p.join("/"),taskPath:(...p)=>p.join("/"),createTask:async x=>tasks.push(x)};
 const publisher=createNativeTaskPublisher({pool:{},client,env});
 const row={job_id:"job",generation:"gen",job_type:"place_call",run_at:new Date(Date.now()+60000)};
 await publisher.publishOne(row);await publisher.publishOne(row);
 assert.equal(tasks[0].task.name,tasks[1].task.name);
 assert.equal(tasks[0].parent,"qa/asia-south1/calls");
 assert.equal(tasks[0].task.scheduleTime.seconds,Math.ceil(new Date(row.run_at).getTime()/1000));
 assert.equal(tasks[0].task.httpRequest.oidcToken.audience,"https://worker.run.app");
 assert.deepEqual(JSON.parse(Buffer.from(tasks[0].task.httpRequest.body,"base64").toString()),{jobId:"job",generation:"gen"});
 await publisher.publishOne({...row,generation:"next",job_type:"sync_athulya_schedules"});
 assert.notEqual(tasks[0].task.name,tasks[2].task.name);assert.equal(tasks[2].parent,"qa/asia-south1/jobs");
});
test("ALREADY_EXISTS is an idempotent successful publication",async()=>{
 const client={queuePath:()=> "queue",taskPath:()=> "task",createTask:async()=>{throw Object.assign(new Error("exists"),{code:6});}};
 await createNativeTaskPublisher({pool:{},client,env}).publishOne({job_id:"job",generation:"gen",job_type:"verify_call",run_at:new Date()});
});
test("future tasks outside the publication horizon are rejected",async()=>{
 const client={queuePath:()=> "queue",taskPath:()=> "task",createTask:async()=>assert.fail("must not create")};
 await assert.rejects(createNativeTaskPublisher({pool:{},client,env}).publishOne({job_id:"job",generation:"gen",job_type:"place_call",run_at:new Date(Date.now()+31*86400000)}),/horizon/);
});
