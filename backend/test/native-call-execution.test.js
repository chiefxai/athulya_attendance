"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {runNativeCall}=require("../src/workers/native-call-execution");
test("capacity denial parks same durable job without consuming its dispatch",async()=>{
 let deferred=0;
 const job={id:"job"},queue={
  beginCallDispatch:async()=> "dispatch",
  claimCallDispatch:async()=>({state:"claimed",payload:{sessionId:"stored"}}),
  finishCallDispatch:async()=>assert.fail("must not consume"),
  deferNativeCall:async(j,w,o,options)=>{assert.equal(j,job);assert.equal(w,"worker");assert.ok(o);assert.equal(options.waitForCapacity,true);assert.equal(options.maxConcurrentCalls,4);deferred++;}
 };
 const result=await runNativeCall({queue,job,workerId:"worker",placeCallHandler:async p=>{assert.equal(p.sessionId,"stored");throw Object.assign(new Error("full"),{safeToRetry:true,status:429,waitForCapacity:true,maxConcurrentCalls:4});}});
 assert.equal(result,"deferred");assert.equal(deferred,1);
});
test("uncertain acceptance consumes dispatch and does not schedule another dial",async()=>{
 let consumed=false;
 const queue={beginCallDispatch:async()=> "dispatch",claimCallDispatch:async()=>({state:"claimed",payload:{}}),finishCallDispatch:async(i,o,c)=>{consumed=c;}};
 assert.equal(await runNativeCall({queue,job:{id:"j"},workerId:"w",placeCallHandler:async()=>{throw Object.assign(new Error("ambiguous"),{safeToRetry:false});}}),"complete");
 assert.equal(consumed,true);
});
