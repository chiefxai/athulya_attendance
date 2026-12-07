"use strict";
const { retryCountForStage } = require("../domain/attendance/retry-policy");

function createScheduledMaintenanceHandler({ repository, queue, callRetry, scheduleClient = null }) {
  return async function scheduledMaintenance() {
    if (!queue.nativePublisher && repository.purgeExpiredTranscripts) await repository.purgeExpiredTranscripts(500);
    if (repository.releaseRejectedCallPlacementReservations) {
      const recovered = await repository.releaseRejectedCallPlacementReservations({ olderThanMinutes: 1, limit: 100 });
      if (recovered) {
        console.info("[attendance-worker] rejected placement reservations released", { count: recovered });
      }
    }
    if (repository.expireStaleUnansweredCallAttempts) {
      const olderThanMinutes = Math.max(1, Number(process.env.CALL_STALE_NO_ANSWER_MINUTES) || 20);
      const recovered = await queue.transaction(async (client) => {
        const attempts = await repository.expireStaleUnansweredCallAttempts({ olderThanMinutes, limit: 100, client });
        for (const attempt of attempts) {
          await queue.enqueue("process_call_result", { callAttemptId: attempt.callAttemptId }, {
            idempotencyKey: `call-result:${attempt.callAttemptId}`, client,
          });
        }
        return attempts;
      });
      if (recovered.length) {
        console.info("[attendance-worker] stale unanswered calls recovered", {
          count: recovered.length, olderThanMinutes,
        });
      }
    }
    if (!queue.nativePublisher && repository.expireStaleSarvamCalls) {
      const olderThanMinutes = Math.max(1, Number(process.env.CALL_STALE_NO_ANSWER_MINUTES) || 20);
      const unknown = await queue.transaction(client =>
        repository.expireStaleSarvamCalls({ olderThanMinutes, limit: 100, client }));
      if (unknown.length) console.warn("[attendance-worker] Sarvam terminal results require reconciliation", { count: unknown.length });
    }
    if (queue.nativePublisher && repository.listNativeCallsNeedingVerification) {
      const missing = await repository.listNativeCallsNeedingVerification(100);
      for (const attempt of missing) await queue.enqueue("verify_call", { callAttemptId: attempt.id, check: 0 }, { idempotencyKey: `verify-call:${attempt.id}:0` });
    }
    if (scheduleClient) {
      const pendingSchedules = await queue.claimScheduleOutbox(50);
      for (const pending of pendingSchedules) {
        try {
          if (pending.action === "delete") await scheduleClient.cancelCall({ jobId: pending.job_id });
          else await scheduleClient.scheduleCall({ jobId: pending.job_id, runAt: pending.run_at });
          await queue.markScheduleOutboxDelivered(pending.job_id, pending.action);
        } catch (error) {
          await queue.markScheduleOutboxFailed(pending.job_id, error, pending.attempts);
          console.error("[attendance-worker] EventBridge schedule outbox delivery failed", {
            jobId: String(pending.job_id), action: pending.action,
            code: String(error.code || "schedule_delivery_failed").slice(0, 40),
          });
        }
      }

      // Re-upsert the future schedule set periodically so manual deletion or
      // a lost control-plane acknowledgement is repaired from PostgreSQL.
      const futureSchedules = await queue.listFutureJobsNeedingSchedule(50);
      for (const scheduled of futureSchedules) {
        try {
          await scheduleClient.scheduleCall({ jobId: scheduled.id, runAt: scheduled.run_at });
          await queue.markScheduleOutboxDelivered(scheduled.id, "upsert");
        } catch (error) {
          await queue.markScheduleOutboxFailed(scheduled.id, error, 1);
          console.error("[attendance-worker] EventBridge schedule reconciliation failed", {
            jobId: String(scheduled.id), code: String(error.code || "schedule_delivery_failed").slice(0, 40),
          });
        }
      }
    }

    const dueCalls = await repository.listDueFollowUpCalls(100);
    for (const due of dueCalls) {
      if (due.hasRunningJob || due.hasPendingDispatch) continue;
      // Existing queued jobs own their attempt number and retry budget.
      if (due.queuedJobId) { await queue.reschedule(due.queuedJobId, new Date()); continue; }
      const noAnswerCount = due.lastAttemptStatus === "scheduled" ? due.lastNoAnswerBefore : retryCountForStage(due);
      const settings = repository.getOrganizationCallSettings ? await repository.getOrganizationCallSettings(due.organizationId) : {};
      const retryLimit = settings.callRetry?.maxConsecutiveNoAnswer || (due.callTargetRole === "care_manager" && due.careManagerMaxAttempts) || callRetry.maxConsecutiveNoAnswer || 3;
      if (due.callTargetRole === "care_manager" && noAnswerCount >= retryLimit) {
        await repository.setStageStatus(due.sessionId, due.stage, "unresolved", {
          reason: "care_manager_retry_limit_reached", careManagerAttemptNumber: noAnswerCount,
          careManagerMaxAttempts: retryLimit,
        });
        continue;
      }
      if (due.callTargetRole !== "care_manager" && due.reason !== "employee_requested_callback" && noAnswerCount >= retryLimit) {
        await repository.setStageStatus(due.sessionId, due.stage, "not_answered", {
          reason: "consecutive_no_answer_limit_reached", consecutiveNoAnswer: noAnswerCount,
        });
        await queue.enqueue("evaluate_session", { sessionId: due.sessionId, stage: due.stage }, {
          idempotencyKey: `evaluate:${due.sessionId}:not-answered:${due.stage}`,
        });
        continue;
      }
      // Never advance numbering based on dispatch jobs; only real attempt
      // records can advance the sequence. A scheduled attempt is reused.
      const attemptNumber = due.lastAttemptStatus === "scheduled" ? due.maxCallAttempt : due.maxCallAttempt + 1;
      const consecutiveNoAnswer = noAnswerCount;
      const payload = {
        sessionId: due.sessionId, taskId: due.taskId, stage: due.stage, attemptNumber,
        callTargetRole: due.callTargetRole, consecutiveNoAnswer,
        technicalFailureRetry: due.reason === "chiefvoice_call_failed_retry",
      };
      await queue.enqueue("place_call", payload, {
        idempotencyKey: `call:${due.sessionId}:${due.stage}:${due.callTargetRole}:${attemptNumber}`,
        runAt: new Date(),
      });
    }
    const pendingEscalations = await repository.listPendingCareManagerEscalations(100);
    for (const pending of pendingEscalations) {
      await queue.enqueue("evaluate_session", { sessionId: pending.sessionId, stage: pending.stage }, {
        idempotencyKey: `evaluate:${pending.sessionId}:care-manager-recovery:${pending.stage}`,
      });
    }
  };
}

module.exports = { createScheduledMaintenanceHandler };
