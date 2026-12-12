"use strict";

const { mapChiefVoiceAttendanceResult } = require("../../infrastructure/integrations/chiefvoice-webhook");
const { isNoAnswerFailureCode } = require("./call-failure");

function hasExplicitNoCallerSpeech(transcript) {
  const text = String(transcript || "").trim();
  if (!text) return false;
  // Voicemail can be transcribed as a caller/user turn. These explicit
  // automated prompts override Sarvam's speaker label.
  const automatedAnswer = /(?:\b(?:live voicemail|voicemail|voice\s*mail|mailbox|automated (?:call )?screening|screening (?:assistant|prompt)|recorded greeting|leave (?:me )?a message|leave your message|record your message|after the (?:tone|beep)|at the (?:tone|beep)|call has been forwarded to)\b|(?:please|kindly) say your name.{0,45}(?:calling|call)|this (?:call|phone) is being screened|உங்கள் செய்தியை (?:பதிவு|விட)|பீப் ஒலிக்குப் பிறகு)/iu;
  if (automatedAnswer.test(text)) return true;
  const turns = text.split(/\r?\n/).map((line) => {
    const match = line.trim().match(/^([^:]{1,40}):\s*(.*)$/);
    return match ? { speaker: match[1].trim().toLowerCase(), utterance: match[2].trim() } : null;
  }).filter((turn) => turn && turn.utterance);
  if (!turns.length) return false;
  const callerLabels = new Set(["customer", "caller", "user", "caregiver", "employee", "human", "patient", "contact", "callee"]);
  return !turns.some((turn) => callerLabels.has(turn.speaker));
}

async function processChiefVoiceResult({ event, repository, queue }) {
  const provider = event.provider || "chiefvoice";
  return queue.transaction(async (client) => {
    const firstDelivery = await repository.claimChiefVoiceWebhookEvent({
      eventId: `${provider}:${event.eventId}`,
      providerCallId: event.providerCallId,
      eventType: event.eventType,
      client,
    });
    if (!firstDelivery) return { duplicate: true };

    const attempt = await repository.updateCallByProviderId({
      provider, providerCallId: event.providerCallId, status: event.status,
      durationSeconds: event.durationSeconds, endedAt: event.endedAt,
      interactionId: event.interactionId,
      rawEvent: { event: event.eventType, status: event.status, EndTime: event.endedAt },
    }, client);
    if (!attempt) throw Object.assign(new Error("Call attempt not found"), { status: 404, safeCode: "call_not_found" });
    if (event.callAttemptId && event.callAttemptId !== attempt.id) throw Object.assign(new Error("Webhook call attempt correlation mismatch"), { status: 400, safeCode: "call_attempt_mismatch" });
    if (provider === "sarvam") await repository.clearSarvamAgentContext(attempt.id, client);

    if (attempt.sessionId) {
      // Schedule artifact retrieval for all connected Sarvam results, even
      // when extraction is invalid. The same transaction keeps deduplication
      // and persistence atomic; unexpected database failures still roll back.
      if (provider === "sarvam" && event.interactionId) {
        await queue.enqueue("sync_sarvam_artifacts", { callAttemptId: attempt.id, pollCount: 0 }, {
          idempotencyKey: `sarvam-artifacts:${attempt.id}:0`, client,
          runAt: new Date(Date.now() + 10_000),
        });
      }
      const noHumanSpeech = provider === "sarvam" && hasExplicitNoCallerSpeech(event.transcript);
      if (noHumanSpeech && (event.resultInvalid || !event.postCallResult)) {
        console.info("[sarvam-webhook] invalid result with no caller speech; routing to no-answer workflow", {
          callAttemptId: attempt.id,
        });
      }
      const reviewReason = provider === "sarvam" && event.postCallResult?.stage
        && event.postCallResult.stage !== attempt.stage
        ? "sarvam_result_stage_mismatch"
        : (event.resultInvalid || (provider === "sarvam" && !event.postCallResult)) && !noHumanSpeech
          ? "sarvam_post_call_result_invalid" : null;
      const stageMismatchDetails = reviewReason === "sarvam_result_stage_mismatch" ? {
        expectedStage: attempt.stage,
        returnedStage: ["check_in","check_out"].includes(event.postCallResult?.stage) ? event.postCallResult.stage : "invalid",
      } : {};
      if (reviewReason === "sarvam_result_stage_mismatch") {
        console.warn("[sarvam-webhook] attendance result stage mismatch", {callAttemptId:attempt.id,providerCallId:event.providerCallId,...stageMismatchDetails});
      }
      if(attempt.manualVerification){
        if(event.transcript) await repository.saveTranscript({organizationId:attempt.organizationId,sessionId:attempt.sessionId,
          callAttemptId:attempt.id,language:event.transcriptLanguage||"",text:event.transcript},client);
        await repository.saveCallOutcome(attempt.id,{...(event.postCallResult||{}),manualVerification:true,
          reviewRequired:true,reviewReason:reviewReason||"manual_verification_requires_review",...stageMismatchDetails,
          verifiedScheduledAt:attempt.manualVerification.scheduledAt},client);
        const result = event.postCallResult;
        const callbackAt = typeof result?.callback_at === "string" && /(?:Z|[+-]\d{2}:\d{2})$/i.test(result.callback_at)
          ? new Date(result.callback_at) : null;
        if (!reviewReason && !event.resultInvalid && !noHumanSpeech && event.status === "completed"
          && result?.stage === attempt.stage && attempt.callTargetRole === "employee"
          && result.identity?.caregiver_name_matches === true
          && ((attempt.stage === "check_out" && result.outcome === "still_on_duty")
            || (attempt.stage === "check_in" && result.outcome === "will_arrive_later"))
          && callbackAt && Number.isFinite(callbackAt.getTime())
          && callbackAt.getTime() > Date.parse(event.endedAt || new Date().toISOString())) {
          await repository.recordManualVerificationCallback(attempt, callbackAt.toISOString(), client);
        }
        return {duplicate:false,reviewRequired:true,reviewReason:reviewReason||"manual_verification_requires_review"};
      }
      if (attempt.callTargetRole === "care_manager") {
        const session = await repository.getAttendanceSession(attempt.sessionId, client);
        if (event.transcript) {
          await repository.saveTranscript({
            organizationId: attempt.organizationId,
            sessionId: attempt.sessionId,
            callAttemptId: attempt.id,
            language: event.transcriptLanguage || session?.language || "",
            text: event.transcript,
          }, client);
        }
        if (reviewReason) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: reviewReason, callAttemptId: attempt.id, ...stageMismatchDetails,
          }, client);
          return { duplicate: false, reviewRequired: true, reviewReason };
        }
        const result = event.postCallResult || {};
        if (result.stage && result.stage !== attempt.stage) {
          throw new Error("ChiefVoice care-manager result stage does not match the call stage");
        }
        await repository.saveCallOutcome(attempt.id, {
          ...result,
          careManagerAttendanceConfirmed: result.attendance_confirmed === true
            || result.outcome === "attendance_confirmed",
          careManagerReportedAt: result.reported_at || null,
          careManagerCallbackAt: result.callback_at ?? result.requestedCallbackAt ?? result.requested_callback_at ?? null,
        }, client);
        await queue.enqueue("process_call_result", { callAttemptId: attempt.id }, {
          idempotencyKey: `call-result:${attempt.id}`, client,
        });
        if (provider === "chiefvoice") {
          await queue.enqueue("sync_chiefvoice_artifacts", { callAttemptId: attempt.id, pollCount: 0 }, {
            idempotencyKey: `chiefvoice-artifacts:${attempt.id}:0`, client,
            runAt: new Date(Date.now() + 10_000),
          });
        }
        return { duplicate: false, careManagerAttempt: true };
      }
      const session = await repository.getAttendanceSession(attempt.sessionId, client);
      if (event.transcript) {
        await repository.saveTranscript({
          organizationId: attempt.organizationId,
          sessionId: attempt.sessionId,
          callAttemptId: attempt.id,
          language: event.transcriptLanguage || session?.language || "",
          text: event.transcript,
        }, client);
      }
      if (reviewReason) {
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
          reason: reviewReason, callAttemptId: attempt.id, ...stageMismatchDetails,
        }, client);
        return { duplicate: false, reviewRequired: true, reviewReason };
      }
      const result = event.postCallResult || {};
      const outcome = {
        ...result,
        employeeIntent: result.employeeIntent ?? result.employee_intent,
        employeeNameConfirmed: result.employeeNameConfirmed ?? result.employee_name_confirmed,
        patientNameConfirmed: result.patientNameConfirmed ?? result.patient_name_confirmed,
        addressConfirmed: result.addressConfirmed ?? result.address_confirmed,
        employeeVerified: result.employeeVerified ?? result.employee_verified,
        clientVerified: result.clientVerified ?? result.client_verified,
        reachedPatient: result.reachedPatient ?? result.reached_patient,
        dutyComplete: result.dutyComplete ?? result.duty_complete,
        reportedArrivalTime: result.reportedArrivalTime ?? result.reported_arrival_time,
        reportedDepartureTime: result.reportedDepartureTime ?? result.reported_departure_time,
        reportedArrivalTimeMentioned: result.reportedArrivalTimeMentioned ?? result.reported_arrival_time_mentioned,
        reportedDepartureTimeMentioned: result.reportedDepartureTimeMentioned ?? result.reported_departure_time_mentioned,
        requestedCallbackAt: result.requestedCallbackAt ?? result.requested_callback_at,
        exceptionCode: result.exceptionCode ?? result.exception_code,
        ...mapChiefVoiceAttendanceResult(result, { stage: attempt.stage, session }),
      };
      await repository.saveCallOutcome(attempt.id, outcome, client);
      const currentStatus = attempt.stage === "check_in" ? session?.checkInStatus : session?.checkOutStatus;
      if (currentStatus === "calling") {
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "processing", {
          reason: "chiefvoice_post_call_completed", callAttemptId: attempt.id,
        }, client);
      }
      await queue.enqueue("extract_intent", { callAttemptId: attempt.id }, {
        idempotencyKey: `extract:${attempt.id}`, client,
      });
      if (provider === "chiefvoice") {
        await queue.enqueue("sync_chiefvoice_artifacts", { callAttemptId: attempt.id, pollCount: 0 }, {
          idempotencyKey: `chiefvoice-artifacts:${attempt.id}:0`, client,
          runAt: new Date(Date.now() + 10_000),
        });
      }
    }
    return { duplicate: false };
  });
}

async function processChiefVoiceFailure({ event, repository, queue }) {
  const provider = event.provider || "chiefvoice";
  return queue.transaction(async (client) => {
    const firstDelivery = await repository.claimChiefVoiceWebhookEvent({
      eventId: `${provider}:${event.eventId}`,
      providerCallId: event.providerCallId,
      eventType: event.eventType,
      client,
    });
    if (!firstDelivery) return { duplicate: true };

    const attempt = await repository.updateCallByProviderId({
      provider,
      providerCallId: event.providerCallId,
      status: event.status,
      durationSeconds: event.durationSeconds,
      endedAt: event.endedAt,
      failure: event.failure,
      interactionId: event.interactionId,
      rawEvent: { event: event.eventType, status: event.status, EndTime: event.endedAt },
    }, client);
    if (!attempt) throw Object.assign(new Error("Call attempt not found"), { status: 404, safeCode: "call_not_found" });
    if (event.callAttemptId && event.callAttemptId !== attempt.id) throw Object.assign(new Error("Webhook call attempt correlation mismatch"), { status: 400, safeCode: "call_attempt_mismatch" });
    if (provider === "sarvam") await repository.clearSarvamAgentContext(attempt.id, client);

    if(attempt.manualVerification){
      await repository.saveCallOutcome(attempt.id,{manualVerification:true,reviewRequired:true,
        reviewReason:"manual_verification_call_failed",failureCode:event.failure.code,verifiedScheduledAt:attempt.manualVerification.scheduledAt},client);
      if(provider==="sarvam" && event.interactionId) await queue.enqueue("sync_sarvam_artifacts",{callAttemptId:attempt.id,pollCount:0},{
        idempotencyKey:`sarvam-artifacts:${attempt.id}:0`,client,runAt:new Date(Date.now()+10_000)});
      return {duplicate:false,reviewRequired:true,reviewReason:"manual_verification_call_failed"};
    }
    const noAnswer = isNoAnswerFailureCode(event.failure.code)
      || (event.eventType === "call.post_call.failed" && !attempt.answeredAt);
    if (attempt.callTargetRole === "care_manager" && attempt.sessionId) {
      await queue.enqueue("process_call_result", { callAttemptId: attempt.id }, {
        idempotencyKey: `call-result:${attempt.id}`, client,
      });
      return { duplicate: false, careManagerAttempt: true };
    }
    if (attempt.sessionId && (noAnswer || (event.eventType === "call.failed" && event.failure.retryable))) {
      // Some unanswered calls are reported as a post-call analysis failure
      // because there is no transcript to analyze. Keep them on the no-answer
      // retry path instead of making the stage terminal in Review.
      if (event.eventType === "call.post_call.failed" && noAnswer) {
        await repository.updateCallByProviderId({
          provider,
          providerCallId: event.providerCallId,
          status: "no-answer",
          durationSeconds: event.durationSeconds,
          endedAt: event.endedAt,
          failure: event.failure,
          rawEvent: { EndTime: event.endedAt || null },
        }, client);
      }
      await queue.enqueue("process_call_result", { callAttemptId: attempt.id }, {
        idempotencyKey: `call-result:${attempt.id}`,
        client,
      });
    } else if (attempt.sessionId) {
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
        reason: event.eventType === "call.post_call.failed" ? "chiefvoice_post_call_failed" : "chiefvoice_call_failed",
        failureCode: event.failure.code,
        failureRetryable: event.failure.retryable,
        failureAttempts: event.failure.attempts,
        callAttemptId: attempt.id,
      }, client);
      await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, {
        idempotencyKey: `evaluate:${attempt.sessionId}:chiefvoice-failed:${attempt.id}`,
        client,
      });
    }
    return { duplicate: false };
  });
}

module.exports = { processChiefVoiceResult, processChiefVoiceFailure };

