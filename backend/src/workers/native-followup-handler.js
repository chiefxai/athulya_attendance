"use strict";
const {retryCountForStage}=require("../domain/attendance/retry-policy");
const {currentNativeFollowup,assertDevFollowup}=require("../infrastructure/queue/native-followup-recovery");

function createNativeFollowupHandler({repository,queue,callRetry={},env=process.env,readCurrent=currentNativeFollowup}) {
  return async function recoverNativeFollowup({taskId,recoveryKey}={}) {
    assertDevFollowup(env);
    if(!queue.nativePublisher)throw new Error("Native followup repair requires a native queue");
    if(typeof taskId!=="string" || typeof recoveryKey!=="string" || !recoveryKey.startsWith("native-followup:"+taskId+":"))return;
    return queue.transaction(async client=>{
      const due=await readCurrent(client,taskId,recoveryKey);
      if(!due)return;
      const sessionId=due.session_id,stage=due.stage,role=due.role;
      const enqueueEvaluation=()=>queue.enqueue("evaluate_session",{sessionId,stage},{
        idempotencyKey:due.evaluation_key,client});
      if(due.status==="not_answered"){await enqueueEvaluation();return;}
      const reason=due.context?.reason;
      const noAnswerCount=due.last_status==="scheduled"?Number(due.last_no_answer_before)||0:
        retryCountForStage({reason,lastAttemptStatus:due.last_status,lastNoAnswerBefore:due.last_no_answer_before});
      const settings=(await client.query("SELECT settings FROM organization_call_settings WHERE organization_id=$1",[due.organization_id])).rows[0]?.settings||{};
      const retryLimit=settings.callRetry?.maxConsecutiveNoAnswer ||
        (role==="care_manager" && Number(due.context?.careManagerMaxAttempts)) ||
        callRetry.maxConsecutiveNoAnswer || 3;
      if(role==="care_manager" && noAnswerCount>=retryLimit){
        await repository.setStageStatus(sessionId,stage,"unresolved",{
          reason:"care_manager_retry_limit_reached",careManagerAttemptNumber:noAnswerCount,careManagerMaxAttempts:retryLimit},client);
        return;
      }
      if(role!=="care_manager" && reason!=="employee_requested_callback" && noAnswerCount>=retryLimit){
        await repository.setStageStatus(sessionId,stage,"not_answered",{
          reason:"consecutive_no_answer_limit_reached",consecutiveNoAnswer:noAnswerCount},client);
        await enqueueEvaluation();return;
      }
      const attemptNumber=Number(due.next_number);
      if(!Number.isSafeInteger(attemptNumber)||attemptNumber<1)throw Error("Invalid recovered attempt number");
      // Match the original producer's key, including the distinct manager
      // callback key. Never advance numbering based on queue attempts.
      const suffix=role==="care_manager" && reason==="care_manager_requested_callback"?"callback:"+attemptNumber:attemptNumber;
      await queue.enqueue("place_call",{
        sessionId,taskId:due.task_id,stage,attemptNumber,callTargetRole:role,
        stageGeneration:Number(due.dispatch_generation),consecutiveNoAnswer:noAnswerCount,
        technicalFailureRetry:reason==="chiefvoice_call_failed_retry",
      },{idempotencyKey:"call:"+sessionId+":"+stage+":"+role+":"+suffix,runAt:new Date(due.due_at),client});
    });
  };
}
module.exports={createNativeFollowupHandler};
