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

const attendanceTimeZone = "Asia/Kolkata";
const attendanceDayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: attendanceTimeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const attendanceClockFormatter = new Intl.DateTimeFormat("en-IN", { timeZone: attendanceTimeZone, hour: "numeric", minute: "2-digit" });
const attendanceDateTimeFormatter = new Intl.DateTimeFormat("en-IN", { timeZone: attendanceTimeZone, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Only suppress redundant actual times in the attendance list, never in the
 * stored attendance record or detail view. Compare instants at the same
 * minute precision as the UI (IST has a whole-minute UTC offset).
 */
export function actualAttendanceLabel(scheduled: Date | null | undefined, reportedAt: string | null | undefined): string | null {
  if (!reportedAt) return null;
  const actual = new Date(reportedAt);
  if (!Number.isFinite(actual.getTime())) return reportedAt;
  if (!scheduled || !Number.isFinite(scheduled.getTime())) return attendanceDateTimeFormatter.format(actual);
  if (Math.floor(scheduled.getTime() / 60_000) === Math.floor(actual.getTime() / 60_000)) return null;
  if (attendanceDayFormatter.format(scheduled) === attendanceDayFormatter.format(actual)) return attendanceClockFormatter.format(actual);
  return attendanceDateTimeFormatter.format(actual);
}

/** Keep provider identifiers internal; display ChiefVoice to customers. */
export function chiefVoiceDisplayText(value: string): string {
  const code = value.trim().toLowerCase().replace(/[ _-]+/g,"_");
  const labels: Record<string,string> = {
    sarvam_result_stage_mismatch: "ChiefVoice attendance stage mismatch",
    sarvam_post_call_result_invalid: "Attendance result requires review",
    sarvam_terminal_webhook_missing: "Call verification pending",
    sarvam_provider_capacity: "Call capacity reached",
  };
  return labels[code] || value.replace(/sarvam/gi,"ChiefVoice").replace(/_/g," ");
}
/** Preserve resolved and unresolved outcomes on closure, instead of
 * presenting every non-confirmed stage as a stopped verification. */
export function closedAttendanceStageStatus(status: string, attemptCount: number, reason?: string | null): string {
  if (status === "confirmed") return "confirmed";
  if (status === "not_assigned") return "time not assigned";
  if (isAttendanceUnreachable(status,reason)) return "unreachable";
  if (["unresolved","review","not_answered","missed","failed"].includes(status)) return status === "review" ? "needs review" : status;
  return attemptCount === 0 ? "call skipped" : "verification stopped";
}

/** Display-only comparison at the same minute precision as the attendance UI. */
export function attendanceTimeDifference(scheduled: Date | null | undefined, reportedAt: string | null | undefined, stage: "checkIn" | "checkOut"): { label: string; attention: boolean; color: "text.secondary" | "success.main" | "error.main" } | null {
  if (!scheduled || !reportedAt) return null;
  const actual = new Date(reportedAt);
  if (!Number.isFinite(scheduled.getTime()) || !Number.isFinite(actual.getTime())) return null;
  const minutes = Math.floor(actual.getTime() / 60_000) - Math.floor(scheduled.getTime() / 60_000);
  if (!minutes) return { label: "On time", attention: false, color: "text.secondary" };
  const absolute = Math.abs(minutes);
  const duration = absolute >= 60 ? `${Math.floor(absolute / 60)} hr${absolute % 60 ? " " + absolute % 60 + " min" : ""}` : `${absolute} min`;
  const attention = stage === "checkIn" ? minutes > 0 : minutes < 0;
  const color = attention ? "error.main" : stage === "checkIn" && minutes < 0 ? "success.main" : "text.secondary";
  return { label: duration + (minutes < 0 ? " early" : " late"), attention, color };
}

/** Never use a scheduled time or an unverified reported time as a confirmed actual. */
export function confirmedAttendanceTime(scheduled: Date | null | undefined, status: string, reportedAt: string | null | undefined): string | null {
  if (status !== "confirmed" || !reportedAt) return null;
  const actual = new Date(reportedAt);
  if (!Number.isFinite(actual.getTime())) return null;
  return actualAttendanceLabel(scheduled, reportedAt) ?? attendanceClockFormatter.format(actual);
}

/** Preserve technical reason in details; use explicit stage-specific wording in lists. */
export function compactAttendanceReviewReason(reason: string, stage: "checkIn" | "checkOut"): string {
  if (reason.trim().toLowerCase().replace(/[ _-]+/g, "_") === "sarvam_result_stage_mismatch") {
    return stage === "checkIn" ? "Reported check-out instead of check-in" : "Reported check-in instead of check-out";
  }
  return chiefVoiceDisplayText(reason);
}
