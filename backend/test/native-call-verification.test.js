"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createNativeCallVerification}=require("../src/workers/native-call-verification");
test("confirmed matching provider end releases capacity transactionally",async()=>{
 let verified=0;
 const repository={getCallAttempt:async()=>({id:"a",provider:"sarvam",providerCallId:"provider-id",scheduledAt:new Date()}),verifyNativeCallEnd:async(input,client)=>{assert.equal(input.providerCallId,"provider-id");assert.equal(client,"tx");verified++;}};
 const queue={transaction:fn=>fn("tx"),enqueue:()=>assert.fail("no retry")};
 await createNativeCallVerification({repository,queue,provider:{getAttemptStatus:async()=>({endedAt:new Date().toISOString()})}})({callAttemptId:"a"});
 assert.equal(verified,1);
});
test("missing provider record does not free capacity",async()=>{
 let retry=0;
 const repository={getCallAttempt:async()=>({id:"a",provider:"sarvam",providerCallId:"p",scheduledAt:new Date()}),verifyNativeCallEnd:()=>assert.fail("cannot release uncertain call")};
 const queue={enqueue:async(type,payload,options)=>{assert.equal(type,"verify_call");assert.equal(payload.check,1);assert.equal(options.idempotencyKey,"verify-call:a:1");retry++;}};
 await createNativeCallVerification({repository,queue,provider:{getAttemptStatus:async()=>null}})({callAttemptId:"a"});
 assert.equal(retry,1);
});
