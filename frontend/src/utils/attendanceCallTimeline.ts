import type { SessionCallAttempt } from "../api/client";

export type CallRecipientFilter = "all" | SessionCallAttempt["callTargetRole"];
const roleNames: Record<SessionCallAttempt["callTargetRole"],string> = {employee:"Caregiver",care_manager:"Care Manager",patient:"Patient"};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function callOutcomeLabel(attempt: SessionCallAttempt): string | null {
  const result = attempt.outcome;
  if (attempt.manualVerification || result?.manualVerification === true) return "Manual review required";
  if (result?.reviewRequired === true) return "Needs review";
  if (result?.employeeIntent === "no_human_answer" || result?.employee_intent === "no_human_answer") return "No human answer";
  if (text(result?.careManagerCallbackAt) || text(result?.requestedCallbackAt) || text(result?.requested_callback_at) || text(result?.callback_at)) return "Callback requested";
  if (result?.careManagerAttendanceConfirmed === true || result?.attendance_confirmed === true) return "Attendance confirmation reported";
  const outcome = text(result?.employeeIntent) || text(result?.employee_intent) || text(result?.outcome);
  if (outcome) return outcome.replace(/_/g," ");
  if (attempt.failure) return attempt.failure.retryable ? "Retryable technical failure" : "Technical failure";
  return null;
}

export function nextCallLabel(reason: string | null | undefined): string {
  if (reason === "employee_requested_callback") return "Requested caregiver callback";
  if (reason === "care_manager_requested_callback") return "Requested Care Manager callback";
  if (reason === "care_manager_call_started") return "Next Care Manager escalation";
  if (reason === "care_manager_retry" || reason === "care_manager_retry_after_callback" || reason === "care_manager_retry_after_unconfirmed_response") return "Next Care Manager retry";
  if (reason === "chiefvoice_call_failed_retry") return "Next technical retry";
  if (reason === "not_answered" || reason === "automated_answer_no_human_retry" || reason === "provider_no_answer") return "Next no-answer retry";
  return "Next expected call";
}

// Only persisted timestamps determine chronology. Attempt numbers are
// scoped to the recipient; they do not prove why a later call was placed.
export function buildCallTimeline(attempts: readonly SessionCallAttempt[], stage: SessionCallAttempt["stage"], recipient: CallRecipientFilter = "all") {
  const instant = (attempt: SessionCallAttempt) => {
    const time = Date.parse(attempt.scheduledAt || attempt.answeredAt || attempt.endedAt || "");
    return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
  };
  let managerSeen = false;
  return attempts.filter(attempt => attempt.stage === stage).slice().sort((a,b) =>
    (instant(a) - instant(b)) || a.attemptNumber - b.attemptNumber || a.id.localeCompare(b.id)
  ).map(attempt => {
    const manager = attempt.callTargetRole === "care_manager";
    const escalation = manager && !managerSeen;
    if (manager) managerSeen = true;
    const label = attempt.manualVerification ? "Manual verification" : manager
      ? (attempt.attemptNumber === 1 ? "Escalation call" : "Manager attempt " + attempt.attemptNumber)
      : attempt.attemptNumber === 1 ? "Initial call" : "Attempt " + attempt.attemptNumber;
    return {attempt,label,role:roleNames[attempt.callTargetRole] || "Unknown recipient",escalation};
  }).filter(item => recipient === "all" || item.attempt.callTargetRole === recipient);
}
