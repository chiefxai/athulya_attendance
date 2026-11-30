"use strict";

const { latestDueAthulyaSyncSlot } = require("../infrastructure/integrations/athulya-platform");

function createScheduledMaintenanceHandler({ repository, queue, callRetry }) {
  return async function scheduledMaintenance() {
    const organizations = process.env.NODE_ENV === "production" && !process.env.AWS_SCHEDULE_MANAGER_URL
      ? []
      : await repository.listAutoSyncAthulyaIntegrations();
    for (const integration of organizations) {
      const slot = latestDueAthulyaSyncSlot(new Date(), {
        timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata",
        enabledAt: integration.autoSyncEnabledAt,
      });
      if (!slot) continue;
      if (integration.lastAutoSyncSlot && integration.lastAutoSyncSlot >= slot.key
          && !await repository.hasRecoverableAthulyaSyncRun(integration.organizationId, slot.key)) continue;
      const scope = integration.autoSyncScope || "all";
      const scopeId = String(integration.autoSyncScopeId || "").trim();
      const scheduleDate = slot.key.slice(0, 10);
      if (scope !== "all" && !scopeId) {
        console.error(`[attendance-worker] skipping automatic Athulya sync: missing ${scope} ID organization=${integration.organizationId}`);
        continue;
      }
      const filters = {
        from_date: scheduleDate,
        to_date: scheduleDate,
        ...(scope === "branch" ? { branch_id: scopeId }
          : scope === "care_manager" ? { care_manager_id: scopeId } : {}),
      };
      await queue.transaction(async (client) => {
        const runId = await repository.enqueueScheduledAthulyaSync({
          organizationId: integration.organizationId, slotKey: slot.key, slotAt: slot.at,
          filters, scope, scopeId, client,
        });
        if (!runId) return;
        await queue.enqueue("sync_athulya_schedules", {
          runId, organizationId: integration.organizationId, filters,
        }, { idempotencyKey: `athulya-auto-sync:${integration.organizationId}:${slot.key}`, client });
      });
    }

    const dueCalls = await repository.listDueFollowUpCalls(100);
    for (const due of dueCalls) {
      if (due.hasRunningJob) continue;
      const lastAttemptWasMissed = ["noanswer", "cancelled", "canceled"].includes(due.lastAttemptStatus);
      const noAnswerCount = due.reason === "employee_requested_callback" ? 0
        : lastAttemptWasMissed ? due.lastNoAnswerBefore + 1 : due.lastNoAnswerBefore;
      const retryLimit = due.callTargetRole === "care_manager"
        ? due.careManagerMaxAttempts || callRetry.maxConsecutiveNoAnswer
        : callRetry.maxConsecutiveNoAnswer;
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
      const attemptNumber = due.queuedAttemptNumber || Math.max(due.maxCallAttempt, due.maxJobAttempt) + 1;
      const consecutiveNoAnswer = due.reason === "employee_requested_callback" ? 0
        : due.callTargetRole === "care_manager" && due.reason === "care_manager_requested_callback" ? 0
          : lastAttemptWasMissed ? due.lastNoAnswerBefore + 1 : due.lastNoAnswerBefore;
      const payload = {
        sessionId: due.sessionId, taskId: due.taskId, stage: due.stage, attemptNumber,
        callTargetRole: due.callTargetRole, consecutiveNoAnswer,
      };
      if (due.queuedJobId) await queue.reschedule(due.queuedJobId, new Date());
      else await queue.enqueue("place_call", payload, {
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
