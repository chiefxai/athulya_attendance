import type { AttendanceRecord, AthulyaSchedule } from "../api/client";
import { caregiverMatchesAttendance } from "./attendanceDuty";

export type CaregiverAssignmentFilter = "all" | "single" | "multiple";
export type CaregiverRow = { key: string; caregiver: AthulyaSchedule["caregivers"][number] | null; employee: AttendanceRecord["employee"] | null; records: AttendanceRecord[] };

// Preserve the existing attendance matching, review targets and latest-session selection.
export function buildCaregiverRows(schedule: AthulyaSchedule, localTasks: AttendanceRecord[]): CaregiverRow[] {
  const claimed = new Set<string>();
  const rows: CaregiverRow[] = schedule.caregivers.map((caregiver, index) => {
    const matched = localTasks.filter(record => !claimed.has(record.sessionId) && caregiverMatchesAttendance(record, caregiver));
    matched.forEach(record => claimed.add(record.sessionId));
    const latest = matched.reduce<AttendanceRecord | null>((current, candidate) =>
      !current || new Date(candidate.updatedAt).getTime() > new Date(current.updatedAt).getTime() ? candidate : current, null);
    return { key: "caregiver:" + caregiver.id + ":" + index, caregiver, employee: null, records: latest ? [latest] : [] };
  });
  localTasks.filter(record => !claimed.has(record.sessionId)).forEach(record => rows.push({ key: "attendance:" + record.sessionId, caregiver: null, employee: record.employee, records: [record] }));
  if (!rows.length) rows.push({ key: "none", caregiver: null, employee: null, records: [] });
  return rows;
}

type Duty = { schedule: AthulyaSchedule; caregiverRows: CaregiverRow[] };
const clean = (value: string | null | undefined) => String(value || "").trim();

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
