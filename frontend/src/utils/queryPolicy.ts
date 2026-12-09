// Shared in-memory query policy; keep operational data fresher than directories.
export const refresh = {
  liveCalls: 10_000,
  attendance: 15_000,
  dashboard: 30_000,
  analytics: 60_000,
  slowAnalytics: 120_000,
  schedules: 120_000,
  history: 300_000,
  directory: 300_000,
  settings: 60_000,
  clock: 300_000,
} as const;

export const scheduleKey = (date: string) => ["athulya-schedules", date] as const;
export const upcomingAttendanceKey = ["attendance", "directory-upcoming", 500] as const;

// Unknown and nonterminal states remain live. A newly completed session gets
// a final fetch before the next polling decision uses the returned state.
export function artifactInterval(status: string | null | undefined, interval: number): number | false {
  return ["completed", "cancelled"].includes((status || "").toLowerCase()) ? false : interval;
}
export function integrationInterval(data?: {syncRuns: {status: string}[]; delivery: {failedBacklog: number; retryBacklog: number}}): number {
  if (!data || data.syncRuns.some(run => run.status === "running") || data.delivery.failedBacklog > 0 || data.delivery.retryBacklog > 0) return refresh.dashboard;
  return refresh.analytics;
}
