"use strict";

const { backoffMilliseconds } = require("../../infrastructure/database/postgres-queue");
const crypto = require("node:crypto");
const { normalizeChiefVoiceWebhook, extractChiefVoiceTranscript } = require("../../infrastructure/integrations/chiefvoice-webhook");
const { normalizeIndianMobile } = require("./phone-number");
const { processChiefVoiceResult } = require("./chiefvoice-result");
const { isNoAnswerFailureCode, isNoAnswerPlacementError } = require("./call-failure");

function localCallClock(now = new Date(), timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata") {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  return { current_local_time: formatter.format(now), time_zone: timeZone };
}

function classifyCallStatus(status) {
  const value = String(status || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["completed", "answered", "inprogress"].includes(value)) return "answered";
  if (["noanswer", "notanswered", "unanswered", "busy", "failed", "timeout"].includes(value)) return "not_answered";
  if (["canceled", "cancelled"].includes(value)) return "cancelled";
  return "unknown";
}

function normalizeCallbackTime(value, referenceDate = new Date()) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;

  const text = String(value).trim();
  if (text.length > 128) return null;
  const absolute = new Date(text);
  if (Number.isFinite(absolute.getTime()) && /\d{4}-\d{2}-\d{2}/.test(text)) return absolute;

  const relative = text.match(/^(?:in[ \t]+)?(\d{1,6}(?:\.\d{1,2})?)[ \t]*(minutes?|mins?|m|hours?|hrs?|h)$/i);
  if (!relative) return null;
  const amount = Number(relative[1]);
  const unit = relative[2].toLowerCase();
  const multiplier = unit.startsWith("h") ? 60 * 60_000 : 60_000;
  const runAt = new Date(referenceDate.getTime() + amount * multiplier);
  return Number.isFinite(runAt.getTime()) ? runAt : null;
}

function inferRequestedCallbackAt(transcript, referenceDate = new Date()) {
  const text = String(transcript || "");
  const numberWords = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    "ஒரு": 1, "ஒன்னு": 1, "ரெண்டு": 2, "இரண்டு": 2, "மூணு": 3, "மூன்று": 3, "நாலு": 4,
    "நான்கு": 4, "அஞ்சு": 5, "ஐந்து": 5, "ஆறு": 6, "ஏழு": 7, "எட்டு": 8, "ஒன்பது": 9, "பத்து": 10,
    "டூ": 2, "த்ரீ": 3, "ஃபைவ்": 5, "டென்": 10,
  };
  const number = "(\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|ஒரு|ஒன்னு|ரெண்டு|இரண்டு|மூணு|மூன்று|நாலு|நான்கு|அஞ்சு|ஐந்து|ஆறு|ஏழு|எட்டு|ஒன்பது|பத்து|டூ|த்ரீ|ஃபைவ்|டென்)";
  const match = text.match(new RegExp(`${number}\\s*(?:minutes?|mins?|minute|மினிட\\w*|நிமிஷ\\w*|நிமிட\\w*)`, "iu"));
  if (!match) return null;
  const amount = numberWords[match[1].toLowerCase()] || Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return new Date(referenceDate.getTime() + amount * 60_000).toISOString();
}

function hasCallerSpeechTranscript(transcript) {
  const text = String(transcript || "").trim();
  if (!text) return false;
  // iPhone Live Voicemail and recorded greetings may be labelled as caller/user
  // turns. Explicit automated-answer phrases take precedence over that label.
  const automatedAnswer = /(?:\b(?:live voicemail|voicemail|voice\s*mail|mailbox|automated (?:call )?screening|screening (?:assistant|prompt)|recorded greeting|leave (?:me )?a message|leave your message|record your message|after the (?:tone|beep)|at the (?:tone|beep)|call has been forwarded to)\b|(?:please|kindly) say your name.{0,45}(?:calling|call)|this (?:call|phone) is being screened|உங்கள் செய்தியை (?:பதிவு|விட)|பீப் ஒலிக்குப் பிறகு)/iu;
  if (automatedAnswer.test(text)) return false;
  const labelledLines = text.split(/\r?\n/).map((line) => {
    const match = line.trim().match(/^([^:]{1,40}):\s*(.*)$/);
    return match ? { speaker: match[1].trim().toLowerCase(), utterance: match[2].trim() } : null;
  }).filter(Boolean);
  if (!labelledLines.length) return true;
  const callerLabels = /^(customer|caller|user|caregiver|employee|human|patient|contact|callee)$/i;
  return labelledLines.some(({ speaker, utterance }) => callerLabels.test(speaker) && utterance.length > 0);
}

function validateReportedTime(value, now = new Date()) {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "reported_time_invalid";
  return timestamp > now.getTime() ? "future_reported_time" : null;
}

function chiefVoiceTemplateScenario({ stage, attemptNumber = 1, consecutiveNoAnswer = 0, context = {}, technicalFailureRetry = false }) {
  if (context.call_purpose === "care_manager_escalation") return "CARE_MANAGER_ESCALATION";
  const stageKey = stage === "check_out" ? "CHECK_OUT" : "CHECK_IN";
  if (technicalFailureRetry) return `${stageKey}_RETRY`;
  if (Number(attemptNumber) > 1) {
    return Number(consecutiveNoAnswer) > 0 ? `${stageKey}_RETRY` : `${stageKey}_FOLLOW_UP`;
  }
  return stageKey;
}

function chooseAttendanceAction(stage, outcome = {}) {
  if (outcome.employeeIntent === "no_human_answer") return { action: "retry_no_answer" };
  // callback_needed is an expected follow-up outcome when the caregiver is
  // still on duty or will arrive later. Let the stage-specific logic schedule
  // that callback; all other exceptions still require manual review.
  const callbackException = outcome.exceptionCode === "callback_needed"
    && ["will_arrive_later", "still_on_duty"].includes(outcome.employeeIntent);
  if ((outcome.exceptionCode && !callbackException) || outcome.employeeIntent === "wrong_assignment") {
    return { action: "review", reason: outcome.exceptionCode || outcome.employeeIntent || "unclear" };
  }
  if (stage === "check_in") {
    if (outcome.employeeIntent === "arrival_confirmed" && outcome.patientNameConfirmed === true && outcome.addressConfirmed === true && outcome.employeeVerified !== false && outcome.clientVerified !== false && outcome.reachedPatient === true && outcome.reportedArrivalTime) {
      return { action: "confirm_stage", reportedAt: outcome.reportedArrivalTime || null };
    }
    if (outcome.employeeIntent === "will_arrive_later" || outcome.requestedCallbackAt) {
      return { action: "follow_up", runAt: outcome.requestedCallbackAt || null };
    }
    if (outcome.employeeIntent === "unclear") return { action: "review", reason: "unclear" };
    return { action: "review", reason: "check_in_not_confirmed" };
  }
  if (stage === "check_out") {
    // The check-out prompt confirms completion on the assigned caregiver phone
    // and intentionally does not ask for a name. Requiring employeeVerified
    // here would force an extra identity question and contradict that flow.
    if (outcome.employeeIntent === "departure_confirmed" && outcome.dutyComplete === true) {
      return { action: "confirm_stage", reportedAt: outcome.reportedDepartureTime || null };
    }
    if (outcome.employeeIntent === "still_on_duty" || outcome.requestedCallbackAt) {
      return { action: "follow_up", runAt: outcome.requestedCallbackAt || null };
    }
    if (outcome.employeeIntent === "unclear") return { action: "review", reason: "unclear" };
    return { action: "review", reason: "check_out_not_confirmed" };
  }
  return { action: "review", reason: outcome.employeeIntent === "unclear" ? "unclear" : "invalid_stage" };
}

function classifyTranscriptQuality(transcript, outcome = {}, durationSeconds = null) {
  const summarySignal = String(outcome.summary || "").match(/\bCALL_QUALITY\s*:\s*(noise|cut_off|repeated_agent|unintelligible_speech)\b/i);
  if (summarySignal) return summarySignal[1].toLowerCase();
  const text = String(transcript || "");
  if (/\[(?:inaudible|unintelligible|background noise|noise)\]|\b(?:inaudible|unintelligible|could not hear|too much noise|background noise)\b/i.test(text)) {
    return /noise|background/i.test(text) ? "noise" : "unintelligible_speech";
  }
  const agentLines = text.split(/\r?\n/).map((line) => {
    const match = line.trim().match(/^(?:agent|assistant|bot):\s*(.+)$/i);
    return match?.[1]?.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() || "";
  }).filter((line) => line.length >= 18);
  if (new Set(agentLines).size < agentLines.length) return "repeated_agent";
  if (Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0 && Number(durationSeconds) <= 18
    && outcome.employeeIntent === "unclear") return "cut_off";
  return null;
}

function createAttendanceHandlers({ repository, queue, chiefvoice, recordings = null, backend, athulyaAttendanceClient = null, retry = {}, capacity = {}, additionalHandlers = {} }) {
  const required = { repository, queue, chiefvoice, backend };
  const missing = Object.entries(required).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`Attendance workflow dependencies required: ${missing.join(", ")}`);
  const taskFor = (session, stage) => stage === "check_in" ? session?.checkInTask : session?.checkOutTask;

  async function placeCall({ sessionId, taskId, stage, attemptNumber, callTargetRole = "employee", capacityWaitCount = 0, consecutiveNoAnswer = 0, technicalFailureRetry = false, qualityRetryReason = null, stageGeneration, manualVerificationAttemptId }, { cloudTask = false, recoveringDispatch = false } = {}) {
    if (!["check_in","check_out"].includes(stage) || !["employee","care_manager"].includes(callTargetRole)
      || !Number.isSafeInteger(attemptNumber) || attemptNumber < 1) return;
    let session = await repository.getAttendanceSession(sessionId);
    const manualAttempt=manualVerificationAttemptId ? await repository.getCallAttempt(manualVerificationAttemptId) : null;
    const manual=manualAttempt?.manualVerification;
    if(manualVerificationAttemptId && (!session || !manual || manualAttempt.sessionId!==sessionId || manualAttempt.stage!==stage
      || manualAttempt.attemptNumber!==attemptNumber || manual.taskId!==taskId || callTargetRole!=="employee")) return;
    if(manual) session={...session,scheduledStartAt:manual.scheduledStartAt,scheduledEndAt:manual.scheduledEndAt};
    // Check-in and check-out are independent tasks. Exhausting check-in retries
    // must not close the shared assignment; only an explicit cancellation or a
    // fully completed session can suppress the later check-out call.
    if (!session || (!manual && ["completed", "cancelled"].includes(session.sessionStatus))) return;
    const task = stage === "check_in" ? session.checkInTask : session.checkOutTask;
    if (!task || (taskId && task.id !== taskId)) return;
    if(stageGeneration!==undefined && Number(stageGeneration)!==Number(task.dispatchGeneration||0)) return;
    const stageStatus = stage === "check_in" ? session.checkInStatus : session.checkOutStatus;
    if (!manual && ["confirmed", "missed", "not_answered", "unresolved", "review", "not_assigned"].includes(stageStatus)) return;
    const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(session.organizationId) : {};
    const maxConsecutiveNoAnswer = settings.callRetry?.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
    const stageContextBefore = session.activeContext?.[stage === "check_in" ? "checkIn" : "checkOut"] || {};
    // A task executed early by Cloud Tasks should retry, not be acknowledged.
    if (!manual && cloudTask && stageContextBefore.nextCallAt && Date.parse(stageContextBefore.nextCallAt)>Date.now()) {
      throw Object.assign(new Error("Call is not due yet"), { status: 429, safeToRetry: true, retryAfterMs: Date.parse(stageContextBefore.nextCallAt)-Date.now() });
    }
    const attempt = manual ? {...manualAttempt,shouldPlace:manualAttempt.status==="scheduled"} : await repository.createCallAttempt({
      organizationId: session.organizationId, sessionId, stage, attemptNumber,
      callTargetRole, scheduledAt: new Date(), consecutiveNoAnswer, maxConsecutiveNoAnswer,
      ...(stageGeneration!==undefined?{stageGeneration}:{}), recoveringDispatch: cloudTask || recoveringDispatch, maxTechnicalAttempts: Math.max(1, Number(process.env.CHIEFVOICE_CALL_FAILURE_MAX_ATTEMPTS) || 2),
    });
    if (!attempt) return;
    if (attempt.blockedReason) {
      if (!manual) await repository.setStageStatus(sessionId, stage, "review", { reason: attempt.blockedReason, ...(attempt.id ? { callAttemptId: attempt.id } : {}) });
      return;
    }
    consecutiveNoAnswer = attempt.consecutiveNoAnswerBefore ?? consecutiveNoAnswer;
    if (attempt.providerCallId && attempt.provider === (process.env.CALL_PROVIDER || "sarvam") && !attempt.outcome) {
      if (attempt.provider === "sarvam") return;
      await queue.enqueue("poll_chiefvoice_call", { callAttemptId: attempt.id, pollCount: 0 }, {
        idempotencyKey: `chiefvoice-poll:${attempt.id}:0`,
        runAt: new Date(Date.now() + (Number(process.env.CHIEFVOICE_POLL_INITIAL_MS) || 15_000)),
      });
      return;
    }
    if (!attempt.shouldPlace || attempt.status !== "scheduled") {
      // Another delivery may be placing this attempt. Do not overwrite its
      // stage or issue another provider request.
      return;
    }
    const reserved = await repository.reserveOutboundCallSlot({
      callAttemptId: attempt.id, organizationId: session.organizationId,
      maxConcurrentCalls: capacity.maxConcurrentCalls || 20,
      ttlMinutes: capacity.slotTtlMinutes || 180,
      ...(process.env.NATIVE_TASKS_ENABLED === "true" ? { maxConcurrentDispatches: Number(process.env.CALL_TASK_MAX_CONCURRENT_DISPATCHES) || 4, maxCallsPerSecond: Math.min(Number(process.env.SARVAM_PROVIDER_MAX_CALLS_PER_SECOND) || 0.25, capacity.maxCallsPerSecond || 0.25) } : {}),
    });
    // Repository adapters return booleans or detail objects. An explicit
    // structured denial must not be treated as a successful reservation.
    const slotReserved = reserved === true || reserved?.reserved === true;
    if (!slotReserved) {
      const retryAfterMs = Math.max(250, Number(reserved?.retryAfterMs) || capacity.capacityPollMs || 2_000);
      console.info("[place-call] deferred", {
        reason: reserved?.reason || "provider_capacity", sessionId, stage, callAttemptId: attempt.id,
        capacityWaitCount, retryAfterMs,
      });
      if (cloudTask) throw Object.assign(new Error("Call capacity unavailable"), { status: 429, safeToRetry: true, waitForCapacity: reserved === false || reserved?.reason === "provider_capacity", retryAfterMs, maxConcurrentCalls: capacity.maxConcurrentCalls || 20 });
      const nextWait = capacityWaitCount + 1;
      await queue.enqueue("place_call", { sessionId, taskId: task.id, stage, attemptNumber, callTargetRole, capacityWaitCount: nextWait, consecutiveNoAnswer, technicalFailureRetry, qualityRetryReason, ...(stageGeneration!==undefined?{stageGeneration}:{}), ...(manual?{manualVerificationAttemptId}:{}) }, {
        idempotencyKey: `capacity:${sessionId}:${stage}:${callTargetRole}:${attemptNumber}:${nextWait}`,
        runAt: new Date(Date.now() + retryAfterMs),
      });
      return;
    }
    if (!await (manual ? repository.markClosedDutyVerificationPlacing(attempt.id) : repository.markCallPlacing(attempt.id))) {
      if (queue.nativePublisher && reserved?.newReservation) await repository.releaseUnusedNativeSlot(attempt.id);
      return;
    }
    if (!manual && callTargetRole === "employee") await repository.setStageStatus(sessionId, stage, "calling", { currentCallAttemptId: attempt.id, attemptNumber });
    else if (!manual) await repository.setStageStatus(sessionId, stage, "escalated", { currentCallAttemptId: attempt.id, careManagerAttemptNumber: attemptNumber, nextCallAt: null });
    const stageContextForRole = session.activeContext?.[stage === "check_in" ? "checkIn" : "checkOut"] || {};
    let person = callTargetRole === "care_manager"
      ? { name: stageContextForRole.careManagerName || session.metadata?.careManagerName || "Care Manager", phoneNumber: stageContextForRole.careManagerId ? null : session.metadata?.careManagerPhone }
      : session.employee || {};
    if (callTargetRole === "care_manager" && (!normalizeIndianMobile(person.phoneNumber) || stageContextForRole.careManagerId) && repository.notifyCareManagerForPatient) {
      const managers = await repository.notifyCareManagerForPatient({
        organizationId: session.organizationId, assignmentId: session.assignmentId,
        patientId: session.patient?.id, patientUhid: session.patient?.patientUhid || session.patient?.uhid,
        careManagerExternalId: stageContextForRole.careManagerId || session.metadata?.careManagerId,
        title: session.metadata?.noCaregiverAssigned === true
          ? "Caregiver assignment missing"
          : `Unanswered ${stage === "check_out" ? "check-out" : "check-in"} calls`,
        message: session.metadata?.noCaregiverAssigned === true
          ? `No active caregiver is assigned to this patient's schedule. Please arrange coverage for the ${stage === "check_out" ? "check-out" : "check-in"} stage and contact operations.`
          : `${session.employee?.name || "Assigned staff"} did not answer repeated attendance calls. Please follow up.`,
        referenceType: "attendance_stage", referenceId: `${session.id}:${stage}`, type: "care_manager_call_log",
      });
      const manager = managers.find((candidate) => candidate.id === stageContextForRole.careManagerId)
        || managers.find((candidate) => normalizeIndianMobile(candidate.careManagerPhone) === normalizeIndianMobile(session.metadata?.careManagerPhone))
        || managers[0];
      if (manager) person = { name: manager.careManagerName || person.name, phoneNumber: manager.careManagerPhone };
    }
    const normalizedTargetPhone = normalizeIndianMobile(person.phoneNumber);
    if (!normalizedTargetPhone) {
      await repository.markCallPlacementFailed(attempt.id, "Target phone number is unavailable or invalid");
      await repository.releaseOutboundCallSlot(attempt.id);
      if (!manual) await repository.setStageStatus(sessionId, stage, callTargetRole === "care_manager" ? "unresolved" : "review", {
        reason: callTargetRole === "care_manager" ? "care_manager_phone_unavailable" : "caregiver_phone_unavailable",
      });
      return;
    }
    if ((process.env.CALL_PROVIDER || "sarvam") === "sarvam") {
      const claimedPhone = await repository.setSarvamAttemptTargetPhone(attempt.id, normalizedTargetPhone);
      if (claimedPhone === false) {
        await repository.resetCallAttemptForRetry(attempt.id);
        await repository.releaseOutboundCallSlot(attempt.id);
        await repository.releaseProviderDispatchLease(attempt.id);
        const runAt = new Date(Date.now() + 15_000);
        if (!manual) await repository.setStageStatus(sessionId, stage, stageStatus, {
          ...stageContextBefore, status: stageStatus, nextCallAt: runAt.toISOString(),
        });
        if (cloudTask) throw Object.assign(new Error("Recipient already has an active call"), { status: 429, safeToRetry: true, retryAfterMs: 15000 });
        const nextWait = capacityWaitCount + 1;
        await queue.enqueue("place_call", { sessionId, taskId: task.id, stage, attemptNumber, callTargetRole, capacityWaitCount: nextWait, consecutiveNoAnswer, technicalFailureRetry, ...(stageGeneration!==undefined?{stageGeneration}:{}), ...(manual?{manualVerificationAttemptId}:{}) }, {
          idempotencyKey: `capacity:${sessionId}:${stage}:${callTargetRole}:${attemptNumber}:${nextWait}`, runAt,
        });
        return;
      }
    }
    try {
      const stageContext = manual ? {} : session.activeContext?.[stage === "check_in" ? "checkIn" : "checkOut"] || {};
      const expectedStaffName = person.name || person.fullName || "";
      const expectedPatientName = session.patient?.name || "";
      const expectedPatientAddress = session.patient?.address || "";
      const timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata";
      const callContext = {
        schedule: { start_at: session.scheduledStartAt, end_at: session.scheduledEndAt },
        language: session.language,
        ...localCallClock(new Date(), timeZone),
        expected_staff_name: expectedStaffName,
        attendance_stage: stage,
        call_purpose: callTargetRole === "care_manager" ? "care_manager_escalation" : "attendance_check",
        scheduled_check_in_at: session.scheduledStartAt || "",
        scheduled_check_out_at: session.scheduledEndAt || "",
        attempt_number: String(attemptNumber || 1),
        call_target_role: callTargetRole,
        consecutive_no_answer: String(consecutiveNoAnswer || 0),
        callback_requested_at: stageContext.lastCallbackAt
          || (stageContext.reason === "employee_requested_callback" ? stageContext.nextCallAt : "")
          || "",
      };
      if (callTargetRole !== "care_manager" && stage === "check_in") {
        // These values are hidden evaluation context for Sarvam. Its static
        // instructions must never disclose them to the caregiver; the agent
        // compares them with details the caregiver states and returns match
        // booleans in the post-call result.
        callContext.expected_patient_name = expectedPatientName;
        callContext.expected_patient_address = expectedPatientAddress;
      }
      if (callTargetRole === "care_manager") {
        const stageLabel = stage === "check_out" ? "check-out" : "check-in";
        callContext.call_purpose = "care_manager_escalation";
        callContext.attendance_stage = stage;
        callContext.care_manager_name = person.name || "Care Manager";
        callContext.organization_id = session.organizationId;
        callContext.expected_staff_name = session.employee?.name || session.employee?.fullName || "";
        callContext.message = session.metadata?.noCaregiverAssigned === true
          ? `Athulya schedule alert. No active caregiver is assigned for this patient's ${stageLabel} schedule. Please identify the assigned caregiver or arrange coverage and contact operations.`
          : `Athulya attendance alert. ${session.employee?.name || "Assigned caregiver"} did not answer the configured ${stageLabel} call attempts for the assigned schedule. Please contact operations.`;
        callContext.escalation_message = session.metadata?.noCaregiverAssigned === true
          ? `No caregiver is assigned for the ${stageLabel} schedule. Please arrange coverage and contact operations.`
          : `Repeated ${stageLabel} calls were unanswered. Please contact operations.`;
        callContext.care_manager_callback = stageContext.reason === "care_manager_requested_callback";
      }
      const postCallContext = {
        // Keep the post-call payload focused on extraction facts. Copying the
        // whole live context duplicated the prompt, identity decoys and
        // long live-only instructions in ChiefVoice's combined 12 KB limit.
        schedule: { start_at: session.scheduledStartAt, end_at: session.scheduledEndAt },
        language: session.language,
        ...localCallClock(new Date(), timeZone),
        attendance_stage: stage,
        scheduled_check_in_at: session.scheduledStartAt || "",
        scheduled_check_out_at: session.scheduledEndAt || "",
        attempt_number: String(attemptNumber || 1),
        call_target_role: callTargetRole,
        consecutive_no_answer: String(consecutiveNoAnswer || 0),
        callback_requested_at: stageContext.lastCallbackAt
          || (stageContext.reason === "employee_requested_callback" ? stageContext.nextCallAt : "")
          || "",
        assignment: session.assignmentMetadata || {},
        organization_id: session.organizationId,
        expected_staff_name: callTargetRole === "care_manager" ? session.employee?.name || session.employee?.fullName || "" : person.name || person.fullName || "",
        expected_patient_name: session.patient?.name || "",
        expected_patient_address: session.patient?.address || "",
        employee: { name: callTargetRole === "care_manager" ? session.employee?.name || session.employee?.fullName || "" : person.name || person.fullName || "" },
        patient: { name: session.patient?.name || "", address: session.patient?.address || "" },
        ...(callTargetRole === "care_manager" ? {
          call_purpose: "care_manager_escalation",
          care_manager_name: person.name || "Care Manager",
          message: callContext.message,
          escalation_message: callContext.escalation_message,
          care_manager_callback: callContext.care_manager_callback,
        } : {}),
      };
      const templateScenario = chiefVoiceTemplateScenario({ stage, attemptNumber, consecutiveNoAnswer, technicalFailureRetry });
      const selectedScenario = callTargetRole === "care_manager" ? "CARE_MANAGER_ESCALATION" : templateScenario;
      const provider = process.env.CALL_PROVIDER || "sarvam";
      const stageGreeting = stage === "check_out"
        ? "Check-out: Have you finished duty and left the patient's home?"
        : "Check-in: Have you reached the patient's home?";
      const qualityRetryPrompt = ["noise", "unintelligible_speech"].includes(qualityRetryReason)
        ? "This is a one-time audio clarity retry. Apologize, ask the caregiver to move somewhere quieter and speak clearly, then repeat the attendance stage question. Do not assume attendance from the earlier call."
        : qualityRetryReason
          ? "This is a one-time retry after a cut-off or repeated agent prompt. Briefly apologize and ask the same attendance stage question again. Only record what the caregiver clearly confirms now."
          : "";
      const exceptionHandling = callTargetRole === "employee"
        ? "SCHEDULE / AVAILABILITY EXCEPTIONS: If the caregiver says they are ill, on leave, assigned only to day shift, or this is the wrong check-in/check-out stage, clarify once. Do not mark attendance or trigger an audio retry. Keep the current call stage separate from other-stage answers. For illness/leave, ask only for known dates. For day shift, ask whether today's roster is wrong; do not assume it. Do not promise replacement or invent callback times."
        : "";
      callContext.app_live_prompt_instructions = [
        qualityRetryPrompt ? `AUDIO RETRY: ${qualityRetryPrompt}` : "",
        exceptionHandling,
        `The call is for ${stageGreeting} Open in the configured language and follow the existing agent prompt.`,
      ].filter(Boolean).join("\n\n");
      postCallContext.app_post_call_prompt_instructions = [
        exceptionHandling,
        "If the caregiver clearly confirms illness, use outcome unclear and exception_code caregiver_ill. For confirmed leave use on_leave. For wrong attendance stage use wrong_stage; confirmed roster/shift mismatch use schedule_mismatch. If unclear after one clarification, use outcome unclear and exception_code unclear. Include their words and dates in summary.",
        "CALL QUALITY: Review the full transcript. Only when noise/unintelligible caller speech, call cut-off before the required answer, or repeated agent wording clearly caused an unclear result, keep outcome unclear and prefix summary with exactly one tag: CALL_QUALITY: noise, CALL_QUALITY: cut_off, CALL_QUALITY: repeated_agent, or CALL_QUALITY: unintelligible_speech. Never tag a clear answer, valid refusal, callback request, illness, leave, or schedule mismatch.",
      ].filter(Boolean).join("\n\n");
      
      const sarvamPostCallContext = Object.fromEntries([
        "language", "current_local_time", "time_zone", "attendance_stage", "scheduled_check_in_at",
        "scheduled_check_out_at", "attempt_number", "call_target_role", "consecutive_no_answer",
        "callback_requested_at", "expected_staff_name", "call_purpose", "care_manager_name",
        "care_manager_callback", "message", "escalation_message", "app_post_call_prompt_instructions",
      ].filter((key) => postCallContext[key] != null).map((key) => [key, postCallContext[key]]));
      const callbackToken = crypto.randomBytes(32).toString("base64url");
      if (provider === "sarvam") {
        await repository.setSarvamWebhookTokenHash(attempt.id, crypto.createHash("sha256").update(callbackToken).digest("hex"));
        const agentVariableNames = [
          "language", "expected_staff_name", "scheduled_check_in_at",
          "scheduled_check_out_at", "attempt_number", "call_target_role", "consecutive_no_answer",
          "callback_requested_at",
          "call_purpose", "care_manager_name", "care_manager_callback",
          "message", "escalation_message", "attendance_stage", "current_local_time", "time_zone",
          "expected_patient_name", "expected_patient_address", "app_live_prompt_instructions",
        ];
        const agentVariables = Object.fromEntries(agentVariableNames
          .filter((key) => callContext[key] != null)
          .map((key) => [key, String(callContext[key])]));
        await repository.setSarvamAgentVariables(attempt.id, agentVariables);
      }
      // Kept separate for providers that accept workflow-level context.
      const postCallWorkflowContext = {
        caregiver_identity: callTargetRole === "care_manager"
          ? session.employee?.name || session.employee?.fullName || ""
          : person.name || person.fullName || "",
        patient_identity: session.patient?.name || "",
        patient_address: session.patient?.address || "",
      };
      const call = await chiefvoice.createOutboundCall({
        to: normalizedTargetPhone,
        from: session.fromNumber || process.env.SARVAM_AGENT_PHONE_NUMBER || process.env.CHIEFVOICE_CALLER_ID,
        sessionId,
        stage,
        callAttemptId: attempt.id,
        callbackToken,
        context: callContext,
        postCallContext: provider === "sarvam" ? sarvamPostCallContext : postCallContext,
        postCallWorkflowContext: provider === "sarvam" ? undefined : postCallWorkflowContext,
        templateScenario: selectedScenario,
      });
      const providerCallId = call.attempt_id || call.session_id || call.call_id || call.id;
      if (!providerCallId) throw new Error(`${provider === "sarvam" ? "Sarvam" : "ChiefVoice"} response did not include a call identifier; reconcile before retrying`);
      await repository.attachProviderCallId(attempt.id, providerCallId, call, provider);
    } catch (error) {
      if ((process.env.CALL_PROVIDER || "sarvam") === "sarvam" && Number(error.status) === 429) {
        await repository.resetCallAttemptForRetry(attempt.id);
        await repository.releaseOutboundCallSlot(attempt.id);
        await repository.releaseProviderDispatchLease(attempt.id);
        const retryAt = new Date(Date.now() + (error.retryAfterMs || Number(process.env.SARVAM_RATE_LIMIT_RETRY_MS) || 15_000));
        if (!manual) await repository.setStageStatus(sessionId, stage, callTargetRole === "care_manager" ? "escalated" : "retry", {
          reason: "sarvam_rate_limited", nextCallAt: retryAt.toISOString(), currentCallAttemptId: attempt.id,
        });
        error.safeToRetry = true;
        error.retryAfterMs = Math.max(250,retryAt.getTime()-Date.now());
        throw error;
      }
      if (isNoAnswerPlacementError(error)) {
        const failure = {
          code: String(error.code || error.failureCode || error.reason || "no_answer").slice(0, 120),
        };
        await repository.markCallNoAnswer(attempt.id, failure);
        if (!manual) await repository.setStageStatus(sessionId, stage, "retry", {
          reason: "provider_no_answer", currentCallAttemptId: attempt.id,
        });
        if (!manual) await queue.enqueue("process_call_result", { callAttemptId: attempt.id }, {
          idempotencyKey: `call-result:${attempt.id}`,
        });
        error.safeToRetry = true;
        return;
      }
      // A timeout may mean ChiefVoice accepted the request but its response was
      // lost. Do not blindly redial; mark the placement for reconciliation.
      await repository.markCallPlacementFailed(attempt.id, error.message);
      if (error.retryable === false) {
        await repository.releaseOutboundCallSlot(attempt.id);
        await repository.releaseProviderDispatchLease(attempt.id);
      }
      if (!manual) await repository.setStageStatus(sessionId, stage, "review", {
        reason: error.retryable === false ? "call_placement_rejected" : "call_placement_unknown",
        providerHttpStatus: Number.isInteger(error.status) ? error.status : null,
        callAttemptId: attempt.id,
      });
      error.safeToRetry = false;
      throw error;
    }
    if (queue.nativePublisher && (process.env.CALL_PROVIDER || "sarvam") === "sarvam") {
      await queue.enqueue("verify_call", { callAttemptId: attempt.id, check: 0 }, { idempotencyKey: `verify-call:${attempt.id}:0`, runAt: new Date(Date.now()+Math.max(1,Number(process.env.CALL_STALE_NO_ANSWER_MINUTES)||20)*60000) });
    }
    if ((process.env.CALL_PROVIDER || "sarvam") === "chiefvoice") {
      await queue.enqueue("poll_chiefvoice_call", { callAttemptId: attempt.id, pollCount: 0 }, {
        idempotencyKey: `chiefvoice-poll:${attempt.id}:0`,
        runAt: new Date(Date.now() + (Number(process.env.CHIEFVOICE_POLL_INITIAL_MS) || 15_000)),
      });
    }
  }

  async function pollChiefVoiceCall({ callAttemptId, pollCount = 0 }) {
    const attempt = await repository.getCallAttempt(callAttemptId);
    if (!attempt?.providerCallId || attempt.provider !== "chiefvoice" || attempt.outcome) return;
    const maxPolls = Number(process.env.CHIEFVOICE_POLL_MAX_ATTEMPTS) || 60;
    if (pollCount >= maxPolls) {
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
        reason: "chiefvoice_poll_limit_reached", callAttemptId,
      });
      return;
    }
    const scheduleNext = async () => {
      const delay = Math.min(60_000, (Number(process.env.CHIEFVOICE_POLL_INTERVAL_MS) || 15_000) * Math.max(1, Math.ceil((pollCount + 1) / 4)));
      await queue.enqueue("poll_chiefvoice_call", { callAttemptId, pollCount: pollCount + 1 }, {
        idempotencyKey: `chiefvoice-poll:${callAttemptId}:${pollCount + 1}`,
        runAt: new Date(Date.now() + delay),
      });
    };

    let callStatus;
    try {
      callStatus = await chiefvoice.getCallStatus(attempt.providerCallId);
    } catch (error) {
      if (error.status === 404 || error.status >= 500 || !error.status) return scheduleNext();
      throw error;
    }
    const callDisposition = classifyCallStatus(callStatus.status);
    if (callDisposition === "not_answered" || callDisposition === "cancelled") {
      await repository.updateCallByProviderId({
        provider: "chiefvoice", providerCallId: attempt.providerCallId, status: callStatus.status,
        endedAt: callStatus.ended_at || new Date().toISOString(),
        rawEvent: { EndTime: callStatus.ended_at || null },
      });
      await queue.enqueue("process_call_result", { callAttemptId }, { idempotencyKey: `call-result:${callAttemptId}` });
      return;
    }
    try {
      const postCall = await chiefvoice.getPostCallResult(attempt.providerCallId);
      if (postCall.status === "completed" && postCall.result) {
        const eventId = `poll:${attempt.providerCallId}:analysis-completed`;
        const event = normalizeChiefVoiceWebhook({
          event_id: eventId,
          event: "call.analysis.completed",
          call: { session_id: attempt.providerCallId, started_at: callStatus.started_at, ended_at: postCall.ended_at || callStatus.ended_at || new Date().toISOString() },
          result: postCall.result,
        }, { headerEventId: eventId, headerEventType: "call.analysis.completed" });
        await processChiefVoiceResult({ event, repository, queue });
        return;
      }
      if (postCall.status === "failed") {
        const failure = postCall.failure && typeof postCall.failure === "object" ? postCall.failure : {};
        const transcriptUnavailable = postCall.transcript_status === "no_data"
          || postCall.last_error_type === "NoTranscriptDataError"
          || postCall.decision_reason === "recording_transcription_failed";
        const failureCode = failure.code || postCall.failure_code || postCall.last_error_type || postCall.decision_reason;
        if (isNoAnswerFailureCode(failureCode) || transcriptUnavailable) {
          await repository.updateCallByProviderId({
            provider: "chiefvoice",
            providerCallId: attempt.providerCallId,
            status: "no-answer",
            durationSeconds: callStatus.duration_seconds || callStatus.durationSeconds || null,
            endedAt: callStatus.ended_at || new Date().toISOString(),
            failure: {
              stage: "post_call",
              code: String(failureCode || "no_transcript_data"),
              retryable: transcriptUnavailable || failure.retryable === true,
              attempts: Number.isSafeInteger(failure.attempts) ? failure.attempts : null,
            },
            rawEvent: {
              AnswerTime: callStatus.answered_at || callStatus.answer_time || callStatus.AnswerTime || null,
              EndTime: callStatus.ended_at || null,
            },
          });
          await queue.enqueue("process_call_result", { callAttemptId }, {
            idempotencyKey: `call-result:${callAttemptId}`,
          });
          return;
        }
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
          reason: "chiefvoice_post_call_failed", callAttemptId,
        });
        return;
      }
    } catch (error) {
      if (error.status !== 404 && error.status < 500) throw error;
    }
    await scheduleNext();
  }

  async function syncChiefVoiceArtifacts({ callAttemptId, pollCount = 0 }) {
    const attempt = await repository.getCallAttempt(callAttemptId);
    if (!attempt?.providerCallId || attempt.provider !== "chiefvoice" || !attempt.sessionId) return;
    const retryLater = async () => {
      const maxPolls = Number(process.env.CHIEFVOICE_ARTIFACT_POLL_MAX_ATTEMPTS) || 12;
      if (pollCount >= maxPolls) {
        console.warn(`[attendance-worker] ChiefVoice artifacts remain unavailable attempt=${callAttemptId}`);
        return;
      }
      const nextPoll = pollCount + 1;
      const delayMs = Number(process.env.CHIEFVOICE_ARTIFACT_POLL_INTERVAL_MS) || 30_000;
      await queue.enqueue("sync_chiefvoice_artifacts", { callAttemptId, pollCount: nextPoll }, {
        idempotencyKey: `chiefvoice-artifacts:${callAttemptId}:${nextPoll}`,
        runAt: new Date(Date.now() + delayMs),
      });
    };

    const [statusResult, postCallResult, transcriptResult] = await Promise.allSettled([
      chiefvoice.getCallStatus(attempt.providerCallId),
      chiefvoice.getPostCallResult(attempt.providerCallId),
      chiefvoice.getTranscript(attempt.providerCallId),
    ]);
    for (const result of [statusResult, postCallResult, transcriptResult]) {
      if (result.status === "rejected" && result.reason?.status !== 404) throw result.reason;
    }
    const sources = [
      statusResult.status === "fulfilled" ? statusResult.value : null,
      postCallResult.status === "fulfilled" ? postCallResult.value : null,
      postCallResult.status === "fulfilled" ? postCallResult.value?.result : null,
      postCallResult.status === "fulfilled" ? postCallResult.value?.call : null,
      transcriptResult.status === "fulfilled" ? transcriptResult.value : null,
    ];
    const transcript = extractChiefVoiceTranscript(...sources);
    let transcriptSaved = Boolean(await repository.getTranscriptForCall(callAttemptId));
    if (transcript && !transcriptSaved) {
      const session = await repository.getAttendanceSession(attempt.sessionId);
      const language = sources.map((source) => source?.transcript_language || source?.transcriptLanguage || source?.language)
        .find((value) => typeof value === "string" && value.trim()) || session?.language || "";
      await repository.saveTranscript({
        organizationId: attempt.organizationId,
        sessionId: attempt.sessionId,
        callAttemptId,
        language,
        text: transcript,
      });
      transcriptSaved = true;
    }

    const recordingExpected = process.env.CHIEFVOICE_RECORDING_ALLOWED === "true";
    let recordingSaved = Boolean(attempt.recordingObjectKey);
    let recordingPending = false;
    if (recordingExpected && !recordingSaved) {
      if (!recordings?.storeProviderRecordingBuffer) throw new Error("ChiefVoice recording storage is unavailable");
      try {
        const recording = await chiefvoice.getRecording(attempt.providerCallId);
        const stored = await recordings.storeProviderRecordingBuffer(recording.buffer, {
          organizationId: attempt.organizationId,
          sessionId: attempt.sessionId,
          callAttemptId,
          contentType: recording.contentType,
        });
        await repository.setRecordingObjectKey(callAttemptId, stored.key, stored.contentType);
        recordingSaved = true;
      } catch (error) {
        if (error.status === 404) recordingPending = true;
        else throw error;
      }
    }
    if ((!transcriptSaved || (recordingExpected && !recordingSaved)) && (recordingPending || postCallResult.status === "rejected" || !transcriptSaved)) {
      await retryLater();
    }
  }

  async function syncSarvamArtifacts({ callAttemptId, pollCount = 0 }) {
    const attempt = await repository.getCallAttempt(callAttemptId);
    if (!attempt?.sarvamInteractionId || attempt.provider !== "sarvam" || !attempt.sessionId) return;
    const retryLater = async () => {
      const maxPolls = Number(process.env.SARVAM_ARTIFACT_POLL_MAX_ATTEMPTS) || 12;
      if (pollCount >= maxPolls) {
        console.warn(`[attendance-worker] Sarvam artifacts remain unavailable attempt=${callAttemptId}`);
        return;
      }
      const nextPoll = pollCount + 1;
      const delayMs = Number(process.env.SARVAM_ARTIFACT_POLL_INTERVAL_MS) || 30_000;
      await queue.enqueue("sync_sarvam_artifacts", { callAttemptId, pollCount: nextPoll }, {
        idempotencyKey: `sarvam-artifacts:${callAttemptId}:${nextPoll}`,
        runAt: new Date(Date.now() + delayMs),
      });
    };

    let transcriptSaved = Boolean(await repository.getTranscriptForCall(callAttemptId));
    let transcriptPending = false;
    if (!transcriptSaved) {
      try {
        const response = await chiefvoice.getTranscript(attempt.sarvamInteractionId);
        const transcript = Array.isArray(response?.interaction_transcript)
          ? response.interaction_transcript.map((turn) => {
            if (!turn || typeof turn !== "object") return "";
            const role = String(turn.role || "").trim().slice(0, 20);
            const text = String(turn.en_text || turn.indic_text || turn.text || "").trim();
            return text ? `${role || "speaker"}: ${text}` : "";
          }).filter(Boolean).join("\n").slice(0, 1_000_000) || null
          : extractChiefVoiceTranscript(response);
        if (transcript) {
          const session = await repository.getAttendanceSession(attempt.sessionId);
          await repository.saveTranscript({
            organizationId: attempt.organizationId,
            sessionId: attempt.sessionId,
            callAttemptId,
            language: response?.transcript_language || response?.transcriptLanguage || response?.language || session?.language || "",
            text: transcript,
          });
          transcriptSaved = true;
        } else transcriptPending = true;
      } catch (error) {
        if (error.status === 404) transcriptPending = true;
        else throw error;
      }
    }

    let recordingSaved = Boolean(attempt.recordingObjectKey);
    let recordingPending = false;
    if (!recordingSaved) {
      try {
        if (!recordings?.storeProviderRecordingBuffer) throw new Error("Sarvam recording storage is unavailable");
        const recording = await chiefvoice.getRecording(attempt.sarvamInteractionId);
        const stored = await recordings.storeProviderRecordingBuffer(recording.buffer, {
          organizationId: attempt.organizationId,
          sessionId: attempt.sessionId,
          callAttemptId,
          contentType: recording.contentType,
        });
        await repository.setRecordingObjectKey(callAttemptId, stored.key, stored.contentType);
        recordingSaved = true;
      } catch (error) {
        await repository.markSarvamRecordingAttempt?.(callAttemptId, error);
        if (error.status === 404) recordingPending = true;
        else throw error;
      }
    }
    if (!transcriptSaved || !recordingSaved) {
      if (transcriptPending || recordingPending || !transcriptSaved) await retryLater();
    }
  }

  async function processCallResult({ callAttemptId }) {
    const attempt = await repository.getCallAttempt(callAttemptId);
    if (!attempt || attempt.manualVerification) return;
    const callDisposition = classifyCallStatus(attempt.status);
    if (attempt.callTargetRole === "care_manager") {
      const session = await repository.getAttendanceSession(attempt.sessionId);
      if (!session) return;
      const stageKey = attempt.stage === "check_in" ? "checkIn" : "checkOut";
      const stageContext = session.activeContext?.[stageKey] || {};
      if (callDisposition === "answered") {
        if (session.metadata?.noCaregiverAssigned === true) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: "no_caregiver_assigned_manager_contacted",
            careManagerAttendanceConfirmed: false,
            careManagerSummary: attempt.outcome?.summary || null,
            careManagerAttemptNumber: attempt.attemptNumber,
            callAttemptId,
          });
          await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, {
            idempotencyKey: `evaluate:no-caregiver-manager-contacted:${attempt.sessionId}:${attempt.stage}:${callAttemptId}`,
          });
          return;
        }
        if (attempt.outcome?.careManagerAttendanceConfirmed === true) {
          const parsedEndedAt = new Date(attempt.endedAt || Date.now());
          const endedAt = Number.isFinite(parsedEndedAt.getTime()) ? parsedEndedAt : new Date();
          const callTimeFallback = endedAt.toISOString();
          const reportedAt = attempt.outcome.careManagerReportedAt;
          const attendanceAt = reportedAt && !validateReportedTime(reportedAt, endedAt)
            ? new Date(reportedAt).toISOString()
            : callTimeFallback;
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "confirmed", {
            reason: "care_manager_confirmed_attendance",
            reportedAt: attendanceAt,
            nextCallAt: null,
            careManagerAnsweredAt: attempt.answeredAt || attempt.endedAt || callTimeFallback,
            careManagerAttemptNumber: attempt.attemptNumber,
            callAttemptId,
          });
          await queue.enqueue("deliver_attendance", {
            sessionId: attempt.sessionId, stage: attempt.stage, callAttemptId,
          }, { idempotencyKey: `deliver:${attempt.sessionId}:${attempt.stage}:${callAttemptId}` });
          await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, {
            idempotencyKey: `evaluate:${attempt.sessionId}:care-manager-confirmed:${attempt.stage}`,
          });
          return;
        }
        const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(attempt.organizationId) : {};
        const retrySettings = settings.callRetry || {};
        const maxAttempts = retrySettings.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
        let callbackValue = attempt.outcome?.careManagerCallbackAt
          ?? attempt.outcome?.callback_at
          ?? attempt.outcome?.requestedCallbackAt
          ?? attempt.outcome?.requested_callback_at;
        if (!callbackValue) {
          const transcript = await repository.getTranscriptForCall(callAttemptId);
          callbackValue = inferRequestedCallbackAt(transcript?.text, new Date(attempt.endedAt || Date.now()));
        }
        const isCallbackCall = stageContext.reason === "care_manager_requested_callback";
        const callbackAt = normalizeCallbackTime(callbackValue, new Date(attempt.endedAt || Date.now()));
        if (callbackValue && !callbackAt) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: "care_manager_callback_time_invalid", careManagerAttendanceConfirmed: false,
            careManagerSummary: attempt.outcome?.summary || null, careManagerAttemptNumber: attempt.attemptNumber,
            careManagerMaxAttempts: maxAttempts, callAttemptId,
          });
          return;
        }
        if (callbackAt && callbackAt.getTime() <= Date.now()) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: "care_manager_callback_time_not_future", careManagerAttendanceConfirmed: false,
            careManagerSummary: attempt.outcome?.summary || null, careManagerAttemptNumber: attempt.attemptNumber,
            careManagerMaxAttempts: maxAttempts, callAttemptId,
          });
          return;
        }
        if (callbackAt) {
          const nextNumber = await repository.nextAttemptNumber(attempt.sessionId, attempt.stage, "care_manager");
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "escalated", {
            reason: "care_manager_requested_callback", nextCallAt: callbackAt.toISOString(),
            careManagerAttendanceConfirmed: false, careManagerCallbackAt: callbackAt.toISOString(),
            careManagerAttemptNumber: attempt.consecutiveNoAnswerBefore || 0,
            careManagerNextAttemptNumber: nextNumber, careManagerMaxAttempts: maxAttempts, callAttemptId,
          });
          await queue.enqueue("place_call", {
            sessionId: attempt.sessionId, taskId: taskFor(session, attempt.stage)?.id,
            stage: attempt.stage, attemptNumber: nextNumber, callTargetRole: "care_manager",
            consecutiveNoAnswer: 0,
          }, {
            idempotencyKey: "call:" + attempt.sessionId + ":" + attempt.stage + ":care_manager:callback:" + nextNumber,
            runAt: callbackAt,
          });
          return;
        }
        if (attempt.attemptNumber >= maxAttempts) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: "care_manager_response_unconfirmed", careManagerAttendanceConfirmed: false,
            careManagerReportedAt: attempt.outcome?.careManagerReportedAt || null,
            careManagerReportedOutcome: attempt.outcome?.outcome || null,
            careManagerSummary: attempt.outcome?.summary || null,
            careManagerAttemptNumber: attempt.consecutiveNoAnswerBefore || 0,
            careManagerMaxAttempts: maxAttempts, callAttemptId,
          });
          return;
        }
        const initialMinutes = retrySettings.initialMinutes ?? retry.initialMinutes ?? 3;
        const multiplier = retrySettings.multiplier ?? retry.multiplier ?? 1.2;
        const maxMinutes = retrySettings.maxMinutes ?? retry.maxMinutes ?? 30;
        const runAt = new Date(Date.now() + backoffMilliseconds(attempt.attemptNumber, {
          initialMs: initialMinutes * 60_000, multiplier, maxMs: maxMinutes * 60_000,
        }));
        const nextNumber = await repository.nextAttemptNumber(attempt.sessionId, attempt.stage, "care_manager");
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "escalated", {
          reason: isCallbackCall ? "care_manager_retry_after_callback" : "care_manager_retry_after_unconfirmed_response",
          nextCallAt: runAt.toISOString(), careManagerAttendanceConfirmed: false,
          careManagerReportedAt: attempt.outcome?.careManagerReportedAt || null,
          careManagerReportedOutcome: attempt.outcome?.outcome || null,
          careManagerSummary: attempt.outcome?.summary || null, careManagerAttemptNumber: attempt.attemptNumber,
          careManagerNextAttemptNumber: nextNumber, careManagerMaxAttempts: maxAttempts, callAttemptId,
        });
        await queue.enqueue("place_call", {
          sessionId: attempt.sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage,
          attemptNumber: nextNumber, callTargetRole: "care_manager",
        }, {
          idempotencyKey: `call:${attempt.sessionId}:${attempt.stage}:care_manager:${nextNumber}`, runAt,
        });
        return;
      }
      if (callDisposition === "not_answered" || callDisposition === "cancelled") {
        const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(attempt.organizationId) : {};
        const retrySettings = settings.callRetry || {};
        const maxAttempts = retrySettings.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
        const noAnswerCount = (attempt.consecutiveNoAnswerBefore || 0) + 1;
        if (noAnswerCount >= maxAttempts) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "unresolved", {
            reason: "care_manager_retry_limit_reached", careManagerAttemptNumber: noAnswerCount,
            careManagerMaxAttempts: maxAttempts, callAttemptId,
          });
          await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, {
            idempotencyKey: `evaluate:${attempt.sessionId}:care-manager-unresolved:${attempt.stage}`,
          });
          return;
        }
        const initialMinutes = retrySettings.initialMinutes ?? retry.initialMinutes ?? 3;
        const multiplier = retrySettings.multiplier ?? retry.multiplier ?? 1.2;
        const maxMinutes = retrySettings.maxMinutes ?? retry.maxMinutes ?? 30;
        const runAt = new Date(Date.now() + backoffMilliseconds(noAnswerCount - 1, {
          initialMs: initialMinutes * 60_000, multiplier, maxMs: maxMinutes * 60_000,
        }));
        const nextNumber = await repository.nextAttemptNumber(attempt.sessionId, attempt.stage, "care_manager");
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "escalated", {
          reason: "care_manager_retry", nextCallAt: runAt.toISOString(), careManagerAttemptNumber: noAnswerCount,
          careManagerMaxAttempts: maxAttempts, callAttemptId,
        });
        const session = await repository.getAttendanceSession(attempt.sessionId);
        await queue.enqueue("place_call", {
          sessionId: attempt.sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage,
          attemptNumber: nextNumber, callTargetRole: "care_manager", consecutiveNoAnswer: noAnswerCount,
        }, {
          idempotencyKey: `call:${attempt.sessionId}:${attempt.stage}:care_manager:${nextNumber}`, runAt,
        });
      }
      return;
    }
    if (callDisposition === "cancelled") {
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
        reason: "chiefvoice_call_cancelled", callAttemptId,
      });
      return;
    }
    if (callDisposition === "not_answered") {
      if (attempt.failure?.stage !== "post_call" && attempt.failure && !isNoAnswerFailureCode(attempt.failure.code)) {
        const maxTechnicalAttempts = Math.max(1, Number(process.env.CHIEFVOICE_CALL_FAILURE_MAX_ATTEMPTS) || 2);
        if (!attempt.failure.retryable || attempt.attemptNumber >= maxTechnicalAttempts) {
          await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", {
            reason: "chiefvoice_call_failed", failureCode: attempt.failure.code,
            failureRetryable: attempt.failure.retryable, failureAttempts: attempt.failure.attempts, callAttemptId,
          });
          await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, {
            idempotencyKey: `evaluate:${attempt.sessionId}:call-failed:${callAttemptId}`,
          });
          return;
        }
        const settings = repository.getOrganizationCallSettings
          ? await repository.getOrganizationCallSettings(attempt.organizationId) : {};
        const delayMinutes = settings.callRetry?.initialMinutes ?? retry.initialMinutes ?? 3;
        const runAt = new Date(Date.now() + Math.max(1, Number(delayMinutes)) * 60_000);
        const session = await repository.getAttendanceSession(attempt.sessionId);
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "retry", {
          reason: "chiefvoice_call_failed_retry", failureCode: attempt.failure.code, nextCallAt: runAt.toISOString(),
        });
        await queue.enqueue("place_call", {
          sessionId: attempt.sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage,
          attemptNumber: attempt.attemptNumber + 1, callTargetRole: "employee", consecutiveNoAnswer: attempt.consecutiveNoAnswerBefore || 0,
          technicalFailureRetry: true,
        }, { idempotencyKey: `call:${attempt.sessionId}:${attempt.stage}:employee:${attempt.attemptNumber + 1}`, runAt });
        return;
      }
      const noAnswerCount = (attempt.consecutiveNoAnswerBefore || 0) + 1;
      const organizationSettings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(attempt.organizationId) : {};
      const retrySettings = organizationSettings.callRetry || {};
      const initialMinutes = retrySettings.initialMinutes ?? retry.initialMinutes ?? 3;
      const multiplier = retrySettings.multiplier ?? retry.multiplier ?? 1.2;
      const maxMinutes = retrySettings.maxMinutes ?? retry.maxMinutes ?? 30;
      const maxConsecutiveNoAnswer = retrySettings.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
      const config = { initialMs: initialMinutes * 60_000, multiplier, maxMs: maxMinutes * 60_000 };
      if (noAnswerCount >= maxConsecutiveNoAnswer) {
        await repository.setStageStatus(attempt.sessionId, attempt.stage, "not_answered", { reason: "consecutive_no_answer_limit_reached", consecutiveNoAnswer: noAnswerCount });
        await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, { idempotencyKey: `evaluate:${attempt.sessionId}:not-answered:${attempt.stage}` });
        return;
      }
      const runAt = new Date(Date.now() + backoffMilliseconds(attempt.attemptNumber, config));
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "retry", { reason: "not_answered", nextCallAt: runAt.toISOString(), caregiverAttemptNumber: attempt.attemptNumber });
      const session = await repository.getAttendanceSession(attempt.sessionId);
      await queue.enqueue("place_call", { sessionId: attempt.sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage, attemptNumber: attempt.attemptNumber + 1, consecutiveNoAnswer: noAnswerCount }, {
        idempotencyKey: `call:${attempt.sessionId}:${attempt.stage}:employee:${attempt.attemptNumber + 1}`, runAt,
      });
      return;
    }
    if (callDisposition !== "answered") return;
    if (!attempt.outcome) {
      // The call-completed event can arrive before ChiefVoice finishes its
      // separate post-call analysis. The placement workflow already polls for
      // that result; don't expose a premature Review while that poll is active.
      if (["chiefvoice", "sarvam"].includes(attempt.provider) && attempt.providerCallId) return;
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", { reason: "chiefvoice_post_call_result_missing", callAttemptId });
      await queue.enqueue("evaluate_session", { sessionId: attempt.sessionId, stage: attempt.stage }, { idempotencyKey: `evaluate:${attempt.sessionId}:missing-result:${callAttemptId}` });
      return;
    }
    await queue.enqueue("evaluate_attendance", { sessionId: attempt.sessionId, callAttemptId }, { idempotencyKey: `decision:${callAttemptId}` });
  }

  async function extractIntent({ callAttemptId, transcriptPollCount = 0 }) {
    const attempt = await repository.getCallAttempt(callAttemptId);
    if (!attempt || attempt.manualVerification) return;
    const session = await repository.getAttendanceSession(attempt.sessionId);
    if (!session || !attempt.outcome) {
      await repository.setStageStatus(attempt.sessionId, attempt.stage, "review", { reason: "chiefvoice_post_call_result_missing", callAttemptId });
      return;
    }
    const outcome = { ...attempt.outcome };
    let transcriptRecord = await repository.getTranscriptForCall(callAttemptId);
    let transcriptText = String(transcriptRecord?.text || "").trim();
    if (!transcriptText && attempt.provider === "chiefvoice" && attempt.providerCallId) {
      try {
        const transcriptResult = await chiefvoice.getTranscript(attempt.providerCallId);
        transcriptText = extractChiefVoiceTranscript(transcriptResult) || "";
        if (transcriptText) {
          await repository.saveTranscript({
            organizationId: attempt.organizationId,
            sessionId: attempt.sessionId,
            callAttemptId,
            language: transcriptResult?.transcript_language || transcriptResult?.language || session.language || "",
            text: transcriptText,
          });
        }
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    if (!transcriptText) {
      const maxTranscriptPolls = attempt.provider === "sarvam" ? 0 : Math.max(0, Number(process.env.CHIEFVOICE_TRANSCRIPT_POLL_MAX_ATTEMPTS) || 3);
      if (transcriptPollCount < maxTranscriptPolls) {
        const pollIntervalMs = Math.max(1_000, Number(process.env.CHIEFVOICE_TRANSCRIPT_POLL_INTERVAL_MS) || 15_000);
        await queue.enqueue("extract_intent", { callAttemptId, transcriptPollCount: transcriptPollCount + 1 }, {
          idempotencyKey: `extract:${callAttemptId}:transcript:${transcriptPollCount + 1}`,
          runAt: new Date(Date.now() + pollIntervalMs),
        });
        return;
      }
    }
    const noCallerSpeech = ["chiefvoice", "sarvam"].includes(attempt.provider) && !hasCallerSpeechTranscript(transcriptText);
    if (noCallerSpeech) {
      // A completed/answered call with only the agent's greeting (or with no
      // saved transcript after bounded polling) is operationally a no-answer.
      outcome.employeeIntent = "no_human_answer";
      outcome.requestedCallbackAt = null;
      outcome.exceptionCode = null;
    }
    const endedAt = new Date(attempt.endedAt || attempt.updatedAt || Date.now());
    const callEndedAt = Number.isFinite(endedAt.getTime()) ? endedAt.toISOString() : new Date().toISOString();
    const now = new Date(callEndedAt);
    const stageTimeField = attempt.stage === "check_in" ? "reportedArrivalTime" : "reportedDepartureTime";
    const stageTimeMentionedField = attempt.stage === "check_in" ? "reportedArrivalTimeMentioned" : "reportedDepartureTimeMentioned";
    const scheduledStageTime = attempt.stage === "check_in" ? session.scheduledStartAt : session.scheduledEndAt;
    const stageKey = attempt.stage === "check_in" ? "checkIn" : "checkOut";
    const stageContext = session.activeContext?.[stageKey] || {};
    const isCallbackCall = Boolean(stageContext.lastCallbackAt || stageContext.reason === "employee_requested_callback");
    const reportedTimeError = noCallerSpeech ? null : validateReportedTime(outcome[stageTimeField], now);
    if (reportedTimeError === "reported_time_invalid") {
      // A malformed optional extraction should not invalidate an otherwise
      // confirmed call. Treat it as absent and use a safe backend timestamp.
      outcome[stageTimeField] = null;
      outcome[stageTimeMentionedField] = false;
      outcome[`${stageTimeField}Source`] = "invalid_reported_time_fallback";
    } else if (reportedTimeError === "future_reported_time") {
      const confirmedStageIntent = attempt.stage === "check_in"
        ? outcome.employeeIntent === "arrival_confirmed"
        : outcome.employeeIntent === "departure_confirmed";
      outcome.summary = `${outcome.summary || ""} Future time reported: ${outcome[stageTimeField]}.`.trim();
      if (confirmedStageIntent && !outcome.exceptionCode && !noCallerSpeech) {
        outcome.futureReportedTime = true;
      } else {
        outcome.exceptionCode = reportedTimeError;
        outcome.employeeIntent = "unclear";
      }
    }
    if (!reportedTimeError || reportedTimeError === "reported_time_invalid") {
      if (outcome.employeeIntent === (attempt.stage === "check_in" ? "arrival_confirmed" : "departure_confirmed") && outcome[stageTimeMentionedField] === false) {
        if (attempt.stage === "check_out") {
          // Checkout requires the caregiver's actual departure time. A
          // scheduled time or call-end time is not evidence of when they left.
          outcome[stageTimeField] = null;
          outcome[stageTimeMentionedField] = false;
          outcome.exceptionCode = "reported_departure_time_missing";
          outcome.employeeIntent = "unclear";
        } else {
          const scheduledDate = !isCallbackCall && scheduledStageTime ? new Date(scheduledStageTime) : null;
          const safeScheduledDate = scheduledDate && Number.isFinite(scheduledDate.getTime()) && scheduledDate <= now ? scheduledDate : null;
          outcome[stageTimeField] = safeScheduledDate ? safeScheduledDate.toISOString() : callEndedAt;
          outcome[`${stageTimeField}Source`] = safeScheduledDate ? "scheduled_time_fallback" : isCallbackCall ? "callback_call_time_fallback" : "call_time_fallback";
          const fallbackTimeError = validateReportedTime(outcome[stageTimeField], now);
          if (fallbackTimeError) {
            outcome.exceptionCode = fallbackTimeError === "future_reported_time" ? "scheduled_time_in_future" : fallbackTimeError;
            outcome.employeeIntent = "unclear";
          }
        }
      }
    }
    if (noCallerSpeech) {
      outcome[stageTimeField] = null;
      outcome[stageTimeMentionedField] = false;
    }
    await repository.saveCallOutcome(callAttemptId, outcome);
    await queue.enqueue("evaluate_attendance", { sessionId: session.id, callAttemptId }, { idempotencyKey: `decision:${callAttemptId}` });
  }

  async function evaluateAttendance({ sessionId, callAttemptId }) {
    const session = await repository.getAttendanceSession(sessionId);
    if (!session || session.sessionStatus === "completed") return;
    if (callAttemptId) {
      const attempt = await repository.getCallAttempt(callAttemptId);
      if (!attempt || attempt.manualVerification) return;
      const outcome = { ...(attempt.outcome || {}) };
      if (!outcome.requestedCallbackAt && ["will_arrive_later", "still_on_duty"].includes(outcome.employeeIntent)) {
        const transcript = await repository.getTranscriptForCall(callAttemptId);
        const referenceDate = new Date(attempt.endedAt || Date.now());
        outcome.requestedCallbackAt = inferRequestedCallbackAt(transcript?.text, referenceDate);
        if (outcome.requestedCallbackAt) {
          await repository.saveCallOutcome(callAttemptId, outcome);
        }
      }
      let decision = chooseAttendanceAction(attempt.stage, outcome);
      if (decision.action === "retry_no_answer" && attempt.provider === "sarvam") {
        const transcript = await repository.getTranscriptForCall(callAttemptId);
        const qualityReason = classifyTranscriptQuality(transcript?.text, outcome, attempt.durationSeconds);
        if (qualityReason && /\bCALL_QUALITY\s*:/i.test(String(outcome.summary || ""))) decision = { action: "review", reason: "unclear" };
      }
      if (decision.action === "retry_no_answer") {
        const noAnswerCount = (attempt.consecutiveNoAnswerBefore || 0) + 1;
        const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(session.organizationId) : {};
        const retrySettings = settings.callRetry || {};
        const maxConsecutiveNoAnswer = retrySettings.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
        if (noAnswerCount >= maxConsecutiveNoAnswer) {
          await repository.setStageStatus(sessionId, attempt.stage, "not_answered", {
            reason: "automated_answer_no_human_retry_limit_reached", consecutiveNoAnswer: noAnswerCount, callAttemptId,
          });
          await queue.enqueue("evaluate_session", { sessionId, stage: attempt.stage }, {
            idempotencyKey: `evaluate:automated-answer-limit:${sessionId}:${attempt.stage}`,
          });
        } else {
          const initialMinutes = retrySettings.initialMinutes ?? retry.initialMinutes ?? 3;
          const multiplier = retrySettings.multiplier ?? retry.multiplier ?? 1.2;
          const maxMinutes = retrySettings.maxMinutes ?? retry.maxMinutes ?? 30;
          const runAt = new Date(Date.now() + backoffMilliseconds(attempt.attemptNumber, {
            initialMs: initialMinutes * 60_000, multiplier, maxMs: maxMinutes * 60_000,
          }));
          const nextNumber = await repository.nextAttemptNumber(sessionId, attempt.stage);
          await repository.setStageStatus(sessionId, attempt.stage, "retry", {
            reason: "automated_answer_no_human_retry", nextCallAt: runAt.toISOString(), consecutiveNoAnswer: noAnswerCount, callAttemptId,
          });
          await queue.enqueue("place_call", {
            sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage,
            attemptNumber: nextNumber, callTargetRole: "employee", consecutiveNoAnswer: noAnswerCount,
          }, { idempotencyKey: `call:${sessionId}:${attempt.stage}:employee:${nextNumber}`, runAt });
        }
      } else if (decision.action === "confirm_stage") {
        const futureReportedTime = outcome.futureReportedTime === true;
        await repository.setStageStatus(sessionId, attempt.stage, "confirmed", {
          reportedAt: decision.reportedAt, nextCallAt: null, callAttemptId,
          reason: futureReportedTime ? "future_reported_time" : null,
          reportedFutureTime: futureReportedTime ? decision.reportedAt : null,
        });
        await queue.enqueue("deliver_attendance", { sessionId, stage: attempt.stage, callAttemptId }, {
          idempotencyKey: `deliver:${sessionId}:${attempt.stage}:${callAttemptId}`,
        });
      } else if (decision.action === "follow_up") {
        if (!decision.runAt) {
          await repository.setStageStatus(sessionId, attempt.stage, "review", { reason: "callback_time_unclear", callAttemptId });
        } else {
          const runAt = normalizeCallbackTime(decision.runAt);
          if (!runAt) {
            await repository.setStageStatus(sessionId, attempt.stage, "review", { reason: "callback_time_invalid", callAttemptId });
          } else {
            const nextNumber = await repository.nextAttemptNumber(sessionId, attempt.stage);
            // Honor the explicit absolute callback time returned by ChiefVoice.
            // Capping a check-in callback at the scheduled check-out time
            // silently changed the caregiver's requested delay.
            const callbackAt = runAt;
            await repository.setStageStatus(sessionId, attempt.stage, "follow_up", { reason: "employee_requested_callback", nextCallAt: callbackAt.toISOString(), callAttemptId });
            await queue.enqueue("place_call", { sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage, attemptNumber: nextNumber, consecutiveNoAnswer: 0 }, {
              idempotencyKey: `call:${sessionId}:${attempt.stage}:employee:${nextNumber}`, runAt: callbackAt,
            });
          }
        }
      } else if (decision.action === "review") {
        const transcript = await repository.getTranscriptForCall(callAttemptId);
        const qualityReason = classifyTranscriptQuality(transcript?.text, outcome, attempt.durationSeconds);
        const explicitlyQualityMarked = /\bCALL_QUALITY\s*:/i.test(String(outcome.summary || ""));
        const uncertainAttendance = (outcome.employeeIntent === "unclear" && !outcome.exceptionCode)
          || (explicitlyQualityMarked && outcome.employeeIntent !== "wrong_assignment");
        const stageKey = attempt.stage === "check_in" ? "checkIn" : "checkOut";
        const stageContext = session.activeContext?.[stageKey] || {};
        if (qualityReason && uncertainAttendance && attempt.provider === "sarvam" && attempt.callTargetRole === "employee") {
          if (stageContext.audioQualityRetryUsed === true) {
            await repository.setStageStatus(sessionId, attempt.stage, "review", {
              reason: "audio_quality_retry_exhausted", audioQualityReason: qualityReason, callAttemptId,
            });
          } else {
            const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(session.organizationId) : {};
            const delayMinutes = Math.max(1, Number(settings.callRetry?.qualityRetryMinutes) || 2);
            const runAt = new Date(Date.now() + delayMinutes * 60_000);
            const nextNumber = await repository.nextAttemptNumber(sessionId, attempt.stage);
            await repository.setStageStatus(sessionId, attempt.stage, "retry", {
              reason: "audio_quality_retry", audioQualityReason: qualityReason, audioQualityRetryUsed: true,
              nextCallAt: runAt.toISOString(), callAttemptId,
            });
            await queue.enqueue("place_call", {
              sessionId, taskId: taskFor(session, attempt.stage)?.id, stage: attempt.stage,
              attemptNumber: nextNumber, callTargetRole: "employee", consecutiveNoAnswer: 0,
              technicalFailureRetry: true, qualityRetryReason: qualityReason,
            }, { idempotencyKey: `call:${sessionId}:${attempt.stage}:quality:${nextNumber}`, runAt });
          }
        } else {
          const reviewContext = { reason: decision.reason, callAttemptId };
          if (decision.reason === "future_reported_time") {
            reviewContext.reportedFutureTime = attempt.stage === "check_in"
              ? outcome.reportedArrivalTime || null
              : outcome.reportedDepartureTime || null;
          }
          await repository.setStageStatus(sessionId, attempt.stage, "review", reviewContext);
        }
      } else {
        await repository.setStageStatus(sessionId, attempt.stage, "review", { reason: decision.reason, callAttemptId });
      }
    }

    const current = await repository.getAttendanceSession(sessionId);
    if (current.checkInStatus === "confirmed" && current.checkOutStatus === "confirmed") {
      await repository.markSessionCompleted(sessionId);
    } else {
    const terminal = new Set(["confirmed", "missed", "not_answered", "escalated", "unresolved", "review"]);
      const bothStagesSettled = terminal.has(current.checkInStatus) && terminal.has(current.checkOutStatus);
      if (bothStagesSettled) await repository.markSessionException(sessionId);
    }

  }

  async function deliverAttendance({ sessionId, stage, callAttemptId }, { job } = {}) {
    const session = await repository.getAttendanceSession(sessionId);
    if (!session || !["check_in", "check_out"].includes(stage) || !callAttemptId) return;
    const submission = await repository.getAthulyaAttendanceSubmissionForEvent(sessionId, stage);
    if (submission && submission.status !== "synced") {
      if (!athulyaAttendanceClient) throw new Error("Athulya attendance client is not configured");
      const claimed = await repository.startAthulyaAttendanceSubmission(submission.id);
      if (!claimed) throw new Error("Athulya attendance submission is already being processed");
      if (claimed) {
        try {
          const result = await athulyaAttendanceClient.sendAttendance({
            organizationId: submission.organizationId,
            scheduleId: submission.scheduleId,
            type: submission.eventType,
            timing: submission.eventAt,
            idempotencyKey: submission.idempotencyKey,
            expectedSourceMode: session.metadata?.athulyaConnectionMode,
          });
          await repository.finishAthulyaAttendanceSubmission(submission.id, {
            statusCode: result.status,
            responseBody: result.body,
            externalReference: result.body?.schedule_id,
          });
        } catch (error) {
          await repository.failAthulyaAttendanceSubmission(submission.id, {
            statusCode: error.statusCode || null,
            errorMessage: error.message,
            terminal: Boolean(job && job.attempts >= job.max_attempts),
          });
          throw error;
        }
      }
    }
    const payload = await repository.buildBackendAttendancePayload(sessionId, stage, callAttemptId);
    if (!payload) return;
    const result = await backend.sendAttendance(payload, {
      idempotencyKey: `attendance:${sessionId}:${stage}:${callAttemptId}`,
    });
    await repository.markBackendDelivered(sessionId, stage, result);
  }

  async function evaluateSession({ sessionId, stage }) {
    const session = await repository.getAttendanceSession(sessionId);
    if (!session) return;
    const stageStatus = stage === "check_out" ? session.checkOutStatus : session.checkInStatus;
    if (stageStatus === "not_answered") {
      const settings = await repository.getOrganizationCallSettings(session.organizationId);
      const escalation = settings.unansweredCallEscalation || "call_care_manager";
      const maxNoAnswer = settings.callRetry?.maxConsecutiveNoAnswer ?? retry.maxConsecutiveNoAnswer ?? 3;
      const stageKey = stage === "check_out" ? "checkOut" : "checkIn";
      const careManagerEscalationAttempts = Number(session.activeContext?.[stageKey]?.careManagerEscalationAttempts || 0) + 1;
      await repository.setStageStatus(sessionId, stage, "not_answered", {
        reason: "consecutive_no_answer_limit_reached",
        careManagerEscalationAttempts,
        careManagerNotified: false,
      });
      const patient = session.patient || {};
      const stageLabel = stage === "check_out" ? "check-out" : "check-in";
      const notifications = await repository.notifyCareManagerForPatient({
        organizationId: session.organizationId,
        assignmentId: session.assignmentId,
        patientId: patient.id,
        patientUhid: patient.patientUhid || patient.uhid,
        careManagerExternalId: session.metadata?.careManagerId,
        title: `Unanswered ${stageLabel} calls`,
        message: `${session.employee?.name || "Assigned staff"} did not answer ${maxNoAnswer} ${stageLabel} calls for ${patient.name || "the assigned patient"}. Please follow up.`,
        referenceType: "attendance_stage",
        referenceId: `${session.id}:${stage}`,
        type: escalation === "call_care_manager" ? "care_manager_call_log" : "unanswered_call",
      });
      let careManagerNotified = notifications.some((manager) => manager.notificationCreated === true);
      if (escalation === "call_care_manager") {
        const managers = [...notifications];
        const sessionManagerPhone = normalizeIndianMobile(session.metadata?.careManagerPhone);
        if (sessionManagerPhone && !managers.some((manager) => normalizeIndianMobile(manager.careManagerPhone) === sessionManagerPhone)) {
          managers.push({
            id: session.metadata?.careManagerId || session.assignmentId,
            careManagerName: session.metadata?.careManagerName || "Assigned care manager",
            careManagerPhone: sessionManagerPhone,
          });
        }
        const manager = managers.find((candidate) => normalizeIndianMobile(candidate.careManagerPhone));
        const managerPhone = normalizeIndianMobile(manager?.careManagerPhone || sessionManagerPhone);
        if (!managerPhone) {
          await repository.setStageStatus(sessionId, stage, "unresolved", {
            reason: "care_manager_phone_unavailable", consecutiveNoAnswer: maxNoAnswer,
            careManagerAttemptNumber: 0, careManagerMaxAttempts: maxNoAnswer,
          });
        } else {
          const nextNumber = await repository.nextAttemptNumber(sessionId, stage, "care_manager");
          await repository.setStageStatus(sessionId, stage, "escalated", {
            reason: "care_manager_call_started", nextCallAt: new Date().toISOString(),
            careManagerName: manager?.careManagerName || manager?.displayName || manager?.name || session.metadata?.careManagerName || "Care Manager",
            careManagerId: manager?.id || session.metadata?.careManagerId || null,
            careManagerAttemptNumber: 0, careManagerMaxAttempts: maxNoAnswer,
          });
          await queue.enqueue("place_call", {
            sessionId, taskId: taskFor(session, stage)?.id, stage, attemptNumber: nextNumber,
            callTargetRole: "care_manager",
          }, { idempotencyKey: `call:${sessionId}:${stage}:care_manager:${nextNumber}` });
          careManagerNotified = true;
        }
      } else if (careManagerNotified) {
        const recipients = notifications.filter((manager) => manager.notificationCreated === true).length;
        console.info(`[attendance-worker] care-manager platform notification created session=${session.id} stage=${stage} recipients=${recipients}`);
      }
      if (escalation !== "call_care_manager") await repository.setStageStatus(sessionId, stage, "not_answered", {
        reason: "consecutive_no_answer_limit_reached", consecutiveNoAnswer: maxNoAnswer,
        careManagerNotified, careManagerEscalationAttempts,
      });
    }
    const terminal = new Set(["confirmed", "missed", "not_answered", "escalated", "unresolved", "review"]);
    if (terminal.has(session.checkInStatus) && terminal.has(session.checkOutStatus)
      && (session.checkInStatus !== "confirmed" || session.checkOutStatus !== "confirmed")) {
      await repository.markSessionException(sessionId);
    }
  }

  // ChiefVoice owns live conversation and structured post-call extraction.
  // This worker retains deterministic attendance policy, retries and delivery.
  return {
    place_call: placeCall,
    poll_chiefvoice_call: pollChiefVoiceCall,
    sync_chiefvoice_artifacts: syncChiefVoiceArtifacts,
    sync_sarvam_artifacts: syncSarvamArtifacts,
    process_call_result: processCallResult,
    extract_intent: extractIntent,
    evaluate_attendance: evaluateAttendance,
    evaluate_session: evaluateSession,
    deliver_attendance: deliverAttendance,
    ...additionalHandlers,
  };
}

module.exports = { createAttendanceHandlers, classifyCallStatus, chooseAttendanceAction, normalizeCallbackTime, inferRequestedCallbackAt, chiefVoiceTemplateScenario };
