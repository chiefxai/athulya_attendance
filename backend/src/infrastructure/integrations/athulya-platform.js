"use strict";

const crypto = require("node:crypto");
const { resilientRequest } = require("./resilient-request");
const { mockCloudRunAudience, mockCloudRunRequestOptions } = require("./mock-cloud-run-auth");

const DEFAULT_BASE_URL = "https://homecare.athulyaliving.net/api";

function encryptionKey() {
  const raw = String(process.env.ATHULYA_CREDENTIALS_ENCRYPTION_KEY || "");
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw new Error("ATHULYA_CREDENTIALS_ENCRYPTION_KEY must be a 32-byte hexadecimal key");
  return Buffer.from(raw, "hex");
}

function encryptSecret(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return `v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data.toString("hex")}`;
}

function decryptSecret(value) {
  if (!value) return "";
  const [version, ivHex, tagHex, dataHex] = String(value).split(":");
  if (version !== "v1" || !/^[a-f0-9]{24}$/i.test(ivHex || "")
    || !/^[a-f0-9]{32}$/i.test(tagHex || "")
    || !dataHex || !/^(?:[a-f0-9]{2})+$/i.test(dataHex)) {
    throw new Error("Stored Athulya API key has an unsupported encrypted format");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivHex, "hex"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
}

function validateBaseUrl(value) {
  const parsed = new URL(String(value || DEFAULT_BASE_URL));
  const officialHost = parsed.protocol === "https:"
    && (parsed.hostname === "athulyaliving.net" || parsed.hostname.endsWith(".athulyaliving.net"));
  const upstreamMockBase = String(process.env.MOCK_PLATFORM_UPSTREAM_URL || "").trim().replace(/\/+$/, "");
  const configuredMockUrl = String(process.env.ATHULYA_MOCK_API_BASE_URL || (upstreamMockBase ? `${upstreamMockBase}/api` : "")).trim();
  const matchesConfiguredMock = Boolean(configuredMockUrl)
    && parsed.toString().replace(/\/$/, "") === new URL(configuredMockUrl).toString().replace(/\/$/, "")
    && !parsed.username && !parsed.password && !parsed.search && !parsed.hash
    && ((parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname))
      || (parsed.origin === mockCloudRunAudience() && parsed.pathname.replace(/\/$/, "") === "/api"));
  if (!officialHost && !matchesConfiguredMock) {
    throw new Error("Athulya API Base URL must use HTTPS on an athulyaliving.net host, or exactly match the configured mock API URL");
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function listValue(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === "") return [];
  if (typeof value !== "string") return [value];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* Some source responses use comma separated values. */ }
  return value.split(/[;,|]/).map((item) => item.trim()).filter(Boolean);
}

function caregiverRows(record) {
  if (Array.isArray(record.caregiver_schedules) && record.caregiver_schedules.length) {
    const clean = value => value == null ? null : String(value).trim() || null;
    const flattened = caregiverRows({...record,caregiver_schedules:null});
    const nested = record.caregiver_schedules.filter(row => row && typeof row === "object").map(row => {
      const id = clean(row.caregiver_id);
      const fallback = flattened.find(c => id && c.id === id);
      return {id, ...(clean(row.caregiver_schedule_id) ? {caregiverScheduleId:clean(row.caregiver_schedule_id)} : {}), name:clean(row.caregiver_name) || fallback?.name || null,
        phone:clean(row.caregiver_phone) || fallback?.phone || null, status:clean(row.status) || fallback?.status || null,
        rawStartTime:clean(row.sc_start_time),rawEndTime:clean(row.sc_end_time)};
    }).filter(row => row.id || row.name || row.phone);
    // Do not reduce an incomplete nested list to a single caregiver.
    return [...nested,...flattened.filter(c => !nested.some(n => c.id && n.id===c.id || !c.id && c.phone && n.phone===c.phone))];
  }
  const ids = listValue(record.caregiver_ids);
  const names = listValue(record.caregiver_names);
  const phones = listValue(record.caregiver_phones);
  const statuses = listValue(record.caregiver_schedule_status);
  const count = Math.max(ids.length, names.length, phones.length, statuses.length);
  const unique = new Map();
  Array.from({ length: count }, (_, index) => ({
    id: ids[index] == null ? null : String(ids[index]).trim() || null,
    name: names[index] == null ? null : String(names[index]).trim() || null,
    phone: phones[index] == null ? null : String(phones[index]).trim() || null,
    status: statuses[index] == null ? null : String(statuses[index]).trim() || null,
  })).filter((item) => item.id || item.name || item.phone).forEach((item) => {
    // Use stable Athulya IDs first. Phone is a fallback when the schedule omits
    // caregiver IDs, so one person is not repeated in the same schedule row.
    const phoneKey = item.phone?.replace(/\D/g, "");
    const key = item.id ? `id:${item.id}` : phoneKey ? `phone:${phoneKey}` : null;
    if (!key) { unique.set(`row:${unique.size}`, item); return; }
    const previous = unique.get(key);
    unique.set(key, previous ? {
      id: previous.id || item.id,
      name: previous.name || item.name,
      phone: previous.phone || item.phone,
      status: previous.status || item.status,
    } : item);
  });
  return [...unique.values()];
}

function scheduleClock(value) {
  const text = String(value ?? "").trim();
  if (/^\d{4}-/.test(text)) return null;
  const match = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return null;
  const rawHour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const meridiem = String(match[4] || "").toUpperCase();
  if (minute > 59 || second > 59) return null;
  if (meridiem ? rawHour < 1 || rawHour > 12 : rawHour > 23) return null;
  const hour24 = meridiem
    ? rawHour % 12 + (meridiem === "PM" ? 12 : 0)
    : rawHour;
  const hour12 = hour24 % 12 || 12;
  return { hour12, minute, second, hour24, meridiem: hour24 >= 12 ? "PM" : "AM", explicitMeridiem: Boolean(meridiem) };
}

function normalizeMatchingScheduleTimes(startValue, endValue) {
  const start = scheduleClock(startValue);
  const end = scheduleClock(endValue);
  if (!start || !end) return { startTime: startValue, endTime: endValue, endDayOffset: 0, normalized: false };

  // Keep the supplied clock values exactly as given. When dates are absent,
  // an end clock at or before the start clock belongs to the following day.
  const endDayOffset = end.hour24 <= start.hour24
    && (end.hour24 < start.hour24
      || end.minute < start.minute
      || (end.minute === start.minute && end.second <= start.second))
    ? 1
    : 0;
  return { startTime: startValue, endTime: endValue, endDayOffset, normalized: endDayOffset > 0 };
}

function shiftScheduleDate(dateValue, dayOffset) {
  const dateText = dateOnly(dateValue);
  if (!dateText || !dayOffset) return dateText;
  const [year, month, day] = dateText.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + dayOffset)).toISOString().slice(0, 10);
}

function sourceRecords(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.clients ?? payload?.records;
  if (!Array.isArray(rows)) throw new Error("Athulya response did not contain a schedule array");
  if (rows.length > 5000) throw new Error("Athulya returned more than the documented 5,000-record limit");
  return rows.filter((item) => item && typeof item === "object").map((source) => {
    const startValue = source.check_in_time ?? source.checkin_time ?? source.check_in_datetime ?? source.checkInDateTime ?? source.scheduled_start_at ?? source.start_datetime ?? source.startDateTime ?? source.start_time;
    const endValue = source.check_out_time ?? source.checkout_time ?? source.check_out_datetime ?? source.checkOutDateTime ?? source.scheduled_end_at ?? source.end_datetime ?? source.endDateTime ?? source.end_time;
    const times = normalizeMatchingScheduleTimes(startValue, endValue);
    // A timestamp with an offset must be interpreted in the duty timezone,
    // not by slicing its UTC date. Explicit duty dates are authoritative;
    // service_from_date/service_to_date describe the package, not the shift.
    const timestampDate = value => {
      const raw = String(value || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}[T ]/.test(raw)) return dateOnly(raw);
      if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
        const instant = new Date(raw);
        if (Number.isFinite(instant.getTime())) return localDateInTimeZone(instant);
      }
      return dateOnly(raw);
    };
    const scheduleDate = dateOnly(
      source.check_in_date ?? source.checkin_date ?? source.check_in_schedule_date
        ?? source.start_date ?? source.schedule_start_date ?? source.scheduleStartDate,
    ) || timestampDate(startValue) || dateOnly(source.schedule_date ?? source.current_date);
    const explicitEndDate = dateOnly(
      source.check_out_date ?? source.checkout_date ?? source.check_out_schedule_date
        ?? source.end_date ?? source.schedule_end_date ?? source.scheduleEndDate,
    ) || timestampDate(endValue);
    const scheduleEndDate = explicitEndDate || shiftScheduleDate(scheduleDate, times.endDayOffset || 0);
    const endDateDiffers = Boolean(scheduleDate && scheduleEndDate && scheduleDate !== scheduleEndDate);
    const startValueHasDate = /^\d{4}-\d{2}-\d{2}[T ]/.test(String(startValue || "").trim());
    const endValueHasDate = /^\d{4}-\d{2}-\d{2}[T ]/.test(String(endValue || "").trim());
    const datedStartTime = startValueHasDate ? localScheduleDateTimeToUtc(scheduleDate,times.startTime) : null;
    const datedEndTime = endDateDiffers || endValueHasDate
      ? localScheduleDateTimeToUtc(scheduleEndDate, times.endTime)
      : null;
    return {
      source,
      scheduleDate,
      scheduleEndDate,
      scheduleEndDateInferred: !explicitEndDate && Boolean(times.endDayOffset),
      scheduleStartTime: datedStartTime || times.startTime,
      scheduleEndTime: datedEndTime || times.endTime,
      scheduleTimesNormalized: times.normalized,
      serviceFromDate: dateOnly(source.service_from_date),
      serviceToDate: dateOnly(source.service_to_date),
      caregivers: caregiverRows(source),
    };
  });
}

// Resolve from the source snapshot, never from a directory or patient-wide count.
function caregiverCount(item) {
  const declared = Number(item.source?.caregiver_schedule_count || 0);
  return Math.max(item.caregivers.length, Number.isFinite(declared) ? declared : 0, listValue(item.source?.caregiver_ids).length);
}

function patientDutyTiming(item) {
  const scheduledStartAt = localScheduleDateTimeToUtc(item.scheduleDate, item.scheduleStartTime);
  const scheduledEndAt = localScheduleDateTimeToUtc(item.scheduleEndDate, item.scheduleEndTime);
  return scheduledStartAt && scheduledEndAt && Date.parse(scheduledEndAt)>Date.parse(scheduledStartAt)
    ? { scheduledStartAt, scheduledEndAt } : null;
}

function resolveNoCaregiverTiming(item) {
  if (caregiverCount(item) !== 0 || !String(item.source?.care_manager_id || "").trim() || !String(item.source?.care_manager_phone || "").trim()) return null;
  return patientDutyTiming(item);
}

// Resolve clock-only partial stages against the known patient dates. Never
// manufacture the absent stage or choose between multiple possible dates.
function resolveIndividualStage(item, raw, bounds) {
  if (!raw) return {at:null,reason:"time_not_assigned"};
  if (!scheduleClock(raw)) {
    const at = localScheduleDateTimeToUtc(item.scheduleDate,raw);
    return {at,reason:at?null:"invalid_caregiver_timing"};
  }
  if (item.scheduleDate === item.scheduleEndDate) {
    const at=localScheduleDateTimeToUtc(item.scheduleDate,raw);
    return {at,reason:at?null:"invalid_caregiver_timing"};
  }
  if (!bounds || !item.scheduleDate || !item.scheduleEndDate) return {at:null,reason:"ambiguous_caregiver_date"};
  const matches=[];
  // At most two matches are needed to prove ambiguity; a very long patient
  // schedule cannot turn a clock-only caregiver time into an explicit date.
  const days=Math.min(3,Math.ceil((Date.parse(item.scheduleEndDate)-Date.parse(item.scheduleDate))/86400000)+1);
  for(let i=0;i<days;i++){
    const at=localScheduleDateTimeToUtc(shiftScheduleDate(item.scheduleDate,i),raw);
    if(at && Date.parse(at)>=Date.parse(bounds.scheduledStartAt) && Date.parse(at)<=Date.parse(bounds.scheduledEndAt)) matches.push(at);
  }
  if(matches.length===1 && Date.parse(item.scheduleEndDate)-Date.parse(item.scheduleDate)<=86400000) return {at:matches[0],reason:null};
  return {at:null,reason:"ambiguous_caregiver_date"};
}

function resolveCaregiverTiming(item, caregiver) {
  const rawStartTime = caregiver?.rawStartTime ?? null;
  const rawEndTime = caregiver?.rawEndTime ?? null;
  const blocked = reason => ({ rawStartTime, rawEndTime, source:"unassigned", reason, startReason:reason, endReason:reason, scheduledStartAt:null, scheduledEndAt:null });
  if (!caregiver?.id) return blocked("caregiver_not_assigned");
  if (item.caregivers.filter(row => row.id === caregiver.id).length !== 1) return blocked("ambiguous_caregiver_assignment");
  const bounds=patientDutyTiming(item);
  if (!rawStartTime && !rawEndTime) {
    if (caregiverCount(item)!==1) return blocked("time_not_assigned");
    if (!bounds) return blocked("invalid_patient_timing");
    return {rawStartTime,rawEndTime,source:"patient_schedule",reason:null,startReason:null,endReason:null,...bounds};
  }
  const result=(start,end,reason=null)=>({rawStartTime,rawEndTime,
    source:start.at||end.at?"caregiver_schedule":"unassigned",
    reason:reason || start.reason || end.reason || null,startReason:start.reason,endReason:end.reason,
    scheduledStartAt:start.at,scheduledEndAt:end.at});
  const startClock=scheduleClock(rawStartTime),endClock=scheduleClock(rawEndTime);
  const multiDay=bounds && Date.parse(bounds.scheduledEndAt)-Date.parse(bounds.scheduledStartAt)>86400000;
  if (!rawStartTime || !rawEndTime || multiDay || !startClock || !endClock) {
    const start=resolveIndividualStage(item,rawStartTime,bounds);
    const end=resolveIndividualStage(item,rawEndTime,bounds);
    // A single assigned caregiver may inherit ONLY an absent stage. Never
    // replace an invalid supplied value, or infer an ambiguous individual date.
    if (caregiverCount(item)===1 && Boolean(rawStartTime)!==Boolean(rawEndTime)) {
      const provided=rawStartTime?start:end;
      const missing=rawStartTime?end:start;
      if (bounds && provided.at && Date.parse(provided.at)>=Date.parse(bounds.scheduledStartAt)
        && Date.parse(provided.at)<=Date.parse(bounds.scheduledEndAt)) {
        const inherited=rawStartTime?bounds.scheduledEndAt:bounds.scheduledStartAt;
        const ordered=rawStartTime?Date.parse(inherited)>Date.parse(provided.at):Date.parse(inherited)<Date.parse(provided.at);
        if (ordered) {
          missing.at=inherited;
          missing.reason=null;
          return {...result(start,end),source:"mixed",startSource:rawStartTime?"caregiver_schedule":"patient_schedule",endSource:rawEndTime?"caregiver_schedule":"patient_schedule"};
        }
      }
      missing.reason=provided.at?"inconsistent_patient_fallback":"caregiver_timing_requires_review";
    }
    if (start.at && end.at && Date.parse(end.at)<=Date.parse(start.at)) return blocked("invalid_caregiver_timing");
    const reason=(!rawStartTime || !rawEndTime)?"incomplete_caregiver_timing":
      [start.reason,end.reason].includes("invalid_caregiver_timing")?"invalid_caregiver_timing":null;
    return result(start,end,reason);
  }
  let date=item.scheduleDate;
  let scheduledStartAt=localScheduleDateTimeToUtc(date,rawStartTime);
  if(scheduledStartAt && bounds && Date.parse(scheduledStartAt)<Date.parse(bounds.scheduledStartAt) && item.scheduleEndDate!==date){
    const nextDate=shiftScheduleDate(date,1),next=localScheduleDateTimeToUtc(nextDate,rawStartTime);
    if(next && Date.parse(next)>=Date.parse(bounds.scheduledStartAt) && Date.parse(next)<Date.parse(bounds.scheduledEndAt)){
      date=nextDate;scheduledStartAt=next;
    }
  }
  const endDate=shiftScheduleDate(date,normalizeMatchingScheduleTimes(rawStartTime,rawEndTime).endDayOffset);
  const scheduledEndAt=localScheduleDateTimeToUtc(endDate,rawEndTime);
  if(!scheduledStartAt || !scheduledEndAt || Date.parse(scheduledEndAt)<=Date.parse(scheduledStartAt)) return blocked("invalid_caregiver_timing");
  return result({at:scheduledStartAt,reason:null},{at:scheduledEndAt,reason:null});
}

function dateOnly(value) {
  if (value == null || value === "") return null;
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function zonedParts(date, timeZone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return values;
}

function localScheduleDateTimeToUtc(dateValue, timeValue, timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata") {
  const dateText = dateOnly(dateValue);
  if (!dateText || timeValue == null || timeValue === "") return null;
  const timeText = String(timeValue).trim();
  const localDateTime = timeText.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)(?:\s*)$/);
  if (localDateTime) return localScheduleDateTimeToUtc(localDateTime[1], localDateTime[2], timeZone);
  const zonedDateTime = timeText.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)((?:Z|[+-]\d{2}:?\d{2}))$/i);
  if (zonedDateTime) {
    const direct = new Date(timeText);
    return Number.isFinite(direct.getTime()) ? direct.toISOString() : null;
  }
  const match = timeText.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const meridiem = String(match[4] || "").toUpperCase();
  if (minute > 59 || second > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (meridiem === "PM" ? 12 : 0);
  } else if (hour > 23) return null;
  const [year, month, day] = dateText.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute, second);
  let candidate = target;
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const parts = zonedParts(new Date(candidate), timeZone);
      const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
        Number(parts.hour), Number(parts.minute), Number(parts.second || 0));
      const adjustment = target - represented;
      candidate += adjustment;
      if (adjustment === 0) break;
    }
    const resolved = new Date(candidate);
    const parts = zonedParts(resolved, timeZone);
    if (Number(parts.year) !== year || Number(parts.month) !== month || Number(parts.day) !== day
      || Number(parts.hour) !== hour || Number(parts.minute) !== minute) return null;
    return resolved.toISOString();
  } catch { return null; }
}

function localDateInTimeZone(date = new Date(), timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata") {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function localSlotToDate(year, month, day, hour, timeZone) {
  const target = Date.UTC(Number(year), Number(month) - 1, Number(day), hour, 0, 0);
  let candidate = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = zonedParts(new Date(candidate), timeZone);
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), 0);
    candidate += target - represented;
  }
  return new Date(candidate);
}

function latestDueAthulyaSyncSlot(now = new Date(), { timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata", enabledAt = null } = {}) {
  const local = zonedParts(now, timeZone);
  const localMinute = Number(local.hour) * 60 + Number(local.minute);
  const hour = localMinute >= 12 * 60 ? 12 : 0;
  const at = localSlotToDate(local.year, local.month, local.day, hour, timeZone);
  if (at > now || (enabledAt && new Date(enabledAt) > at)) return null;
  return { key: `${local.year}-${local.month}-${local.day}T${String(hour).padStart(2, "0")}:00`, at };
}

// Only reconcile absence when the response declares complete date coverage.
function authoritativeSnapshotScope(payload, records, filters) {
  const validDate = v => typeof v==="string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v;
  const from=filters.from_date,to=filters.to_date;
  if(!validDate(from)||!validDate(to)||from>to) throw new Error("Snapshot sync requires valid date bounds");
  if(!payload || String(payload.status).toLowerCase()!=="success" || !Array.isArray(payload.data)
    || payload.total==null || !Number.isInteger(Number(payload.total)) || Number(payload.total)!==payload.data.length
    || payload.data.length>=5000 || records.length!==payload.data.length
    || payload.next || payload.next_page || payload.next_cursor || payload.has_more || payload.hasMore || payload.pagination || payload.links?.next
    || !validDate(payload.date_from) || !validDate(payload.date_to) || payload.date_from>from || payload.date_to<to)
    throw new Error("Athulya snapshot completeness or date coverage could not be verified");
  const identities=new Set();
  for(const item of records){
    const raw=item.source,id=String(raw.schedule_id??"").trim(),pk=String(raw.schedule_pk??"").trim();
    const key=JSON.stringify([id,pk,item.scheduleDate]);
    if(!id || !validDate(item.scheduleDate) || !validDate(item.scheduleEndDate) || item.scheduleEndDate<item.scheduleDate
      || item.scheduleDate<payload.date_from || item.scheduleDate>payload.date_to || identities.has(key)
      || !(raw.schedule_date || raw.check_in_date || raw.checkin_date || raw.start_date || raw.schedule_start_date || raw.check_in_datetime || raw.checkInDateTime || raw.scheduled_start_at || raw.start_datetime || raw.startDateTime)
      || (raw.caregiver_schedule_count!=null && (!Number.isInteger(Number(raw.caregiver_schedule_count)) || Number(raw.caregiver_schedule_count)!==item.caregivers.length))
      || (raw.caregiver_schedules!=null && !Array.isArray(raw.caregiver_schedules))
      || (Array.isArray(raw.caregiver_schedules) && raw.caregiver_schedules.length!==item.caregivers.length))
      throw new Error("Athulya snapshot contains invalid, duplicate or incomplete schedule records");
    if((filters.care_manager_id && String(raw.care_manager_id??"")!==String(filters.care_manager_id))
      || (filters.client_id && String(raw.patient_id??"")!==String(filters.client_id)))
      throw new Error("Athulya returned a schedule outside the requested identity scope");
    identities.add(key);
  }
  return {fromDate:from,toDate:to,coverageFrom:payload.date_from,reconcileMissing:!filters.care_manager_id&&!filters.client_id&&!filters.branch_id};
}
async function fetchAthulyaSchedules({ apiBaseUrl, apiKey, filters = {}, fetchImpl = fetch, requireCompleteSnapshot = false }) {
  if (!apiKey) throw new Error("Athulya API key is not configured");
  const base = validateBaseUrl(apiBaseUrl);
  const url = new URL(`${base}/caremanager/clients`);
  if (filters.from_date && filters.to_date && filters.to_date < filters.from_date) throw new Error("to_date must be the same as or later than from_date");
  const requestFilters = { ...filters };
  // QA's mock API filters by source date. Request the preceding day as
  // well so an individual overnight caregiver checkout is not lost.
  // The selected day remains the reconciliation and visibility boundary.
  if(requireCompleteSnapshot && process.env.ENVIRONMENT==="qa" && filters.from_date)
    requestFilters.from_date=shiftScheduleDate(filters.from_date,-1);
  for (const key of ["from_date", "to_date", "care_manager_id", "branch_id", "client_id"]) {
    if (requestFilters[key] != null && String(requestFilters[key]).trim()) url.searchParams.set(key, String(requestFilters[key]).trim());
  }
  return resilientRequest(`athulya:${new URL(base).host}`, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const options = await mockCloudRunRequestOptions(url, { headers: { "x-api-key": apiKey, Accept: "application/json" }, signal: controller.signal });
      const response = await fetchImpl(url, options);
      const text = await response.text();
      if (!response.ok) {
        const error = new Error(`Athulya returned HTTP ${response.status}${text ? `: ${text.slice(0, 500)}` : ""}`);
        error.statusCode = response.status;
        const retryAfterSeconds = Number(response.headers?.get?.("retry-after"));
        if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) error.retryAfterMs = retryAfterSeconds * 1000;
        throw error;
      }
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error("Athulya response was not valid JSON"); }
      const records = sourceRecords(payload);
      const scope = requireCompleteSnapshot ? authoritativeSnapshotScope(payload,records,filters) : null;
      const fromDate = filters.from_date ? String(filters.from_date) : null;
      const toDate = filters.to_date ? String(filters.to_date) : null;
      // Keep only shifts that include the requested day, even when check-in starts earlier or checkout ends later.
      const overlaps = (start,end) => Boolean(start && end && (!fromDate || end >= fromDate) && (!toDate || start <= toDate));
      const scoped = records.filter(item => {
        if (overlaps(item.scheduleDate,item.scheduleEndDate)) return true;
        // A caregiver's resolved duty can extend beyond the parent dates.
        // Keep the original occurrence identity when importing a later day.
        return item.caregivers.some(c => {
          const t=resolveCaregiverTiming(item,c);
          const start=t.scheduledStartAt || t.scheduledEndAt;
          const end=t.scheduledEndAt || t.scheduledStartAt;
          return start && end && overlaps(localDateInTimeZone(new Date(start)),localDateInTimeZone(new Date(end)));
        });
      });
      return requireCompleteSnapshot ? {records:scoped,scope} : scoped;
    } finally { clearTimeout(timeout); }
  });
}

async function resolveAthulyaConnection(repository, organizationId) {
  const [integration, mock] = await Promise.all([
    repository.getAthulyaIntegration(organizationId),
    repository.getMockPlatformServerSettings(organizationId),
  ]);
  if (mock.enabled) {
    const apiKey = String(process.env.ATHULYA_MOCK_API_KEY || "");
    const upstream = String(process.env.MOCK_PLATFORM_UPSTREAM_URL || "").replace(/\/+$/, "");
    if (!apiKey || !upstream) throw new Error("The mock Athulya server is not configured");
    return {
      apiBaseUrl: validateBaseUrl(process.env.ATHULYA_MOCK_API_BASE_URL || `${upstream}/api`),
      apiKey,
      mode: "mock",
    };
  }
  if (process.env.ENVIRONMENT === "qa") throw new Error("QA requires the mock Athulya connection; live Athulya is disabled");
  if (!integration.enabled) throw new Error("Enable the Athulya integration before synchronising");
  if (!integration.encryptedApiKey) throw new Error("Athulya API key is not configured");
  return {
    apiBaseUrl: validateBaseUrl(integration.apiBaseUrl),
    apiKey: decryptSecret(integration.encryptedApiKey),
    mode: "live",
  };
}

function resolveAttendanceCallerId(callSettings = {}) {
  return callSettings.defaultFromNumber
    || callSettings.sarvam?.agentPhoneNumber
    || process.env.SARVAM_AGENT_PHONE_NUMBER
    || process.env.CHIEFVOICE_CALLER_ID
    || "";
}

function createAthulyaScheduleSyncHandler({ repository, queue }) {
  return async ({ runId, organizationId, filters = {} }) => {
    try {
      const connection = await resolveAthulyaConnection(repository, organizationId);
      const observedAt = queue.getDatabaseTime ? await queue.getDatabaseTime() : new Date();
      const {records,scope} = await fetchAthulyaSchedules({
        apiBaseUrl: connection.apiBaseUrl,
        apiKey: connection.apiKey,
        filters, requireCompleteSnapshot:true,
      });
      const upserted = await repository.upsertAthulyaSchedules(organizationId, records,{...scope,observedAt});
      const callSettings = await repository.getOrganizationCallSettings(organizationId);
      const fromNumber = resolveAttendanceCallerId(callSettings);
      const configuredGrace = Number(callSettings.lateScheduleGraceMinutes ?? process.env.ATHULYA_LATE_SCHEDULE_GRACE_MINUTES ?? 2);
      const lateScheduleGraceMinutes = Number.isInteger(configuredGrace) && configuredGrace >= 0 && configuredGrace <= 30
        ? configuredGrace
        : 2;
      let scheduledCalls = 0;
      let skippedSchedules = 0;
      for (const item of records) {
        const source = item.source || {};
        const status = String(source.schedule_status || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
        const scheduleId = String(source.schedule_id || "").trim();
        const schedulePk = String(source.schedule_pk || "").trim();
        if (!scheduleId) { skippedSchedules += 1; continue; }
        // Terminal closure is performed atomically with the source snapshot.
        if (["cancelled", "canceled", "completed", "complete"].includes(status)) continue;
        if (!["pending", "scheduled", "active", "confirmed", "approved", "assigned", "in_progress"].includes(status)) {
          skippedSchedules += 1;
          console.warn(`[athulya-sync] not scheduling calls for unrecognized schedule status schedule=${scheduleId} status=${status || "empty"}`);
          continue;
        }
        if (item.scheduleDate && item.scheduleEndDate && (item.scheduleTimesNormalized || item.scheduleDate !== item.scheduleEndDate)) {
          console.info(`[athulya-sync] resolved schedule stage dates schedule=${scheduleId} checkIn=${item.scheduleStartTime} checkInDate=${item.scheduleDate} checkOut=${item.scheduleEndTime} checkOutDate=${item.scheduleEndDate}`);
        }
        if (!fromNumber) {
          skippedSchedules += 1;
          console.warn(`[athulya-sync] caller ID missing; calls skipped schedule=${scheduleId}`);
          continue;
        }
        const patientId = String(source.patient_id || "").trim();
        const patient = (patientId && await repository.getActivePatientDirectoryRecord(organizationId, patientId))
          || { id: patientId, name: String(source.client_name || "").trim(), phoneNumber: "", address: String(source.patient_address || "").trim(), language: "ta",
            patientUhid: String(source.patient_uhid || "").trim(), branch: String(source.branch || "").trim() };
        const caregivers = Array.isArray(item.caregivers) ? item.caregivers : [];
        let scheduledForRecord = 0;
        const manager = {
          id: String(source.care_manager_id || "").trim(),
          name: String(source.care_manager_name || "").trim(),
          phone: String(source.care_manager_phone || "").trim(),
        };
        const createSessionFor = async ({ caregiverId, staff, timing, noCaregiverAssigned = false }) => {
          const {scheduledStartAt,scheduledEndAt} = timing;
          const language = String(staff.language || patient.language || "ta").trim().toLowerCase();
          const result = await repository.createAthulyaAttendanceSession({
            organizationId, scheduleId, schedulePk, caregiverId, staff, patient, fromNumber,
            scheduledStartAt, scheduledEndAt, language, sourceStatus: status, requireCurrentSource:true,
            metadata: {
              ...(queue.nativePublisher ? {athulyaConnectionMode:connection.mode} : {}),
              careManagerId: manager.id,
              careManagerName: manager.name,
              careManagerPhone: manager.phone,
              noCaregiverAssigned,
              athulyaScheduleDate:item.scheduleDate,
              branch: String(source.branch || "").trim(),
              serviceName: String(source.service_name || "").trim(),
              vendorCompany: String(source.vendor_company || "ATHULYA").trim() || "ATHULYA",
            },
          });
          if (!result.session || ['cancelled','completed'].includes(result.session.sessionStatus)) {
            skippedSchedules += 1;
            console.warn(`[athulya-sync] schedule changed after calls started; manual review required schedule=${scheduleId} caregiver=${caregiverId}`);
            return { session: null };
          }
          for (const stage of ["check_in", "check_out"]) {
            const stageTask = stage === "check_in" ? result.session.checkInTask : result.session.checkOutTask;
            const resolvedAt=stage==="check_in"?scheduledStartAt:scheduledEndAt;
            const sessionAt=stage==="check_in"?result.session.scheduledStartAt:result.session.scheduledEndAt;
            const stageContext=result.session.activeContext?.[stage==="check_in"?"checkIn":"checkOut"]||{};
            const managerInitial=noCaregiverAssigned && stageTask?.status==="escalated" && stageContext.reason==="no_caregiver_assigned" && !stageContext.currentCallAttemptId && !stageContext.careManagerAttemptNumber;
            if(!resolvedAt || !sessionAt || Date.parse(resolvedAt)!==new Date(sessionAt).getTime() || !stageTask || (stageTask.status!=="scheduled" && !managerInitial)) continue;
            const runAt = new Date(sessionAt);
            const now = queue.getDatabaseTime ? await queue.getDatabaseTime() : new Date();
            const lateByMs = now.getTime() - runAt.getTime();
            const withinLateGrace = lateByMs > 0 && lateByMs <= lateScheduleGraceMinutes * 60_000;
            if (lateByMs > lateScheduleGraceMinutes * 60_000) {
              if (stageTask.status === "scheduled") {
                const lateBySeconds = Math.floor(lateByMs / 1000);
                await repository.setStageStatus(result.session.id, stage, noCaregiverAssigned ? "review" : "missed", {
                  reason: noCaregiverAssigned ? "no_caregiver_assigned_schedule_imported_late" : "schedule_imported_after_scheduled_time",
                  importedAt: now.toISOString(),
                  lateBySeconds,
                  graceMinutes: lateScheduleGraceMinutes,
                });
                console.info(`[athulya-sync] late schedule stage skipped; no call placed schedule=${scheduleId} caregiver=${caregiverId} stage=${stage} lateBySeconds=${lateBySeconds} graceMinutes=${lateScheduleGraceMinutes}`);
              }
              continue;
            }
            const queueRunAt = withinLateGrace ? now : runAt;
            const callTargetRole = noCaregiverAssigned ? "care_manager" : "employee";
            if(noCaregiverAssigned && !managerInitial) await repository.setStageStatus(result.session.id,stage,"escalated",{reason:"no_caregiver_assigned"});
            const job = await queue.enqueue("place_call", {
              sessionId: result.session.id, taskId: stageTask?.id, stage, attemptNumber: 1, callTargetRole,
              ...(stageTask.dispatchGeneration ? {stageGeneration:stageTask.dispatchGeneration}:{}),
            }, {
              idempotencyKey: `call:${result.session.id}:${stage}:${callTargetRole}:1${stageTask.dispatchGeneration?`:g${stageTask.dispatchGeneration}`:''}`,
              runAt: queueRunAt,
              skipIfPast: !withinLateGrace,
            });
            if (!job) continue;
            if (job?.status === "queued" || job?.status === "running") {
              scheduledCalls += 1;
              if (withinLateGrace) {
                console.info(`[athulya-sync] late schedule stage queued immediately schedule=${scheduleId} caregiver=${caregiverId} stage=${stage} lateBySeconds=${Math.floor(lateByMs / 1000)} graceMinutes=${lateScheduleGraceMinutes}`);
              }
            }
          }
          scheduledForRecord += 1;
          return result;
        };
        for (const caregiver of caregivers) {
          const caregiverId = String(caregiver.id || "").trim();
          const timing = resolveCaregiverTiming(item,caregiver);
          if (!timing.scheduledStartAt && !timing.scheduledEndAt) {
            skippedSchedules += 1;
            console.info("[athulya-sync] attendance timing unavailable; calls skipped",{scheduleId,caregiverId,reason:timing.reason});
            continue;
          }
          if (["completed","complete","cancelled","canceled"].includes(String(caregiver.status || "").trim().toLowerCase())) continue;
          const staff = await repository.getActiveStaffDirectoryRecord(organizationId,caregiverId);
          if (!staff?.phoneNumber) continue;
          await createSessionFor({caregiverId,staff,timing});
        }
        if (scheduledForRecord === 0) {
          const timing=resolveNoCaregiverTiming(item);
          if(timing && manager.phone){
            await createSessionFor({caregiverId:"__no_caregiver_assigned__",staff:{id:"__no_caregiver_assigned__",name:"Caregiver not assigned",phoneNumber:"",language:patient.language||"ta"},timing,noCaregiverAssigned:true});
          }
          if(scheduledForRecord===0) skippedSchedules += 1;
        }
      }
      await repository.finishAthulyaSyncRun(runId, { status: "succeeded", recordsReceived: records.length, recordsUpserted: upserted });
      console.info(`[athulya-sync] completed run=${runId} records=${records.length} upserted=${upserted} callJobsQueued=${scheduledCalls} skipped=${skippedSchedules}`);
    } catch (error) {
      await repository.finishAthulyaSyncRun(runId, { status: "failed", errorMessage: String(error.message || error).slice(0, 2000) });
      throw error;
    }
  };
}

module.exports = { DEFAULT_BASE_URL, encryptSecret, decryptSecret, validateBaseUrl, fetchAthulyaSchedules, resolveAthulyaConnection, sourceRecords, caregiverRows, resolveCaregiverTiming, resolveNoCaregiverTiming, normalizeMatchingScheduleTimes, localScheduleDateTimeToUtc, localDateInTimeZone, latestDueAthulyaSyncSlot, resolveAttendanceCallerId, createAthulyaScheduleSyncHandler };
