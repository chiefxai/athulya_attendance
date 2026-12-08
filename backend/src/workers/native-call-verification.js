"use strict";
function createNativeCallVerification({repository,queue,provider}) {
  return async function verifyCall({callAttemptId,check=0}) {
    const attempt=await repository.getCallAttempt(callAttemptId);
    if (!attempt || attempt.provider!=="sarvam" || attempt.endedAt) return;
    if (attempt.providerCallId && provider.getAttemptStatus) {
      try {
        const status=await provider.getAttemptStatus(attempt.providerCallId,attempt.scheduledAt);
        if (status?.endedAt) {
          await queue.transaction(client=>repository.verifyNativeCallEnd({attemptId:attempt.id,providerCallId:attempt.providerCallId,endedAt:status.endedAt},client));
          return;
        }
      } catch (error) {
        console.warn("[native-verification] provider lookup unavailable",{code:String(error.code || error.status || "lookup_failed").slice(0,80)});
      }
    }
    const delays=[5,15,30];
    if (Number.isInteger(check) && check>=0 && check<delays.length) {
      const next=check+1;
      await queue.enqueue("verify_call",{callAttemptId,check:next},{idempotencyKey:"verify-call:"+callAttemptId+":"+next,runAt:new Date(Date.now()+delays[check]*60000)});
      return;
    }
    await queue.transaction(client=>repository.expireStaleSarvamCalls({olderThanMinutes:1,limit:1,callAttemptId,client}));
    console.warn("[native-verification] manual reconciliation required",{callAttemptId});
    // Deliberately retain the slot: absence of an analytics row is not evidence
    // that an accepted or ambiguous call has ended.
  };
}
module.exports={createNativeCallVerification};
