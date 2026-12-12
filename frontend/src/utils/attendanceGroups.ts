import type { AttendanceRecord, AthulyaSchedule } from "../api/client";
import { caregiverDutyTiming, caregiverMatchesAttendance, preferredAttendanceRecord } from "./attendanceDuty";

export type CaregiverAssignmentFilter = "all" | "single" | "multiple";
export type CaregiverRow = { key: string; caregiver: AthulyaSchedule["caregivers"][number] | null; employee: AttendanceRecord["employee"] | null; records: AttendanceRecord[] };

// Preserve the existing attendance matching, review targets and latest-session selection.
export function buildCaregiverRows(schedule: AthulyaSchedule, localTasks: AttendanceRecord[]): CaregiverRow[] {
  const claimed = new Set<string>();
  const rows: CaregiverRow[] = schedule.caregivers.map((caregiver, index) => {
    const matched = localTasks.filter(record => !claimed.has(record.sessionId) && caregiverMatchesAttendance(record, caregiver));
    matched.forEach(record => claimed.add(record.sessionId));
    const latest = matched.reduce<AttendanceRecord | null>((current, candidate) =>
      preferredAttendanceRecord(schedule,current,candidate), null);
    return { key: "caregiver:" + caregiver.id + ":" + index, caregiver, employee: null, records: latest ? [latest] : [] };
  });
  // Unmatched sessions are history, not a current caregiver assignment.
  if (!rows.length) rows.push({ key: "none", caregiver: null, employee: null, records: localTasks.filter(record=>record.employee.id==="__no_caregiver_assigned__").slice(0,1) });
  return rows;
}

type Duty = { schedule: AthulyaSchedule; caregiverRows: CaregiverRow[] };
const clean = (value: string | null | undefined) => String(value || "").trim();

// Source schedules remain available for reconciliation. The operational view
// collapses only exact full-roster duties; partial or unknown timing and genuine
// source cancellations remain visible. Prefer existing attendance evidence.
export function suppressDuplicateDuties<T extends Duty>(duties: T[]): T[] {
  const keyFor = (duty: T): string | null => {
    const {schedule} = duty;
    const patient = clean(schedule.patient.id);
    if (!patient || !schedule.caregivers.length || ["cancelled","canceled"].includes(clean(schedule.status).toLowerCase())) return null;
    const roster: string[] = [];
    for (const caregiver of schedule.caregivers) {
      const id = clean(caregiver.id);
      const timing = caregiverDutyTiming(schedule, caregiver);
      const start = Date.parse(timing.scheduledStartAt || "");
      const end = Date.parse(timing.scheduledEndAt || "");
      if (!id || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || ["cancelled","canceled"].includes(clean(caregiver.status).toLowerCase())) return null;
      roster.push(JSON.stringify([id,start,end]));
    }
    return JSON.stringify([patient,[...new Set(roster)].sort()]);
  };
  const rank = (duty: T) => {
    const records = duty.caregiverRows.flatMap(row=>row.records);
    return [
      records.reduce((n,r)=>n+Number(r.checkIn?.status==="confirmed")+Number(r.checkOut?.status==="confirmed"),0),
      records.reduce((n,r)=>n+(r.checkInAttemptCount||0)+(r.checkOutAttemptCount||0),0),
      Number(records.some(r=>r.sessionStatus==="active"||r.sessionStatus==="exception"||r.sessionStatus==="completed")),
      Number(records.length>0),
    ];
  };
  const preferred = (candidate: T, current: T) => {
    const a=rank(candidate), b=rank(current);
    for(let i=0;i<a.length;i++) if(a[i]!==b[i]) return a[i]>b[i];
    return clean(candidate.schedule.athulyaScheduleId).localeCompare(clean(current.schedule.athulyaScheduleId),undefined,{numeric:true})<0;
  };
  const result:T[]=[];
  const positions=new Map<string,number>();
  for(const duty of duties){
    const key=keyFor(duty);
    const pos=key===null?undefined:positions.get(key);
    if(pos===undefined){
      if(key!==null) positions.set(key,result.length);
      result.push(duty);
    } else if(preferred(duty,result[pos])) result[pos]=duty;
  }
  return result;
}

// The selected-date query may include overnight duties from the previous day.
// Group only within the original source duty date, never the selected calendar date.
// Missing identity or date falls back to the individual schedule.
export function buildAttendanceGroups<T extends Duty>(duties: T[]) {
  const groups = new Map<string, { key: string; duties: T[]; caregiverCount: number }>();
  for (const duty of duties) {
    const patient = clean(duty.schedule.patient.id) || (clean(duty.schedule.patient.uhid) ? "uhid:" + clean(duty.schedule.patient.uhid) : "");
    const manager = clean(duty.schedule.careManager.id);
    const sourceDate = clean(duty.schedule.date).slice(0, 10);
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(sourceDate) && Number.isFinite(Date.parse(sourceDate + "T00:00:00Z")) && new Date(sourceDate + "T00:00:00Z").toISOString().slice(0, 10) === sourceDate;
    const key = patient && manager && validDate ? JSON.stringify(["patient-manager-date", patient, manager, sourceDate]) : JSON.stringify(["schedule", duty.schedule.id]);
    let group = groups.get(key);
    if (!group) { group = { key, duties: [], caregiverCount: 0 }; groups.set(key, group); }
    group.duties.push(duty);
  }
  for (const group of groups.values()) {
    const identities = new Set<string>();
    for (const duty of group.duties) for (const row of duty.caregiverRows) {
      if (!row.caregiver && !row.employee) continue;
      const id = clean(row.caregiver?.id) || clean(row.employee?.id) || clean(row.records[0]?.employee.id);
      // Unknown IDs are kept separate rather than merging unrelated people by name.
      identities.add(id ? JSON.stringify(["id", id.toLowerCase()]) : JSON.stringify(["unidentified", duty.schedule.id, row.key]));
    }
    group.caregiverCount = identities.size;
  }
  return [...groups.values()];
}


// The patient cell spans all duties in the group, not just its first schedule.
export type AttendanceHighlight = { groupKey: string; scheduleId: string | null; rowKey: string | null };
export function attendanceHighlightForRow(active: AttendanceHighlight | null, groupKey: string, scheduleId: string, rowKey: string) {
  const patient = active?.groupKey === groupKey;
  const schedule = patient && (active.scheduleId === null || active.scheduleId === scheduleId);
  const caregiver = schedule && active.rowKey === rowKey;
  return { patient, schedule, caregiver, row: schedule && (active.rowKey === null || caregiver) };
}
export function clearAttendanceHighlight(active: AttendanceHighlight | null, target: AttendanceHighlight) {
  return active && active.groupKey === target.groupKey && active.scheduleId === target.scheduleId && active.rowKey === target.rowKey ? null : active;
}
