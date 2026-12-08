export const scheduledCallSortColumns = [
  { key: "patient", label: "Patient" },
  { key: "caregiver", label: "Caregiver" },
  { key: "stage", label: "Call stage" },
  { key: "dutyTime", label: "Duty time" },
  { key: "status", label: "Call status" },
  { key: "nextCall", label: "Next call" },
] as const;

export type ScheduledCallSortKey = typeof scheduledCallSortColumns[number]["key"];

type SortableCall = {
  schedule: { patient: { name?: string | null } };
  caregiverName: string;
  stage: string;
  scheduledAt: string;
  queueStatus: string;
  nextCallSortAt: string | null;
};

export function sortScheduledCalls<T extends SortableCall>(rows: readonly T[], key: ScheduledCallSortKey, direction: "asc" | "desc"): T[] {
  const text = (row: T) => ({
    patient: row.schedule.patient.name || "",
    caregiver: row.caregiverName,
    stage: row.stage,
    status: row.queueStatus,
  });
  const multiplier = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "dutyTime" || key === "nextCall") {
      const timestamp = (row: T) => Date.parse((key === "dutyTime" ? row.scheduledAt : row.nextCallSortAt) || "");
      const x = timestamp(a), y = timestamp(b);
      // Rows without an actual next-call time stay last in both directions.
      if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
      if (!Number.isFinite(y)) return -1;
      return multiplier * (x - y);
    }
    return multiplier * text(a)[key].localeCompare(text(b)[key], undefined, { numeric: true, sensitivity: "base" });
  });
}
