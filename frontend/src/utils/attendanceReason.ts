const REASON_LABELS: Record<string, string> = {
  caregiver_ill: "Caregiver reported illness",
  on_leave: "Caregiver reported leave",
  wrong_stage: "Wrong attendance stage",
  schedule_mismatch: "Shift or roster mismatch",
  future_reported_time: "Future time reported",
  audio_quality_retry_exhausted: "Audio unclear after retry",
  audio_quality_retry: "Audio retry scheduled",
  unclear: "Attendance details unclear",
  check_in_not_confirmed: "Check-in not confirmed",
  check_out_not_confirmed: "Check-out not confirmed",
};

export function attendanceReasonLabel(reason: string): string {
  return REASON_LABELS[reason] || reason.replace(/[_.-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
}
