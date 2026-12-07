import { appDateKey } from "./dateTime";

export function shiftCallDate(date: string, days: number) {
  const instant = new Date(date + "T12:00:00Z");
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}

// Athulya supplies both full timestamps and local wall-clock times.
export function dutyStageInstants(date: string | null, startTime: string | null, endTime: string | null) {
  function parse(value: string | null) {
    const raw = String(value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}[T ]/.test(raw)) {
      const instant = new Date(raw.replace(" ", "T") + (/([zZ]|[+-]\d{2}:?\d{2})$/.test(raw) ? "" : "+05:30"));
      return Number.isFinite(instant.getTime()) ? instant : null;
    }
    const day = String(date || "").slice(0, 10);
    const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2]), second = Number(match[3] || 0);
    if (minute > 59 || second > 59) return null;
    if (match[4]) {
      if (hour < 1 || hour > 12) return null;
      hour = hour % 12 + (match[4].toUpperCase() === "PM" ? 12 : 0);
    } else if (hour > 23) return null;
    const instant = new Date(day + "T" + [hour, minute, second].map(n => String(n).padStart(2, "0")).join(":") + "+05:30");
    return Number.isFinite(instant.getTime()) ? instant : null;
  }
  const start = parse(startTime);
  let end = parse(endTime);
  if (start && end && end <= start && !/^\d{4}-\d{2}-\d{2}[T ]/.test(String(endTime || "").trim())) {
    end = new Date(end.getTime() + 86_400_000);
  }
  return { check_in: start, check_out: end };
}

export function stageFallsOnDate(instant: Date | null, date: string) {
  return Boolean(instant && appDateKey(instant) === date);
}

// A completed duty remains eligible for manual verification only until 24
// hours after its own checkout. Overnight check-ins can be older than that.
export function withinClosedDutyRetryWindow(scheduledEndAt: string | null | undefined, now = Date.now()) {
  const end = Date.parse(scheduledEndAt || "");
  return Number.isFinite(end) && now <= end + 86_400_000;
}
