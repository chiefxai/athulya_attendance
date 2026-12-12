import type { AttendanceRecord, AthulyaSchedule } from "../api/client";

export function attendanceClosureLabel(record: { sessionStatus?: string; scheduledEndAt?: string | null; closure?: { eventType: string; sourceStatus: string | null; closedAt: string; completionBeforeScheduledEnd?: boolean } | null }, externalStatus?: string | null) {
  if (record.sessionStatus !== "cancelled") return null;
  const event = record.closure?.eventType;
  const source = String(record.closure?.sourceStatus || "").trim().toLowerCase();
  if (event === "attendance.care_manager_cancelled") return "manually cancelled";
  if (event === "attendance.athulya_schedule_replaced") return "schedule replaced";
  if (event === "attendance.athulya_timing_unassigned") return "time not assigned";
  // Source completion is not attendance confirmation and must not close a duty.
  // Legacy sessions closed by the old completion rule are reconciled on sync.
  if (event === "attendance.athulya_schedule_completed" || ["completed", "complete"].includes(source)) return null;
  if (event === "attendance.athulya_schedule_cancelled") {
    if (["cancelled", "canceled"].includes(source)) return "cancelled in Athulya";
    if (!source && ["completed", "complete"].includes(String(externalStatus || "").trim().toLowerCase())) return null;
    return "cancelled in Athulya";
  }
  return "cancelled";
}

export function dutySpanLabel(schedule: AthulyaSchedule): string | null {
  const {start,end}=dutyBounds(schedule);
  if (!start || !end) return null;
  const formatter=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"});
  if (formatter.format(start)===formatter.format(end)) return null;
  return end.getTime()-start.getTime()>86_400_000 ? "Multi-day duty" : "Overnight";
}

export function dutyBounds(schedule: AthulyaSchedule) {
  const start = scheduledInstant(schedule.date, schedule.startTime);
  let end = scheduledInstant(schedule.date, schedule.endTime);
  if (start && end && end.getTime() <= start.getTime() && schedule.endTime && !/^\d{4}-\d{2}-\d{2}[T ]/.test(schedule.endTime.trim())) {
    end = new Date(end.getTime() + 86_400_000);
  }
  return { start, end };
}


export function scheduledInstant(dateValue: string | null | undefined, timeValue: string | null | undefined) {
  if (!dateValue || !timeValue) return null;
  const dateText = String(dateValue).slice(0, 10);
  const rawTime = String(timeValue).trim();
  if (/\d{4}-\d{2}-\d{2}T/.test(rawTime)) {
    const parsed = new Date(rawTime);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const match = rawTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText) || !match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const meridiem = String(match[4] || "").toUpperCase();
  if (minute > 59 || second > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === "PM" ? 12 : 0);
  } else if (hour > 23) return null;
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
  const parsed = new Date(`${dateText}T${time}+05:30`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export type AttendanceStatus = "upcoming" | "in_progress" | "delayed" | "retry" | "escalated" | "unresolved" | "retry_scheduled" | "attention_required" | "completed" | "cancelled" | "cancelled in Athulya" | "manually cancelled" | "schedule replaced" | "time not assigned" | "partially assigned";

export function scheduleStatus(schedule: AthulyaSchedule, records: AttendanceRecord[], now: number): AttendanceStatus {
  const externalStatus = String(schedule.status || "").trim().toLowerCase().replaceAll(/[\s_-]/g, "");
  const eligibleCaregivers = schedule.caregivers.filter(c => c.timing?.source !== "unassigned");
  const partiallyAssigned=eligibleCaregivers.some(c=>{const t=caregiverDutyTiming(schedule,c);return Boolean(t.scheduledStartAt)!==Boolean(t.scheduledEndAt);});
  const externalStatusIsCompleted = ["completed","complete"].includes(String(schedule.status || "").trim().toLowerCase());
  records = records.filter(record => !(record.sessionStatus === "cancelled" &&
    (record.closure?.eventType === "attendance.athulya_schedule_completed" ||
      (externalStatusIsCompleted && record.closure?.eventType === "attendance.athulya_schedule_cancelled" && !record.closure.sourceStatus))));
  if (records.some(record=>attendanceClosureLabel(record,schedule.status)==="attention_required")) return "attention_required";
  if (records.some(record=>schedule.caregivers.some(c=>{
    if(!caregiverMatchesAttendance(record,c))return false;
    const timing=caregiverDutyTiming(schedule,c);
    return [[record.scheduledStartAt,timing.scheduledStartAt],[record.scheduledEndAt,timing.scheduledEndAt]].some(([oldAt,newAt])=>
      Boolean(oldAt && newAt && Date.parse(oldAt)!==Date.parse(newAt)));
  }))) return "attention_required";
  if (schedule.caregivers.length && !eligibleCaregivers.length && !["cancelled","canceled"].includes(externalStatus)) return "time not assigned";
  if (eligibleCaregivers.length && eligibleCaregivers.length !== schedule.caregivers.length) {
    records = records.filter(record => eligibleCaregivers.some(c => caregiverMatchesAttendance(record,c)));
  }
  const allCaregiversCovered = eligibleCaregivers.every(caregiver => records.some(record => caregiverMatchesAttendance(record, caregiver)));
  if (records.length && allCaregiversCovered && records.every((record) => record.checkIn.status === "confirmed" && record.checkOut.status === "confirmed")) return "completed";
  if (records.length && records.every((record) => record.sessionStatus === "cancelled")) {
    const reasons = records.map((record) => attendanceClosureLabel(record, schedule.status));
    return reasons.every((reason) => reason === reasons[0]) ? reasons[0] || "cancelled" : "cancelled";
  }
  if (["cancelled", "canceled"].includes(externalStatus)) return "cancelled in Athulya";

  if(partiallyAssigned && !records.some(r=>[r.checkIn.status,r.checkOut.status].some(status=>["review","unresolved","not_answered","missed","escalated","retry"].includes(status)))) return "partially assigned";

  const bounds = dutyBounds(schedule);
  const starts = eligibleCaregivers.map(c=>Date.parse(c.timing?.scheduledStartAt || "")).filter(Number.isFinite);
  const ends = eligibleCaregivers.map(c=>Date.parse(c.timing?.scheduledEndAt || "")).filter(Number.isFinite);
  const checkInDue = starts.length ? new Date(Math.min(...starts)) : bounds.start;
  const checkOutDue = ends.length ? new Date(Math.max(...ends)) : bounds.end;
  if (!records.length) {
    if (checkInDue && now < checkInDue.getTime()) return "upcoming";
    if (checkOutDue && now > checkOutDue.getTime()) return "attention_required";
    return checkInDue ? "delayed" : "upcoming";
  }

  const stages = records.flatMap((record) => [
    { status: record.checkIn.status },
    { status: record.checkOut.status },
  ]);
  if (!allCaregiversCovered && checkInDue && now >= checkInDue.getTime()) return "attention_required";
  if (allCaregiversCovered && stages.every(({ status }) => status === "confirmed")) return "completed";
  if (stages.some(({ status }) => status === "unresolved")) return "unresolved";
  if (stages.some(({ status }) => status === "escalated")) return "escalated";
  if (stages.some(({ status }) => status === "retry")) return "retry";
  if (records.some((record) => record.sessionStatus === "exception")
    || stages.some(({ status }) => ["not_answered", "missed", "review"].includes(status))) {
    return "attention_required";
  }
  if (records.some((record) =>
    (record.checkIn.status === "follow_up" && record.stageReasons.checkIn === "not_answered")
    || (record.checkOut.status === "follow_up" && record.stageReasons.checkOut === "not_answered")
  )) return "retry_scheduled";

  if (records.some((record) =>
    (record.checkIn.status === "follow_up" && record.stageReasons.checkIn === "employee_requested_callback")
    || (record.checkOut.status === "follow_up" && record.stageReasons.checkOut === "employee_requested_callback")
  )) return "delayed";

  if (records.some(record => record.sessionStatus !== "cancelled" && ((record.checkIn.status === "scheduled" && new Date(record.scheduledStartAt || "").getTime() <= now) || (record.checkOut.status === "scheduled" && new Date(record.scheduledEndAt || "").getTime() <= now)))) return "attention_required";
  if (stages.some(({ status }) => ["calling", "processing", "confirmed", "follow_up"].includes(status))
    || records.some((record) => record.checkInAttemptCount > 0 || record.checkOutAttemptCount > 0)) return "in_progress";

  if (checkOutDue && now > checkOutDue.getTime()) return "attention_required";
  if (checkInDue && now >= checkInDue.getTime()) return "delayed";
  return "upcoming";
}

export function caregiverDutyTiming(schedule: AthulyaSchedule, caregiver: AthulyaSchedule["caregivers"][number] | null): NonNullable<AthulyaSchedule["caregivers"][number]["timing"]> {
  if (caregiver?.timing) return caregiver.timing;
  const bounds = dutyBounds(schedule);
  const eligible = Boolean(caregiver && schedule.caregivers.length === 1 && bounds.start && bounds.end);
  return {rawStartTime:null,rawEndTime:null,source:eligible ? "patient_schedule" as const : "unassigned" as const,reason:eligible?null:"time_not_assigned",
    scheduledStartAt:eligible?bounds.start!.toISOString():null,scheduledEndAt:eligible?bounds.end!.toISOString():null};
}
// A continuing duty can only reuse a previous day's attendance if the
// exact caregiver, patient, schedule and stage instants identify that duty.
// Never carry a confirmed check-in into another recurring daily shift.
function exactCaregiverDuty(schedule: AthulyaSchedule, record: AttendanceRecord) {
  return schedule.caregivers.some(c => {
    if (!c.id || !record.employee.id || !caregiverMatchesAttendance(record,c)) return false;
    const t=caregiverDutyTiming(schedule,c);
    return Boolean(t.scheduledStartAt && t.scheduledEndAt && record.scheduledStartAt && record.scheduledEndAt
      && Date.parse(t.scheduledStartAt)===Date.parse(record.scheduledStartAt)
      && Date.parse(t.scheduledEndAt)===Date.parse(record.scheduledEndAt));
  });
}

export function matchingAttendance(schedule: AthulyaSchedule, records: AttendanceRecord[]) {
  const ids = new Set([schedule.athulyaScheduleId, schedule.athulyaSchedulePk].filter(Boolean));
  const scheduledStart = scheduledInstant(schedule.date, schedule.startTime)?.getTime();
  return records.filter(record => {
    if (!ids.has(record.assignmentId)) return false;
    if (record.patient?.id && schedule.patient.id && record.patient.id !== schedule.patient.id) return false;
    if (record.athulyaSchedulePk && record.athulyaSchedulePk !== schedule.athulyaSchedulePk) return false;
    if (record.athulyaScheduleDate) {
      if (record.athulyaScheduleDate === String(schedule.date || "").slice(0,10)) return true;
      return Boolean(record.athulyaSchedulePk && schedule.athulyaSchedulePk
        && schedule.patient.id && record.patient?.id === schedule.patient.id
        && exactCaregiverDuty(schedule,record));
    }
    return scheduledStart == null || new Date(record.scheduledStartAt || "").getTime() === scheduledStart
      || schedule.caregivers.some(c => caregiverMatchesAttendance(record,c) && Date.parse(c.timing?.scheduledStartAt || "") === Date.parse(record.scheduledStartAt || ""));
  });
}

// Prefer evidence from the exact same occurrence over a later duplicate
// with no verified attendance. A changed timing remains a review case.
export function preferredAttendanceRecord(schedule: AthulyaSchedule, current: AttendanceRecord | null, candidate: AttendanceRecord) {
  if (!current) return candidate;
  const exactCurrent=exactCaregiverDuty(schedule,current), exactCandidate=exactCaregiverDuty(schedule,candidate);
  if (exactCurrent && exactCandidate) {
    // An explicit cancellation must not be hidden by an earlier verified row.
    const explicitlyCancelled = (r: AttendanceRecord) => r.sessionStatus==="cancelled" &&
      ["manually cancelled","cancelled in Athulya"].includes(attendanceClosureLabel(r,schedule.status)||"");
    if (explicitlyCancelled(current) || explicitlyCancelled(candidate)) {
      return new Date(candidate.updatedAt).getTime() >= new Date(current.updatedAt).getTime()?candidate:current;
    }
    const confirmed = (r: AttendanceRecord) => Number(r.checkIn?.status==="confirmed")+Number(r.checkOut?.status==="confirmed");
    const diff=confirmed(candidate)-confirmed(current);
    if (diff) return diff>0?candidate:current;
  }
  return new Date(candidate.updatedAt).getTime() >= new Date(current.updatedAt).getTime()?candidate:current;
}

export function unifiedAttendanceStatus(schedule: AthulyaSchedule, records: AttendanceRecord[], now: number) {
  const currentTasks = new Map<string, AttendanceRecord>();
  for (const record of currentAssignmentAttendance(schedule,records)) {
    const key = record.employee.id || record.sessionId;
    currentTasks.set(key,preferredAttendanceRecord(schedule,currentTasks.get(key)||null,record));
  }
  return scheduleStatus(schedule, [...currentTasks.values()], now);
}

export function caregiverMatchesAttendance(record: AttendanceRecord, caregiver: AthulyaSchedule["caregivers"][number]) {
  const caregiverId = String(caregiver.id || "").trim().toLowerCase();
  const employeeId = String(record.employee.id || "").trim().toLowerCase();
  if (caregiverId && employeeId) return caregiverId === employeeId;
  const caregiverName = String(caregiver.name || "").trim().toLowerCase();
  const employeeName = String(record.employee.name || "").trim().toLowerCase();
  return Boolean(caregiverName && employeeName && caregiverName === employeeName);
}


export function caregiverStageSourceLabel(timing: ReturnType<typeof caregiverDutyTiming>, stage: "check_in" | "check_out") {
  const start=stage==="check_in";
  if (!(start?timing.scheduledStartAt:timing.scheduledEndAt)) return "None";
  const source=(start?timing.startSource:timing.endSource) || (timing.source==="mixed"?(start?timing.rawStartTime:timing.rawEndTime)?"caregiver_schedule":"patient_schedule":timing.source);
  return source==="patient_schedule"?"Patient schedule (single caregiver fallback)":"Caregiver schedule";
}

// The source roster is authoritative; historic or replaced employees cannot
// affect the current duty's status or counts.
export function currentAssignmentAttendance(schedule: AthulyaSchedule, records: AttendanceRecord[]) {
  return records.filter(record=>schedule.caregivers.length
    ? schedule.caregivers.some(c=>caregiverMatchesAttendance(record,c))
    : record.employee.id==="__no_caregiver_assigned__");
}
