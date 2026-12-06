// Work exclusively with calendar dates in UTC, not browser-local instants.
export function shiftCalendarMonth(dateKey: string, offset: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [year, month] = dateKey.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || !Number.isInteger(offset)) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1 + offset, 1);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

export function calendarMonthDays(monthKey: string): Array<string | null> {
  const first = shiftCalendarMonth(monthKey, 0);
  if (!first) return [];
  const start = new Date(first + "T00:00:00Z");
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const leading = (start.getUTCDay() + 6) % 7;
  const days: Array<string | null> = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= end.getUTCDate(); day++) days.push(first.slice(0, 8) + String(day).padStart(2, "0"));
  while (days.length % 7) days.push(null);
  return days;
}

export function formatHeaderCalendarDate(dateKey: string, short = false): string {
  const date = new Date(dateKey + "T00:00:00Z");
  if (!Number.isFinite(date.getTime())) return dateKey;
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit", month: "short", ...(short ? {} : { year: "numeric" }), timeZone: "UTC",
  }).format(date);
}
