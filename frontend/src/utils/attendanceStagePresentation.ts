/** Distinguish an exhausted escalation retry budget from other manual review reasons.
 * The backend records this reason for exhausted manager no-answer/cancelled attempts.
 * Do not infer it from unresolved alone (e.g. invalid or missing phone numbers).
 */
export function isAttendanceUnreachable(status: string, reason: string | null | undefined): boolean {
  return status === "unresolved" && reason === "care_manager_retry_limit_reached";
}

export function attendanceStageReviewChip(status: string, reason: string | null | undefined) {
  if (isAttendanceUnreachable(status, reason)) return { status: "unreachable", labelOverride: "Unreachable" };
  if (status === "escalated") return { status: "escalated", labelOverride: "Escalation" };
  return { status: "needs review", labelOverride: "Review" };
}
