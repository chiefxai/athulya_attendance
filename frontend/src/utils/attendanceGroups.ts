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

// Input must already be date- and permission-scoped. Missing patient or manager IDs
// are not guessed from names. Retain original schedule objects and order.
export function buildAttendanceGroups<T extends Duty>(duties: T[]) {
  const groups = new Map<string, { key: string; duties: T[]; caregiverCount: number }>();
  for (const duty of duties) {
    const patient = clean(duty.schedule.patient.id) || (clean(duty.schedule.patient.uhid) ? "uhid:" + clean(duty.schedule.patient.uhid) : "");
    const manager = clean(duty.schedule.careManager.id);
    const key = patient && manager ? JSON.stringify(["patient-manager", patient, manager]) : JSON.stringify(["schedule", duty.schedule.id]);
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
