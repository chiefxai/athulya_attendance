import type { AttendanceRecord, AthulyaSchedule } from "../api/client";
import { appDateKey } from "./dateTime";
import { dutyBounds, matchingAttendance, unifiedAttendanceStatus, caregiverMatchesAttendance, caregiverDutyTiming, type AttendanceStatus } from "./attendanceDuty";

export const dutyCategories = ["upcoming", "in_progress", "completed", "attention", "closed"] as const;
export type DutyCategory = typeof dutyCategories[number];
export const dutyLabels: Record<DutyCategory, string> = { upcoming: "Upcoming", in_progress: "In Progress", completed: "Completed", attention: "Needs Attention", closed: "Closed / Cancelled" };

export function dashboardDutyCategory(status: AttendanceStatus): DutyCategory {
  if (status === "upcoming" || status === "in_progress" || status === "completed") return status;
  if (["completed in Athulya", "cancelled in Athulya", "cancelled", "manually cancelled", "schedule replaced"].includes(status)) return "closed";
  return "attention";
}

export function shiftDashboardDate(date: string, days: number) {
  const instant = new Date(date + "T12:00:00Z");
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}

export function buildAttendanceDashboard(schedules: AthulyaSchedule[], records: AttendanceRecord[], date: string, now: number) {
  const byAssignment = new Map<string, AttendanceRecord[]>();
  for (const record of records) {
    const group = byAssignment.get(record.assignmentId) || [];
    group.push(record); byAssignment.set(record.assignmentId, group);
  }
  const duties = schedules.map(schedule => {
    const bounds = dutyBounds(schedule);
    const candidates = [...new Map([schedule.athulyaScheduleId, schedule.athulyaSchedulePk].flatMap(id => byAssignment.get(id) || []).map(record => [record.sessionId, record])).values()];
    const matching = matchingAttendance(schedule, candidates).filter(record => !schedule.athulyaSchedulePk || !record.metadata?.athulyaSchedulePk || record.metadata.athulyaSchedulePk === schedule.athulyaSchedulePk);
    const status = unifiedAttendanceStatus(schedule, matching, now);
    return { schedule, bounds, records: matching, status, category: dashboardDutyCategory(status) };
  });
  const selected = duties.filter(({schedule,bounds}) => {
    const start = appDateKey(bounds.start), end = appDateKey(bounds.end);
    return Boolean(start && end && start <= date && end >= date)
      || schedule.caregivers.some(c=>{
        const timing=caregiverDutyTiming(schedule,c);
        const a=appDateKey(timing.scheduledStartAt?new Date(timing.scheduledStartAt):null);
        const b=appDateKey(timing.scheduledEndAt?new Date(timing.scheduledEndAt):null);
        return Boolean((a&&b&&a<=date&&b>=date)||a===date||b===date);
      });
  });
  const trend = Array.from({length:7}, (_, index) => {
    const key = shiftDashboardDate(date, index - 6);
    return { key, label: new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "Asia/Kolkata" }).format(new Date(key+"T12:00:00Z")), checkIns:0, checkOuts:0 };
  });
  const progress = { checkIn: { confirmed:0, total:0 }, checkOut: { confirmed:0, total:0 } };
  const confirmations: { key: string; stage: "checkIn" | "checkOut"; duty: typeof duties[number]; caregiver: string; confirmed: boolean }[] = [];
  for (const duty of duties) {
    for (const caregiver of duty.schedule.caregivers) {
      const record = duty.records.filter(row => caregiverMatchesAttendance(row, caregiver)).sort((a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt))[0];
      for (const stage of ["checkIn","checkOut"] as const) {
        const timing=caregiverDutyTiming(duty.schedule,caregiver);
        const value=stage==="checkIn"?timing.scheduledStartAt:timing.scheduledEndAt;
        const key=appDateKey(value?new Date(value):null);
        const confirmed = record?.[stage].status === "confirmed";
        // Source closure must never count as a verified attendance stage.
        if (!confirmed && (duty.category === "closed" || record?.sessionStatus === "cancelled")) continue;
        if (key === date) {
          progress[stage].total++;
          if (confirmed) progress[stage].confirmed++;
        }
        const point = trend.find(day => day.key === key);
        if (point && confirmed) {
          if (stage === "checkIn") point.checkIns++; else point.checkOuts++;
        }
        if (key) confirmations.push({ key, stage, duty, caregiver: caregiver.name || caregiver.id, confirmed });
      }
    }
  }
  return { duties, selected, trend, progress, confirmations };
}
