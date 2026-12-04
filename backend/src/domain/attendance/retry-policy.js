"use strict";

// Recovery and placement must derive the retry budget from the last persisted
// attempt and its workflow decision, not an inflated queue attempt number.
function retryCountForStage({ reason, lastAttemptStatus, lastNoAnswerBefore }) {
  const before = Math.max(0, Number(lastNoAnswerBefore) || 0);
  const status = String(lastAttemptStatus || "").toLowerCase().replace(/[ _-]/g, "");
  if (["employee_requested_callback", "care_manager_requested_callback", "care_manager_retry_after_callback",
    "care_manager_retry_after_unconfirmed_response", "care_manager_call_started", "admin_task_retry"].includes(reason)) return 0;
  if (reason === "chiefvoice_call_failed_retry") return before;
  if (["not_answered", "automated_answer_no_human_retry", "care_manager_retry", "provider_no_answer"].includes(reason)) return before + 1;
  return ["noanswer", "notanswered", "unanswered", "busy", "cancelled", "canceled"].includes(status) ? before + 1 : before;
}
module.exports = { retryCountForStage };
