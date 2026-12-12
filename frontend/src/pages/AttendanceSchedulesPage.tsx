import { refresh, scheduleKey, artifactInterval } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter, DetailsSection, DetailsAdditional } from "../components/ResizableDetailsDialog";
import { useToast } from "../components/ToastProvider";
import { Fragment, useEffect, useState } from "react";
import { suppressDuplicateDuties, buildAttendanceGroups, buildCaregiverRows, attendanceHighlightForRow, clearAttendanceHighlight, type AttendanceHighlight, type CaregiverAssignmentFilter } from "../utils/attendanceGroups";
import useMediaQuery from "@mui/material/useMediaQuery";
import { scrollAfterMobilePagination } from "../utils/mobileListPagination";
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Divider, Alert, Box, Button, Card, Chip, DialogContent, DialogTitle, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Grid, IconButton, LinearProgress, Tab, Tabs, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Tooltip, Typography } from "@mui/material";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import AccessTimeRoundedIcon from "@mui/icons-material/AccessTimeRounded";
import EventAvailableRoundedIcon from "@mui/icons-material/EventAvailableRounded";
import PendingActionsRoundedIcon from "@mui/icons-material/PendingActionsRounded";
import TaskAltRoundedIcon from "@mui/icons-material/TaskAltRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import GroupsRoundedIcon from "@mui/icons-material/GroupsRounded";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import PhoneRoundedIcon from "@mui/icons-material/PhoneRounded";
import { fetchAttendance, fetchAthulyaAttendanceSubmissions, fetchAthulyaSchedules, fetchAthulyaSyncRuns, fetchCallingSettings, fetchServerClock, fetchSessionArtifacts, serverNow, startAthulyaSync, submitAttendanceReviewDecision, type AttendanceRecord, type AthulyaAttendanceSubmission, type AthulyaSchedule, type SessionCallAttempt, type SessionTranscript } from "../api/client";
import { HeaderDateControls, PageHeader, StatusChip, OperationsTable, SearchFilterBar, DirectoryNameLink, DirectoryMobileCard, DirectoryMobileHeader, attendanceClosureLabel, attendanceClosureReason, operationsListCardSx, operationsListTableSx, operationsListMobileSx, operationsListPaginationSx } from "../components/OperationsUI";
import { CallRecording } from "../components/CallRecording";
import { ResponsiveCallHistory } from "../components/ResponsiveCallHistory";
import { buildCallTimeline, callOutcomeLabel, nextCallLabel, type CallRecipientFilter } from "../utils/attendanceCallTimeline";
import { attendanceStageReviewChip, isAttendanceUnreachable, chiefVoiceDisplayText, closedAttendanceStageStatus, attendanceTimeDifference, confirmedAttendanceTime, compactAttendanceReviewReason } from "../utils/attendanceStagePresentation";
import { caregiverDutyTiming, caregiverStageSourceLabel, dutyBounds, dutySpanLabel, scheduledInstant, matchingAttendance, unifiedAttendanceStatus, caregiverMatchesAttendance, type AttendanceStatus } from "../utils/attendanceDuty";

type ScheduleSortKey = "check_in" | "check_out" | "status" | "patient" | "caregivers" | "service";
type ScheduleSort = `${ScheduleSortKey}_${"ascending" | "descending"}`;

function todayInIndia(instant = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function shiftDate(date: string, days: number) {
  const instant = new Date(date + "T12:00:00Z");
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}

function scheduleDateLabel(value: string | null | undefined, referenceDate: string) {
  const date = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date || "—";
  const difference = (Date.parse(date + "T00:00:00Z") - Date.parse(referenceDate + "T00:00:00Z")) / 86_400_000;
  const relative = referenceDate === todayInIndia() ? (difference === -1 ? "Yesterday" : difference === 0 ? "Today" : difference === 1 ? "Tomorrow" : "") : (difference === -1 ? "Previous day" : difference === 0 ? "Selected day" : difference === 1 ? "Next day" : "");
  const formatted = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })
    .format(new Date(date + "T12:00:00Z"));
  return relative ? relative + " · " + formatted : formatted;
}

function caregiverPhoneForRecord(schedule: AthulyaSchedule, record: AttendanceRecord) {
  const employeeId = String(record.employee.id || "").trim().toLowerCase();
  if (!employeeId) return "";
  const matches = schedule.caregivers.filter((caregiver) => String(caregiver.id || "").trim().toLowerCase() === employeeId);
  return matches.length === 1 ? matches[0].phone : "";
}

function CaregiverContact({ phone, masked }: { phone?: string | null; masked?: string | null }) {
  const display = String(phone || "").trim();
  const dial = display.replace(/[\s().-]/g, "");
  const valid = /^\+?\d{7,15}$/.test(dial);
  return <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" display="block">Mobile number</Typography>
      <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>{valid ? display : masked || "Phone unavailable"}</Typography>
    </Box>
    {valid && <Button component="a" href={`tel:${dial}`} size="small" variant="outlined" startIcon={<PhoneRoundedIcon />} aria-label={`Call caregiver at ${display}`}>Call caregiver</Button>}
  </Stack>;
}

function attendanceTimeOnScheduleDate(dateValue: string | null | undefined, timeValue: string | null | undefined) {
  const date = String(dateValue || "").slice(0, 10);
  const time = String(timeValue || "").slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const instant = new Date(`${date}T${time}:00+05:30`);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

function currentTimeInIndia() {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date());
}

function serviceDateBounds(date: string) {
  const start = new Date(`${date}T00:00:00+05:30`);
  const end = new Date(`${date}T23:59:59.999+05:30`);
  return { fromDate: start.toISOString(), toDate: end.toISOString() };
}

function scheduleSubmissionEvents(schedule: AthulyaSchedule, submissions: AthulyaAttendanceSubmission[]) {
  const ids = new Set([schedule.athulyaScheduleId, schedule.athulyaSchedulePk].filter(Boolean));
  return submissions.filter((event) => event.scheduleId && ids.has(event.scheduleId));
}

type DutyFilter = "partially_assigned" | "time_not_assigned" | "all" | "upcoming" | "in_progress" | "attention" | "completed" | "cancelled";
type StageFilter = "all" | "check_in" | "check_out" | "overnight";
function matchesDutyFilter(status: AttendanceStatus, filter: DutyFilter) {
  if (filter === "all") return true;
  if (filter === "time_not_assigned") return status === "time not assigned";
  if (filter === "partially_assigned") return status === "partially assigned";
  if (filter === "attention") return ["attention_required", "delayed", "retry", "retry_scheduled", "escalated", "unresolved"].includes(status);
  if (filter === "completed") return status === "completed";
  if (filter === "cancelled") return ["cancelled", "cancelled in Athulya", "manually cancelled", "schedule replaced"].includes(status);
  return status === filter;
}
function matchesStageFilter(schedule: AthulyaSchedule, filter: StageFilter, date: string) {
  if (filter === "all") return true;
  return schedule.caregivers.some(c => {
    const timing=caregiverDutyTiming(schedule,c);
    const start=timing.scheduledStartAt ? new Date(timing.scheduledStartAt) : null;
    const end=timing.scheduledEndAt ? new Date(timing.scheduledEndAt) : null;
    if (filter === "check_in") return !!start && todayInIndia(start) === date;
    if (filter === "check_out") return !!end && todayInIndia(end) === date;
    return !!start && !!end && todayInIndia(start) !== todayInIndia(end);
  });
}
async function fetchDailyAttendance(date: string, search?: string) {
  const rows: AttendanceRecord[] = [];
  for (let offset = 0; ; offset += 500) {
    const batch = await fetchAttendance({ search, limit: 500, offset, fromDate: date, toDate: date, dateMode: "overlap" });
    rows.push(...batch);
    if (batch.length < 500) break;
  }
  return [...new Map(rows.map(row => [row.sessionId, row])).values()];
}

function caregiverInitials(caregiver: AthulyaSchedule["caregivers"][number]) {
  const words = String(caregiver.name || caregiver.id || "Caregiver").trim().split(/\s+/).filter(Boolean);
  return words.length > 1
    ? `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase()
    : words[0].slice(0, 2).toUpperCase();
}


function compactScheduleTime(value: string, scheduleDate: string | null | undefined) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  if (dateKey === scheduleDate) return scheduleClock(value);
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(date);
}

function localStageHint(records: AttendanceRecord[], stage: "checkIn" | "checkOut", scheduleDate: string | null | undefined, retryLimit?: number) {
  const candidates = records.map((record) => ({ record, value: record[stage], reason: record.stageReasons[stage] }));
  // A schedule can have multiple attendance sessions over time. Prefer the
  // most recently updated stage so an old `calling` session cannot mask a
  // newer failed/finished attempt.
  const priority = (status: string) => ["calling", "processing"].includes(status) ? 3 : ["retry", "follow_up", "escalated"].includes(status) ? 2 : ["review", "not_answered", "missed", "unresolved", "confirmed"].includes(status) ? 1 : 0;
  const current = candidates.sort((left, right) => {
    const updatedDifference = new Date(right.record.updatedAt).getTime() - new Date(left.record.updatedAt).getTime();
    return updatedDifference || priority(right.value.status) - priority(left.value.status);
  })[0];
  if (!current) return null;
  if (current.value.status === "calling") return "Calling now";
  if (current.value.status === "processing") return "Processing call";
  if (current.value.status === "review" && current.reason) return compactAttendanceReviewReason(current.reason, stage);
  if (["review", "not_answered", "missed"].includes(current.value.status)) return "Needs review";
  if (current.value.status === "retry" || (current.value.status === "follow_up" && current.reason !== "employee_requested_callback")) {
    const attempt = current.record[stage === "checkIn" ? "checkInAttemptCount" : "checkOutAttemptCount"] + 1;
    const count = retryLimit ? ` · attempt ${attempt} of ${retryLimit}` : ` · attempt ${attempt}`;
    return `Retry${count}${current.value.nextCallAt ? ` · ${compactScheduleTime(current.value.nextCallAt, scheduleDate)}` : " scheduled"}`;
  }
  if (current.value.status === "follow_up") {
    return current.value.nextCallAt ? `Callback · ${compactScheduleTime(current.value.nextCallAt, scheduleDate)}` : "Callback requested";
  }
  if (current.value.status === "escalated") {
    if (current.reason === "care_manager_requested_callback") {
      return `Care manager follow-up${current.value.nextCallAt ? ` · ${compactScheduleTime(current.value.nextCallAt, scheduleDate)}` : ""}`;
    }
    const storedAttempt = current.value.careManagerAttemptNumber || 0;
    const attempt = current.value.nextCallAt ? storedAttempt + 1 : Math.max(storedAttempt, 1);
    const limit = current.value.careManagerMaxAttempts || retryLimit;
    const count = limit ? ` · ${attempt} of ${limit}` : ` · ${attempt}`;
    return `Care manager retry${count}${current.value.nextCallAt ? ` · ${compactScheduleTime(current.value.nextCallAt, scheduleDate)}` : ""}`;
  }
  if (isAttendanceUnreachable(current.value.status, current.reason)) return "Care manager retry limit reached";
  if (current.value.status === "unresolved") return "Manual follow-up needed";
  return null;
}

function scheduleClock(value: string | null | undefined) {
  if (!value) return "—";
  const time = String(value).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(AM|PM)?$/i);
  if (time) {
    let hour = Number(time[1]);
    const minute = Number(time[2]);
    const meridiem = String(time[3] || "").toUpperCase();
    if (minute > 59) return value;
    if (meridiem) {
      if (hour < 1 || hour > 12) return value;
      hour = hour % 12 + (meridiem === "PM" ? 12 : 0);
    } else if (hour > 23) return value;
    const clock = new Date(Date.UTC(2000, 0, 1, hour, minute));
    return new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(clock);
  }
  const date = new Date(value);
  if (!Number.isNaN(date.getTime()) && /[T ]/.test(value)) {
    return new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(date);
  }
  return value;
}

function scheduleDayHint(value: string | null | undefined, referenceDate: string | null | undefined, showToday = false, actualToday = todayInIndia()) {
  if (!value || !referenceDate || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const localDate = todayInIndia(instant);
  const difference = (Date.parse(localDate + "T00:00:00Z") - Date.parse(referenceDate.slice(0,10) + "T00:00:00Z")) / 86_400_000;
  const formatted = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: localDate.slice(0,4) !== actualToday.slice(0,4) ? "numeric" : undefined }).format(instant);
  const relative = referenceDate === actualToday
    ? (difference === 0 ? (showToday ? "Today" : "") : difference === -1 ? "Yesterday" : difference === 1 ? "Tomorrow" : "")
    : (difference === 0 ? (showToday ? "Selected day" : "") : difference === -1 ? "Previous day" : difference === 1 ? "Next day" : "");
  return relative ? relative + " · " + formatted : formatted;
}

function dateTimeLabel(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
  }).format(date);
}

function AttendanceStage({ records, caregivers, externalStatus, stage, scheduleDate, referenceDate = scheduleDate, scheduledTime, emptyLabel, canAssessCall, retryLimit, now, compact = false, mobile = false, timingUnavailable = false, onReviewClick }: { records: AttendanceRecord[]; caregivers: AthulyaSchedule["caregivers"]; externalStatus?: string; stage: "checkIn" | "checkOut"; scheduleDate: string | null; referenceDate?: string | null; scheduledTime: string | null | undefined; emptyLabel: string; canAssessCall: boolean; retryLimit?: number; now: number; compact?: boolean; mobile?: boolean; timingUnavailable?: boolean; onReviewClick?: (sessionId: string, stage: "check_in" | "check_out") => void }) {
  const dueAt = scheduledInstant(scheduleDate, scheduledTime);
  const overdue = Boolean(dueAt && dueAt.getTime() <= now);
  const sourceClosed = ["cancelled", "canceled"].includes(String(externalStatus || "").trim().toLowerCase());
  const stageName = stage === "checkIn" ? "Checked In" : "Checked Out";
  const missingCaregivers = caregivers.filter((caregiver) => !records.some((record) => caregiverMatchesAttendance(record, caregiver)));
  const scheduledTimeLabel = scheduleClock(scheduledTime) === "—" ? emptyLabel : scheduleClock(scheduledTime);
  const scheduledDayHint = scheduleDayHint(scheduledTime, referenceDate, true, todayInIndia(new Date(now)));
  if (timingUnavailable) return <Stack spacing={0.35} alignItems="flex-start">
    <Typography variant="body2" color="text.secondary">Time not assigned</Typography>
    <Typography variant="caption" color="warning.dark">No automatic calls</Typography>
    {records.filter(record => record[stage].status === "confirmed").map(record => <Typography key={record.sessionId} variant="caption" color="success.main">Previously {stageName.toLowerCase()} · Confirmed</Typography>)}
  </Stack>;
  if (!records.length && !caregivers.length) return <Stack spacing={0.35} alignItems="flex-start">
    <Typography variant="body2" color={scheduleClock(scheduledTime) === "—" ? "text.disabled" : "text.secondary"} sx={{ minWidth: 68, whiteSpace: "nowrap" }}>
      {scheduledTimeLabel}
    </Typography>
    {scheduledDayHint && <Typography variant="caption" color="text.secondary">{scheduledDayHint}</Typography>}
    {canAssessCall && <StatusChip compact status={sourceClosed ? "not verified" : overdue ? "not attempted" : "upcoming"} />}
  </Stack>;

  return <Stack spacing={compact ? 0.35 : 0.65}>
    {records.map((record) => {
      const stageStatus = record[stage];
      const recordScheduledTime = stage === "checkIn" ? record.scheduledStartAt : record.scheduledEndAt;
      const stageScheduledTime = (compact || caregivers.length===1) && scheduledTime ? scheduledTime : recordScheduledTime || scheduledTime;
      const currentDue=scheduledInstant(scheduleDate,scheduledTime);
      const storedDue=scheduledInstant(scheduleDate,recordScheduledTime);
      const timingChanged=Boolean((compact || caregivers.length===1) && currentDue && storedDue && currentDue.getTime()!==storedDue.getTime());
      const recordDueAt = scheduledInstant(scheduleDate, recordScheduledTime || stageScheduledTime);
      const recordOverdue = Boolean(recordDueAt && recordDueAt.getTime() <= now);
      const attemptCount = stage === "checkIn" ? record.checkInAttemptCount : record.checkOutAttemptCount;
      const reason = stage === "checkIn" ? record.stageReasons.checkIn : record.stageReasons.checkOut;
      const reportedFutureTime = stage === "checkIn"
        ? record.stageReportedFutureTimes?.checkIn
        : record.stageReportedFutureTimes?.checkOut;
      const employeeRequestedDelay = stageStatus.status === "follow_up" && reason === "employee_requested_callback";
      const retryScheduled = stageStatus.status === "retry" || (stageStatus.status === "follow_up" && !employeeRequestedDelay);
      const legacyCompletionClosure = record.closure?.eventType === "attendance.athulya_schedule_completed" ||
        (["completed","complete"].includes(String(externalStatus || "").trim().toLowerCase()) &&
          record.closure?.eventType === "attendance.athulya_schedule_cancelled" && !record.closure?.sourceStatus);
      const closed = record.sessionStatus === "cancelled" && !legacyCompletionClosure && stageStatus.status !== "confirmed";
      const wasNotPlaced = !closed && recordOverdue && attemptCount === 0 && stageStatus.status === "scheduled";
      let displayStatus = stageStatus.status;
      if (stageStatus.status === "confirmed") displayStatus = stageName;
      else if (closed) displayStatus = closedAttendanceStageStatus(stageStatus.status,attemptCount,reason);
      else if (stageStatus.status === "scheduled") displayStatus = wasNotPlaced ? "not attempted" : attemptCount > 0 ? "call scheduled" : "upcoming";
      else if (employeeRequestedDelay) displayStatus = "delayed";
      else if (stageStatus.status === "retry") displayStatus = "retry";
      else if (stageStatus.status === "escalated") displayStatus = "escalated";
      else if (stageStatus.status === "unresolved") displayStatus = "unresolved";
      else if (retryScheduled && reason === "not_answered") displayStatus = "not answered";
      else if (retryScheduled) displayStatus = "retry scheduled";
      else if (stageStatus.status === "review") displayStatus = "needs review";
      if(timingChanged) displayStatus="needs review";
      const displayTime = stageScheduledTime;
      const actualLabel = confirmedAttendanceTime(recordDueAt, stageStatus.status, stageStatus.reportedAt);
      const primaryActual = !timingChanged && Boolean(actualLabel);
      const difference = primaryActual ? attendanceTimeDifference(recordDueAt, stageStatus.reportedAt, stage) : null;
      const stageHint = !closed || ["unresolved","review","not_answered","missed"].includes(stageStatus.status) ? localStageHint([record], stage, scheduleDate, retryLimit) : null;
      const closureHint = closed ? attendanceClosureReason(record, externalStatus) : "";
      const earlyClosure = Boolean(closed && (record.closure?.completionBeforeScheduledEnd || (record.closure?.closedAt && record.scheduledEndAt && Date.parse(record.closure.closedAt) < Date.parse(record.scheduledEndAt))) && closureHint.includes("before scheduled checkout"));
      const hint = [stageHint, earlyClosure ? "Source completed before scheduled checkout; reconcile" : null].filter(Boolean).join(" · ");
      const displayDayHint = scheduleDayHint(displayTime, referenceDate, true, todayInIndia(new Date(now)));
      return <Stack key={record.sessionId} spacing={0.45} sx={compact ? { minWidth: 0 } : { p: 0.75, border: "1px solid #dce5ef", borderLeft: "3px solid #91a9cf", borderRadius: 1.25, bgcolor: "#fff" }}>
        {!compact && <Typography variant="caption" color="primary.dark" fontWeight={750}>Caregiver · {record.employee.name || record.employee.id || "Unknown"}</Typography>}
        {!compact && record.employee.id && record.employee.name && <Typography variant="caption" color="text.secondary" sx={{ mt: "-3px !important" }}>ID {record.employee.id}</Typography>}
        <Stack spacing={0.15} alignItems="flex-start" sx={{ minWidth: 0 }}>
          <Stack direction={mobile ? "row" : "column"} alignItems={mobile ? "center" : "flex-start"} flexWrap="wrap" useFlexGap spacing={0.35} sx={{ minWidth: 0 }}>
            <Typography variant="body2" fontWeight={750} color={displayTime ? "text.primary" : "text.disabled"} sx={{ fontVariantNumeric:"tabular-nums", overflowWrap:"anywhere", lineHeight:1.25 }}>
              {displayTime ? scheduleClock(displayTime) : emptyLabel}
            </Typography>
            {mobile && primaryActual ? <TaskAltRoundedIcon color="success" aria-label={stageName} titleAccess={stageName} sx={{ fontSize:16, flexShrink:0 }} />
              : !timingChanged && !closed && ["review", "unresolved", "not_answered", "missed", "escalated"].includes(stageStatus.status)
              ? <StatusChip compact {...attendanceStageReviewChip(stageStatus.status, reason)} onClick={() => onReviewClick?.(record.sessionId, stage === "checkIn" ? "check_in" : "check_out")} />
              : <Tooltip title={closureHint} enterTouchDelay={0}><span><StatusChip compact status={displayStatus} /></span></Tooltip>}
            {reason === "future_reported_time" && <Chip size="small" color="warning" variant="outlined" label={`Future time reported${reportedFutureTime ? ` · ${compactScheduleTime(reportedFutureTime, scheduleDate)}` : ""}`} />}
          </Stack>
          {(displayTime || difference) && <Typography variant="caption" color="text.secondary" sx={{ fontSize:11,lineHeight:1.35,overflowWrap:"anywhere" }}>
            {difference ? <Box component="span" sx={{ color:difference.color }}>{difference.label}</Box> : "Scheduled time"}
          </Typography>}
          {displayDayHint && <Typography variant="caption" color="text.secondary" sx={{fontSize:11,lineHeight:1.25}}>{displayDayHint}</Typography>}
        </Stack>
        {timingChanged && <Typography variant="caption" color="warning.dark" sx={{fontSize:11}}>Timing changed · previous {dateTimeLabel(recordScheduledTime)}{stageStatus.status==="confirmed"?" (confirmed)":""}. Review current duty.</Typography>}
        {timingChanged && actualLabel && <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>Historical attendance confirmed</Typography>}
        {stageStatus.status !== "confirmed" && stageStatus.reportedAt && <Typography variant="caption" color="text.secondary" sx={{fontSize:11}}>Reported (unverified)</Typography>}
        {wasNotPlaced && <Tooltip title="No call attempt is recorded for this overdue stage. Check schedule dispatch and worker logs."><Typography variant="caption" color="error.main" sx={{ fontSize: 11, lineHeight: 1.2 }}>No call attempt recorded</Typography></Tooltip>}
        {hint && <Tooltip title={[stageHint,closureHint].filter(Boolean).join(" · ")}><Typography variant="caption" color={earlyClosure ? "warning.dark" : hint.startsWith("Retry") ? "error.main" : hint.startsWith("Care manager") ? "warning.dark" : hint.includes("follow-up") ? "error.main" : "text.secondary"} sx={{ fontSize: 11, lineHeight: 1.2, overflowWrap:"anywhere" }}>{hint}</Typography></Tooltip>}
        {closureHint && !earlyClosure && <Typography variant="caption" color="text.secondary" sx={{fontSize:11,lineHeight:1.2}}>Attendance not verified</Typography>}
      </Stack>;
    })}
    {missingCaregivers.map((caregiver) => <Stack key={"missing:" + caregiver.id} spacing={0.45} sx={compact ? { minWidth: 0 } : { p: 0.75, border: "1px solid #dce5ef", borderLeft: "3px solid #91a9cf", borderRadius: 1.25, bgcolor: "#fff" }}>
      {!compact && <Typography variant="caption" color="primary.dark" fontWeight={750}>Caregiver · {caregiver.name || caregiver.id || "Unknown"}</Typography>}
      {!compact && caregiver.id && caregiver.name && <Typography variant="caption" color="text.secondary" sx={{ mt: "-3px !important" }}>ID {caregiver.id}</Typography>}
      <Stack spacing={0.35} alignItems="flex-start">
        <Typography variant="body2" fontWeight={750} color={scheduleClock(scheduledTime) === "—" ? "text.disabled" : "text.primary"} sx={{ minWidth: 68, whiteSpace: "nowrap" }}>{scheduledTimeLabel}</Typography>
        {scheduledDayHint && <Typography variant="caption" color="text.secondary" fontWeight={650}>{scheduledDayHint}</Typography>}
        {canAssessCall && <StatusChip compact status={sourceClosed ? "not verified" : overdue ? "not attempted" : "upcoming"} />}
      </Stack>
    </Stack>)}
  </Stack>;
}
export function AttendanceSchedulesPage({ userRole = "admin" }: { userRole?: "admin" | "care_manager" }) {
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [selectedDate, setSelectedDate] = useState(() => todayInIndia());
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("");
  const [manager, setManager] = useState("");
  const [dutyFilter, setDutyFilter] = useState<DutyFilter>("all");
  const [stageFilter, setStageFilter] = useState<StageFilter>("all");
  const [caregiverFilter, setCaregiverFilter] = useState<CaregiverAssignmentFilter>("all");
  const [timingFilter,setTimingFilter] = useState("all");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  useEffect(() => setCollapsedGroups(new Set()), [selectedDate]);
  const [, setClockTick] = useState(0);
  const [hoveredAttendance, setHoveredAttendance] = useState<AttendanceHighlight | null>(null);
  const [sortBy, setSortBy] = useState<ScheduleSort>("check_in_descending");
  const [selectedSchedule, setSelectedSchedule] = useState<AthulyaSchedule | null>(null);
  const [reviewFocus, setReviewFocus] = useState<{ sessionId: string; stage: "check_in" | "check_out" } | null>(null);
  const [reviewActualTime, setReviewActualAt] = useState("");
  const [detailsTab, setDetailsTab] = useState<"overview" | "check_in" | "check_out" | "calls" | "sync">("overview");
  const [detailCaregiverKey, setDetailCaregiverKey] = useState("");
  const [stageCaregiverKey, setStageCaregiverKey] = useState("");
  const [stageSessionIds, setStageSessionIds] = useState<Record<string, string>>({});
  const [detailSessionId, setDetailSessionId] = useState("");
  const [callStage, setCallStage] = useState<"check_in" | "check_out">("check_in");
  const [recipientFilter, setRecipientFilter] = useState<CallRecipientFilter>("all");
  const [selectedCallId, setSelectedCallId] = useState("");
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [syncFilter, setSyncFilter] = useState("all");
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const resetCallSelection = () => { setSelectedCallId(""); setRecipientFilter("all"); setTranscriptOpen(false); };
  const resetDetails = () => { setStageCaregiverKey(""); setStageSessionIds({}); setDetailCaregiverKey(""); setDetailSessionId(""); setCallStage("check_in"); resetCallSelection(); setSyncFilter("all"); setTechnicalOpen(false); };
  const notify = useToast();
  const [activeScheduleSync, setActiveScheduleSync] = useState<{ runId: string; date: string } | null>(null);
  const queryClient = useQueryClient();
  const serverClock = useQuery({ queryKey: ["server-clock"], queryFn: fetchServerClock, staleTime: refresh.clock, refetchInterval: refresh.clock, retry: 2 });
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const clockNow = serverClock.data ? serverNow(serverClock.data).getTime() : Date.now();
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("md"));
  useEffect(() => { setRowsPerPage(isMobile ? 5 : 25); setPage(0); }, [isMobile]);
  const reviewDecision = useMutation({
    mutationFn: (action: "approve" | "cancel") => {
      if (!reviewFocus) throw new Error("Select an attendance stage to review.");
      const actualAt = action === "approve"
        ? attendanceTimeOnScheduleDate(reviewDate, reviewActualTime)
        : null;
      if (action === "approve" && !actualAt) throw new Error("Select a valid attendance time.");
      return submitAttendanceReviewDecision(reviewFocus.sessionId, {
        action, stage: reviewFocus.stage,
        ...(actualAt ? { actualAt: actualAt.toISOString() } : {}),
      });
    },
    onSuccess: async (_result, action) => {
      setReviewFocus(null);
      notify({ severity: "success", text: action === "approve" ? "Attendance marked completed and queued for Athulya submission." : "Duty cancelled." });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["attendance"] }),
        queryClient.invalidateQueries({ queryKey: ["session-artifacts"] }),
        queryClient.invalidateQueries({ queryKey: ["athulya-attendance-submissions"] }),
      ]);
    },
    onError: (error: any) => notify({ severity: "error", text: error?.response?.data?.error || error.message || "Could not save the review decision." }),
  });
  const isAdmin = userRole === "admin";
  const schedules = useQuery({
    queryKey: scheduleKey(selectedDate),
    queryFn: () => fetchAthulyaSchedules({ fromDate: selectedDate, toDate: selectedDate, limit: 5000 }),
    staleTime: refresh.schedules,
    refetchInterval: selectedDate === todayInIndia(new Date(clockNow)) ? refresh.schedules : false,
  });
  const syncRuns = useQuery({
    queryKey: ["athulya-sync-runs"],
    queryFn: fetchAthulyaSyncRuns,
    enabled: Boolean(activeScheduleSync),
    refetchInterval: activeScheduleSync ? 2_000 : false,
    retry: false,
  });
  const activeScheduleSyncRun = syncRuns.data?.find((run) => run.id === activeScheduleSync?.runId);
  const scheduleSync = useMutation({
    mutationFn: () => startAthulyaSync({ scheduleDate: selectedDate }),
    onSuccess: ({ runId, scheduleDate }) => {
      setActiveScheduleSync({ runId, date: scheduleDate });
      notify({ severity: "info", text: "Schedule refresh started for " + scheduleDate + "." });
    },
    onError: (error: any) => notify({ severity: "error", text: error?.response?.data?.error || error.message || "Could not refresh schedules." }),
  });
  useEffect(() => {
    if (!activeScheduleSync || !activeScheduleSyncRun || activeScheduleSyncRun.status === "running") return;
    notify(activeScheduleSyncRun.status === "succeeded"
      ? { severity: "success", text: "Schedule refresh completed. " + activeScheduleSyncRun.recordsUpserted + " schedules updated." }
      : { severity: "error", text: activeScheduleSyncRun.errorMessage || "Schedule refresh failed." });
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ["athulya-schedules", activeScheduleSync.date] }),
      queryClient.invalidateQueries({ queryKey: ["attendance"] }),
    ]);
    setActiveScheduleSync(null);
  }, [activeScheduleSync, activeScheduleSyncRun, queryClient]);
  const submissionQuery = useQuery({
    queryKey: ["athulya-attendance-submissions", selectedDate],
    queryFn: () => fetchAthulyaAttendanceSubmissions({ ...serviceDateBounds(selectedDate), limit: 500 }),
    enabled: isAdmin && Boolean(selectedSchedule) && detailsTab === "sync",
    refetchInterval: isAdmin && Boolean(selectedSchedule) && detailsTab === "sync" && selectedDate === todayInIndia(new Date(clockNow)) ? refresh.dashboard : false,
    retry: false,
  });
  const attendance = useQuery({
    queryKey: ["attendance", "schedule-status", selectedDate],
    queryFn: () => fetchDailyAttendance(selectedDate),
    refetchInterval: selectedDate === todayInIndia(new Date(clockNow)) ? refresh.attendance : false,
  });
  const callingSettings = useQuery({ queryKey: ["calling-settings"], queryFn: fetchCallingSettings, staleTime: refresh.settings });
  const scheduleAttendance = useQuery({
    queryKey: ["attendance", "schedule-detail", selectedSchedule?.id, selectedDate],
    enabled: Boolean(selectedSchedule),
    queryFn: async () => {
      const schedule = selectedSchedule;
      if (!schedule) return [];
      const ids = [schedule.athulyaScheduleId, schedule.athulyaSchedulePk].filter((value): value is string => Boolean(value));
      const matches = (await Promise.all(ids.map((search) => fetchDailyAttendance(selectedDate, search)))).flat()
        .filter((record) => ids.includes(record.assignmentId));
      return [...new Map(matchingAttendance(schedule, matches).map((record) => [record.sessionId, record])).values()];
    },
    refetchInterval: selectedSchedule && selectedDate === todayInIndia(new Date(clockNow)) ? refresh.attendance : false,
  });
  const schedulesData = schedules.data || [];
  const attendanceData = attendance.data || [];
  const submissionEvents = submissionQuery.data || [];
  const scheduleSessions = selectedSchedule
    ? (scheduleAttendance.data || matchingAttendance(selectedSchedule, attendanceData))
    : [];
  const enrichedSchedules = suppressDuplicateDuties(schedulesData.map((schedule) => {
    const localTasks = matchingAttendance(schedule, attendanceData);
    return { schedule, localTasks, caregiverRows: buildCaregiverRows(schedule, localTasks), status: unifiedAttendanceStatus(schedule, localTasks, clockNow) };
  }));
  const dateGroups = buildAttendanceGroups(enrichedSchedules);
  const groupBySchedule = new Map(dateGroups.flatMap(group => group.duties.map(duty => [duty.schedule.id, group] as const)));
  const branchOptions = [...new Set(schedulesData.map(schedule => schedule.branch).filter(Boolean))].sort();
  const managerOptions = [...new Map(schedulesData.filter(schedule => schedule.careManager.id).map(schedule => [schedule.careManager.id, schedule.careManager.name || schedule.careManager.id])).entries()].sort((a,b) => a[1].localeCompare(b[1]));
  const scopedSchedules = enrichedSchedules.filter(({ schedule, localTasks }) => (caregiverFilter === "all" || (caregiverFilter === "single" ? groupBySchedule.get(schedule.id)?.caregiverCount === 1 : (groupBySchedule.get(schedule.id)?.caregiverCount || 0) > 1)) && (!branch || schedule.branch === branch) && (!manager || schedule.careManager.id === manager) && matchesStageFilter(schedule, stageFilter, selectedDate) && (!search.trim() || [schedule.athulyaScheduleId, schedule.athulyaSchedulePk, schedule.patient.name, schedule.patient.uhid, schedule.careManager.name, schedule.careManager.id, ...schedule.caregivers.flatMap(c => [c.name,c.id]), ...localTasks.flatMap(record => [record.employee.name,record.employee.id])].join(" ").toLowerCase().includes(search.trim().toLowerCase())));
  const isPartial=(schedule:AthulyaSchedule,c:AthulyaSchedule["caregivers"][number])=>{const t=caregiverDutyTiming(schedule,c);return Boolean(t.scheduledStartAt)!==Boolean(t.scheduledEndAt);};
  const timingMatches = (schedule: AthulyaSchedule, source: string) => schedule.caregivers.some(c => source==="partial"?isPartial(schedule,c):caregiverDutyTiming(schedule,c).source === source);
  const sortedSchedules = scopedSchedules.filter(({schedule,status}) => (dutyFilter === "time_not_assigned" ? timingMatches(schedule,"unassigned") : dutyFilter==="partially_assigned"?timingMatches(schedule,"partial"):matchesDutyFilter(status,dutyFilter)) && (timingFilter === "all" || timingMatches(schedule,timingFilter))).sort((left, right) => {
    const a = left.schedule;
    const b = right.schedule;
    const startA = dutyBounds(a).start?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const startB = dutyBounds(b).start?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const endA = dutyBounds(a).end?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const endB = dutyBounds(b).end?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const sortKey = sortBy.replace(/_(ascending|descending)$/, "") as ScheduleSortKey;
    const descending = sortBy.endsWith("descending");
    let comparison = 0;
    if (sortKey === "check_in") comparison = startA - startB;
    else if (sortKey === "check_out") comparison = endA - endB;
    else {
      const valueFor = (schedule: AthulyaSchedule) => {
        if (sortKey === "status") return schedule.id === a.id ? left.status : right.status;
        if (sortKey === "patient") return schedule.patient.name || "";
        if (sortKey === "caregivers") return schedule.caregivers.map((caregiver) => caregiver.name || caregiver.phone || "").join(", ");
        return schedule.service || "";
      };
      comparison = valueFor(a).localeCompare(valueFor(b), undefined, { sensitivity: "base", numeric: true });
    }
    return descending ? -comparison : comparison;
  });
  const visibleGroups = buildAttendanceGroups(sortedSchedules.map(duty => {
    if (timingFilter==="all" && dutyFilter!=="time_not_assigned" && dutyFilter!=="partially_assigned") return duty;
    return {...duty,caregiverRows:duty.caregiverRows.filter(row => row.caregiver
      && (timingFilter==="all" || (timingFilter==="partial"?isPartial(duty.schedule,row.caregiver):caregiverDutyTiming(duty.schedule,row.caregiver).source===timingFilter))
      && (dutyFilter!=="partially_assigned" || isPartial(duty.schedule,row.caregiver))
      && (dutyFilter!=="time_not_assigned" || caregiverDutyTiming(duty.schedule,row.caregiver).source==="unassigned"))};
  }).filter(duty=>duty.caregiverRows.length));
  useEffect(() => setPage(0), [selectedDate, sortBy, search, branch, manager, stageFilter, dutyFilter, caregiverFilter,timingFilter]);
  useEffect(() => setPage(current => Math.min(current, Math.max(0, Math.ceil(visibleGroups.length / rowsPerPage) - 1))), [visibleGroups.length, rowsPerPage]);
  const safePage = Math.min(page, Math.max(0, Math.ceil(visibleGroups.length / rowsPerPage) - 1));
  const pageGroups = visibleGroups.slice(safePage * rowsPerPage, safePage * rowsPerPage + rowsPerPage);
  const countFor = (filter: DutyFilter) => filter==="partially_assigned" ? scopedSchedules.reduce((total,{schedule})=>total+schedule.caregivers.filter(c=>isPartial(schedule,c)).length,0) : filter === "time_not_assigned" ? scopedSchedules.reduce((total,{schedule}) => total + schedule.caregivers.filter(c => caregiverDutyTiming(schedule,c).source === "unassigned").length,0) : scopedSchedules.filter(({status}) => matchesDutyFilter(status,filter)).length;
  const today = todayInIndia(new Date(clockNow));
  const dateChoice = selectedDate === today ? "today" : selectedDate === shiftDate(today,-1) ? "yesterday" : selectedDate === shiftDate(today,1) ? "tomorrow" : "selected date";
  const selectDate = (value: string) => { setSelectedDate(value); setBranch(""); setManager(""); setPage(0); };
  const kpiValue = (filter: DutyFilter) => schedules.isSuccess && (filter === "all" || attendance.isSuccess) ? countFor(filter).toLocaleString() : "—";
  const dutyFilterSummary = ({ all: "", upcoming: "Upcoming", in_progress: "In Progress", attention: "Attention Required", completed: "Completed", cancelled: "Cancelled / closed", time_not_assigned:"Time Not Assigned", partially_assigned:"Partially Assigned" } satisfies Record<DutyFilter, string>)[dutyFilter];
  const clearFilters = () => { setSearch(""); setBranch(""); setManager(""); setDutyFilter("all"); setStageFilter("all"); setCaregiverFilter("all"); setTimingFilter("all"); };
  const dateLabel = selectedDate
    ? new Date(`${selectedDate}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })
    : "Choose a date";

  const selectedScheduleEvents = selectedSchedule ? scheduleSubmissionEvents(selectedSchedule, submissionEvents) : [];
  const detailDuties = selectedSchedule ? (groupBySchedule.get(selectedSchedule.id)?.duties.map(duty => duty.schedule) || [selectedSchedule]) : [];
  const currentDetailRows = selectedSchedule ? buildCaregiverRows(selectedSchedule, scheduleSessions) : [];
  // Keep historical sessions accessible, without treating them as current assignments.
  const claimedDetailSessions = new Set<string>();
  const detailRows = currentDetailRows.map(row => {
    const records = scheduleSessions.filter(record => !claimedDetailSessions.has(record.sessionId) &&
      (row.caregiver ? caregiverMatchesAttendance(record, row.caregiver) : record.employee.id === "__no_caregiver_assigned__"));
    records.forEach(record => claimedDetailSessions.add(record.sessionId));
    return { ...row, allRecords: records, historical: false };
  });
  for (const record of scheduleSessions) {
    if (!claimedDetailSessions.has(record.sessionId)) detailRows.push({
      key: "history:" + record.sessionId, caregiver: null, employee: record.employee, records: [record], allRecords: [record], historical: true,
    });
  }
  const visibleStageRows = detailRows.length <= 1 || !detailRows.some(row => row.key === stageCaregiverKey) ? detailRows : detailRows.filter(row => row.key === stageCaregiverKey);
  const detailRow = detailRows.find(row => row.allRecords.some(record => record.sessionId === (reviewFocus?.sessionId || detailSessionId)))
    || detailRows.find(row => row.key === detailCaregiverKey) || detailRows[0];
  const detailRecord = detailRow?.allRecords.find(record => record.sessionId === (reviewFocus?.sessionId || detailSessionId))
    || detailRow?.records[0] || null;
  const conversationQueries = useQueries({ queries: scheduleSessions.map((record) => queryOptions({
    queryKey: ["session-artifacts", record.sessionId],
    queryFn: () => fetchSessionArtifacts(record.sessionId),
    enabled: Boolean(selectedSchedule) && ((detailsTab === "calls" && record.sessionId === detailRecord?.sessionId) || (detailsTab === "overview" && record.sessionId === reviewFocus?.sessionId)),
    retry: false,
    staleTime: query => artifactInterval(query.state.data?.session.sessionStatus, refresh.attendance) === false ? refresh.history : 0,
    refetchInterval: query => selectedSchedule && ((detailsTab === "calls" && record.sessionId === detailRecord?.sessionId) || (detailsTab === "overview" && record.sessionId === reviewFocus?.sessionId)) ? artifactInterval(query.state.data?.session.sessionStatus, refresh.attendance) : false,
  })) });
  const detailQuery = conversationQueries[scheduleSessions.findIndex(record => record.sessionId === detailRecord?.sessionId)];
  const detailArtifacts = detailQuery?.data;
  const detailStageKey = (detailsTab === "check_out" || (detailsTab === "calls" && callStage === "check_out")) ? "checkOut" : "checkIn";
  const detailStage = detailRecord?.[detailStageKey];
  const detailReason = detailRecord?.stageReasons[detailStageKey];
  const detailCompletionClosure = detailRecord?.closure?.eventType === "attendance.athulya_schedule_completed" ||
    (["completed","complete"].includes(String(selectedSchedule?.status || "").trim().toLowerCase()) &&
      detailRecord?.closure?.eventType === "attendance.athulya_schedule_cancelled" && !detailRecord?.closure?.sourceStatus);
  const detailClosed = detailRecord?.sessionStatus === "cancelled" && !detailCompletionClosure;
  const detailTiming = selectedSchedule && detailRow?.caregiver ? caregiverDutyTiming(selectedSchedule, detailRow.caregiver) : null;
  const effectiveTime = detailStageKey === "checkIn" ? detailTiming?.scheduledStartAt : detailTiming?.scheduledEndAt;
  const recordedTime = detailStageKey === "checkIn" ? detailRecord?.scheduledStartAt : detailRecord?.scheduledEndAt;
  const timingChanged = Boolean(detailRow?.caregiver && detailRecord && (!effectiveTime || !recordedTime || Date.parse(effectiveTime) !== Date.parse(recordedTime)));
  const stageAttemptCount = detailRecord ? (detailStageKey === "checkIn" ? detailRecord.checkInAttemptCount + detailRecord.checkInCareManagerAttemptCount : detailRecord.checkOutAttemptCount + detailRecord.checkOutCareManagerAttemptCount) : 0;
  const displayStage = detailStage ? timingChanged || detailRow?.historical ? "needs review" : detailClosed ? closedAttendanceStageStatus(detailStage.status, stageAttemptCount, detailReason) : isAttendanceUnreachable(detailStage.status, detailReason) ? "unreachable" : detailStage.status : effectiveTime ? "not verified" : "time not assigned";
  const timeline = buildCallTimeline(detailArtifacts?.callAttempts || [], callStage, recipientFilter);
  const selectedCall = timeline.find(item => item.attempt.id === selectedCallId) || timeline.at(-1);
  const filteredSubmissions = [...selectedScheduleEvents].filter(event => syncFilter === "all" || event.status === syncFilter).sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const detailRowName = (row: typeof detailRows[number]) => row.caregiver?.name || row.employee?.name || (row.caregiver ? row.caregiver.id || "Caregiver" : "No caregiver assigned");
  const selectDetailRow = (key: string) => { if (reviewDecision.isPending) return; setDetailCaregiverKey(key); setDetailSessionId(""); setReviewFocus(null); resetCallSelection(); };
  const viewStage = (key: string, stage: "check_in" | "check_out", calls = false) => {
    if (reviewDecision.isPending) return;
    selectDetailRow(key); if (!calls) setStageCaregiverKey(key); setCallStage(stage); setDetailsTab(calls ? "calls" : stage);
  };
  const reviewRecord = scheduleSessions.find((record) => record.sessionId === reviewFocus?.sessionId);
  const reviewScheduledAt = reviewFocus?.stage === "check_out" ? reviewRecord?.scheduledEndAt : reviewRecord?.scheduledStartAt;
  const reviewInstant = reviewScheduledAt ? new Date(reviewScheduledAt) : null;
  const reviewDate = reviewInstant && Number.isFinite(reviewInstant.getTime())
    ? new Date(reviewInstant.getTime() + 330 * 60_000).toISOString().slice(0, 10)
    : selectedSchedule?.date;
  const openReview = (schedule: AthulyaSchedule, sessionId: string, stage: "check_in" | "check_out") => {
    setSelectedSchedule(schedule);
    resetDetails();
    setDetailSessionId(sessionId);
    setCallStage(stage);
    setDetailsTab("overview");
    setReviewFocus({ sessionId, stage });
    setReviewActualAt(currentTimeInIndia());
  };
  const openDetails = (schedule: AthulyaSchedule) => {
    setSelectedSchedule(schedule);
    resetDetails();
    setDetailsTab("overview");
    setReviewFocus(null);
  };
  const closeDetails = () => {
    if (reviewDecision.isPending) return;
    setSelectedSchedule(null);
    setReviewFocus(null);
  };
  const activeSortKey = sortBy.replace(/_(ascending|descending)$/, "") as ScheduleSortKey;
  const activeSortDirection = sortBy.endsWith("descending") ? "desc" : "asc";
  const changeSort = (key: ScheduleSortKey) => setSortBy((current) => {
    const currentKey = current.replace(/_(ascending|descending)$/, "");
    const nextDirection = currentKey === key && current.endsWith("ascending") ? "descending" : "ascending";
    return `${key}_${nextDirection}` as ScheduleSort;
  });

  return <Stack spacing={{xs:1,md:1.75}} sx={{ height:{xs:"auto",md:"calc(100dvh - 152px)"}, minHeight:{xs:0,md:440}, pb:0, minWidth: 0, overflow: { md: "hidden" } }}>
    <PageHeader title="Attendance" inlineMobileActions titleActions={<Tooltip title={scheduleSync.isPending ? "Starting refresh…" : activeScheduleSync ? "Syncing schedules…" : "Refresh schedules"}><span style={{display:"inline-flex"}}><IconButton size="small" aria-label="Refresh schedules for selected date" aria-busy={scheduleSync.isPending || Boolean(activeScheduleSync)} disabled={scheduleSync.isPending || Boolean(activeScheduleSync)} onClick={() => scheduleSync.mutate()} sx={{width:36,height:36,border:0,bgcolor:"transparent",color:"text.secondary","&:hover":{bgcolor:"action.hover",color:"text.primary"}}}><SyncRoundedIcon fontSize="small" sx={scheduleSync.isPending || activeScheduleSync ? {animation:"attendanceRefreshSpin 1.2s linear infinite","@keyframes attendanceRefreshSpin":{"0%":{transform:"rotate(0deg)"},"100%":{transform:"rotate(360deg)"}},"@media (prefers-reduced-motion: reduce)":{animation:"none"}} : undefined}/></IconButton></span></Tooltip>} actions={<HeaderDateControls label="Schedule date" value={selectedDate} today={today} onChange={selectDate}/>} />
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2,minmax(0,1fr))", sm: "repeat(3,minmax(0,1fr))", lg:"repeat(7,minmax(0,1fr))" }, gap: { xs: 0.75, sm: 1.25 }, flexShrink: 0 }}>
      {([
        { key: "all", label: "Total Duties", icon: <EventAvailableRoundedIcon />, tint: "#e9efff", accent: "#1557c0" },
        { key: "upcoming", label: "Upcoming", icon: <PendingActionsRoundedIcon />, tint: "#fff3df", accent: "#b8751a" },
        { key: "in_progress", label: "In Progress", icon: <AccessTimeRoundedIcon />, tint: "#e9efff", accent: "#1557c0" },
        { key: "attention", label: "Attention Required", icon: <ErrorOutlineRoundedIcon />, tint: "#fff0ed", accent: "#c44747" },
        { key: "completed", label: "Completed", icon: <TaskAltRoundedIcon />, tint: "#e5f5ee", accent: "#178264" },
        { key:"time_not_assigned",label:"Time Not Assigned",icon:<ErrorOutlineRoundedIcon />,tint:"#fff3df",accent:"#b8751a" },
        { key:"partially_assigned",label:"Partially Assigned",icon:<ErrorOutlineRoundedIcon />,tint:"#fff3df",accent:"#b8751a" },
      ] as const).map(kpi => <Card key={kpi.key} component="button" type="button" variant="outlined" aria-label={`Filter by ${kpi.label}: ${kpiValue(kpi.key)}`} onClick={() => { setDutyFilter(kpi.key); setPage(0); }} sx={{ display: "flex", alignItems: "center", gap: { xs: 0.75, sm: 1.25 }, width: "100%", minWidth: 0, height: { xs: 60, md: 72 }, gridColumn: "auto", px: { xs: 1, lg: 1.5 }, py: 0.75, textAlign: "left", cursor: "pointer", fontFamily: "inherit", "&:hover": { bgcolor: "action.hover" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: -2 } }}>
        <Box sx={{ width: { xs: 28, lg: 34 }, height: { xs: 28, lg: 34 }, flexShrink: 0, display: "grid", placeItems: "center", borderRadius: 2, bgcolor: kpi.tint, color: kpi.accent, "& .MuiSvgIcon-root": { fontSize: 19 } }}>{kpi.icon}</Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.15, fontWeight: 600, fontSize: { xs: 11, lg: 12 } }}>{kpi.label}</Typography>
          <Typography component="div" sx={{ fontSize: 22, fontWeight: 750, lineHeight: 1.1, fontVariantNumeric: "tabular-nums", mt: 0.25 }}>{kpiValue(kpi.key)}</Typography>
        </Box>
      </Card>)}
    </Box>
    <Card sx={operationsListCardSx}>
      {schedules.isLoading && <LinearProgress />}
      {schedules.isError && <Alert severity="error" sx={{ m: { xs: 0.5, sm: 2 } }}>Scheduled duties could not be loaded.</Alert>}
      {attendance.isError && <Alert severity="warning" sx={{ m: { xs: 0.5, sm: 2 } }}>Attendance updates could not be loaded.</Alert>}
      {schedulesData.length >= 5000 && <Alert severity="warning">Schedule limit reached; results and KPI totals may be incomplete.</Alert>}
      <SearchFilterBar stickyOnMobile search={search} onSearchChange={setSearch} searchLabel="Search patient, caregiver, care manager or schedule ID" resultCount={sortedSchedules.length} resultLabel="duties" showResultCount={false} filterSummary={[dutyFilterSummary, caregiverFilter === "single" ? "Single caregiver" : caregiverFilter === "multiple" ? "Multiple caregivers" : ""].filter(Boolean).join(" · ")} showDone activeFilters={Number(!!branch) + Number(!!manager) + Number(dutyFilter !== "all") + Number(stageFilter !== "all") + Number(caregiverFilter !== "all") + Number(timingFilter !== "all")} onClearFilters={clearFilters} filters={<>
          <FormControl component="fieldset">
            <FormLabel component="legend" sx={{ fontSize: 13, fontWeight: 600 }}>Attendance stage</FormLabel>
            <RadioGroup value={stageFilter} onChange={event => setStageFilter(event.target.value as StageFilter)} sx={{ "& .MuiFormControlLabel-label": { fontSize: 13 }, "& .MuiRadio-root": { py: 0.5 } }}>
              <FormControlLabel value="all" control={<Radio size="small" />} label="All duties" />
              <FormControlLabel value="check_in" control={<Radio size="small" />} label={dateChoice === "today" ? "Check-ins today" : "Check-ins on selected date"} />
              <FormControlLabel value="check_out" control={<Radio size="small" />} label={dateChoice === "today" ? "Check-outs today" : "Check-outs on selected date"} />
              <FormControlLabel value="overnight" control={<Radio size="small" />} label="Overnight / multi-day duties" />
            </RadioGroup>
          </FormControl>
          <Divider />
          <TextField select size="small" label="Branch" value={branch} onChange={event => setBranch(event.target.value)}><MenuItem value="">All branches</MenuItem>{branchOptions.map(value => <MenuItem key={value} value={value}>{value}</MenuItem>)}</TextField>
          {isAdmin && <TextField select size="small" label="Care manager" value={manager} onChange={event => setManager(event.target.value)}><MenuItem value="">All care managers</MenuItem>{managerOptions.map(([id,name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}</TextField>}
          <TextField select size="small" label="Caregiver assignment" value={caregiverFilter} onChange={event => setCaregiverFilter(event.target.value as CaregiverAssignmentFilter)}><MenuItem value="all">All assignments</MenuItem><MenuItem value="single">Single caregiver</MenuItem><MenuItem value="multiple">Multiple caregivers</MenuItem></TextField>
          <TextField select size="small" label="Timing source" value={timingFilter} onChange={event => setTimingFilter(event.target.value)}><MenuItem value="all">All timing sources</MenuItem><MenuItem value="caregiver_schedule">Caregiver schedule</MenuItem><MenuItem value="patient_schedule">Patient schedule (fallback)</MenuItem><MenuItem value="mixed">Mixed timings</MenuItem><MenuItem value="unassigned">Time not assigned / review</MenuItem><MenuItem value="partial">Partially assigned</MenuItem></TextField>
          <TextField select size="small" label="Duty status" value={dutyFilter} onChange={event => setDutyFilter(event.target.value as DutyFilter)}>{([["all","All statuses"],["upcoming","Upcoming"],["in_progress","In progress"],["attention","Attention required"],["completed","Completed"],["cancelled","Cancelled"],["time_not_assigned","Time not assigned"],["partially_assigned","Partially assigned"]] as const).map(([value,label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}</TextField>
        </>} />
      {isMobile && <Stack spacing={1} sx={operationsListMobileSx}>
        {pageGroups.map(group => {
          const first = group.duties[0].schedule;
          const count = groupBySchedule.get(first.id)?.caregiverCount ?? group.caregiverCount;
          const multiple = count > 1;
          const expanded = !multiple || !collapsedGroups.has(group.key);
          const multiDuty = group.duties.length > 1;
          const emptyLabel = attendance.isLoading ? "Loading…" : attendance.isError ? "Unavailable" : "—";
          return <DirectoryMobileCard key={group.key}>
            <Stack spacing={0.35} sx={{ p: 0 }}>
              {multiDuty ? <Box>
                <DirectoryNameLink name={first.patient.name || "Patient"} accessibleLabel={"View first duty for " + (first.patient.name || "Patient")} onOpen={() => openDetails(first)} />
                <Typography variant="caption" color="text.secondary" display="block">Patient ID · {first.patient.uhid || first.patient.id || "—"}</Typography>
                <Typography variant="caption" color="text.secondary" display="block">Duty date · {scheduleDateLabel(first.date, selectedDate)}</Typography>
              </Box> : <DirectoryMobileHeader name={first.patient.name || "Patient"}
                subtitle={<>Schedule {first.athulyaScheduleId || first.athulyaSchedulePk || "—"} · {scheduleDateLabel(first.date, selectedDate)}{dutySpanLabel(first) ? " · " + dutySpanLabel(first) : ""}</>}
                status={<StatusChip compact status={group.duties[0].status} />} onOpen={() => openDetails(first)} />}
              <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>Care Manager · {first.careManager.name || first.careManager.id || "Unassigned"}</Typography>
              {multiple && <Button fullWidth aria-expanded={expanded} onClick={() => setCollapsedGroups(previous => {
                const next = new Set(previous);
                if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
                return next;
              })} startIcon={<GroupsRoundedIcon />} endIcon={<ExpandMoreRoundedIcon sx={{ transform: expanded ? "rotate(180deg)" : "none" }} />} sx={{ justifyContent: "flex-start", bgcolor: "primary.light", color: "primary.dark", borderRadius: 1, minHeight: 40, px: 1, "& .MuiButton-endIcon": { ml: "auto" } }}>
                {count} Caregivers{group.caregiverCount !== count ? " · " + group.caregiverCount + " shown" : ""}
              </Button>}
              {expanded && group.duties.map(({schedule, caregiverRows: rows, status}) => <Stack key={schedule.id} spacing={0.35} sx={multiple ? { borderLeft: "3px solid", borderColor: "primary.main", pl: 1 } : {}}>
                {multiDuty && <DirectoryMobileHeader name={"Schedule " + (schedule.athulyaScheduleId || schedule.athulyaSchedulePk || "—")} subtitle={<>{scheduleDateLabel(schedule.date, selectedDate)}{dutySpanLabel(schedule) ? " · " + dutySpanLabel(schedule) : ""}</>} status={<StatusChip compact status={status}/>} onOpen={() => openDetails(schedule)} />}
                <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3, overflowWrap: "anywhere" }}>{schedule.service || "Service not specified"}{schedule.carePlan && schedule.carePlan !== schedule.service ? " · " + schedule.carePlan : ""}</Typography>
              <Stack spacing={0.35} divider={<Divider flexItem />}>
                {rows.map((row) => <Box key={row.key} sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={700} sx={{ fontSize: 13, lineHeight:1.3, overflowWrap: "anywhere" }}>
                    {row.caregiver?.name || row.employee?.name || (row.caregiver || row.employee ? "Caregiver" : "No caregiver assigned")}
                    {(row.caregiver?.id || row.employee?.id) && <Box component="span" sx={{color:"text.secondary",fontWeight:400,fontSize:11}}> · Staff ID {row.caregiver?.id || row.employee?.id}</Box>}
                  </Typography>
                  <Grid container spacing={0.5} sx={{ borderTop: "1px solid", borderColor: "divider", mt: 0.25, pt: 0.25 }}>
                    <Grid size={{ xs: 6 }}>
                      <Box sx={{ minWidth: 0, height: "100%", pt: 0.15, "& .MuiChip-root": { maxWidth: "100%", height: "auto", minHeight: 22 }, "& .MuiChip-label": { whiteSpace: "normal", overflowWrap: "anywhere", py: 0.25, lineHeight: 1.25 } }}>
                        <Typography variant="caption" color="text.secondary" fontWeight={700} display="block" sx={{ mb: 0.35 }}>Check in</Typography>
                        <AttendanceStage records={row.records} caregivers={row.caregiver ? [row.caregiver] : []} compact mobile externalStatus={schedule.status} stage="checkIn" scheduleDate={schedule.date} referenceDate={selectedDate} scheduledTime={caregiverDutyTiming(schedule,row.caregiver).scheduledStartAt} timingUnavailable={Boolean(row.caregiver && !caregiverDutyTiming(schedule,row.caregiver).scheduledStartAt)} retryLimit={callingSettings.data?.retry.maxConsecutiveNoAnswer} canAssessCall={attendance.isSuccess} now={clockNow} emptyLabel={emptyLabel} onReviewClick={(sessionId, stage) => openReview(schedule, sessionId, stage)} />
                      </Box>
                    </Grid>
                    <Grid size={{ xs: 6 }}>
                      <Box sx={{ minWidth: 0, height: "100%", pt: 0.15, "& .MuiChip-root": { maxWidth: "100%", height: "auto", minHeight: 22 }, "& .MuiChip-label": { whiteSpace: "normal", overflowWrap: "anywhere", py: 0.25, lineHeight: 1.25 } }}>
                        <Typography variant="caption" color="text.secondary" fontWeight={700} display="block" sx={{ mb: 0.35 }}>Check out</Typography>
                        <AttendanceStage records={row.records} caregivers={row.caregiver ? [row.caregiver] : []} compact mobile externalStatus={schedule.status} stage="checkOut" scheduleDate={schedule.date} referenceDate={selectedDate} scheduledTime={caregiverDutyTiming(schedule,row.caregiver).scheduledEndAt} timingUnavailable={Boolean(row.caregiver && !caregiverDutyTiming(schedule,row.caregiver).scheduledEndAt)} retryLimit={callingSettings.data?.retry.maxConsecutiveNoAnswer} canAssessCall={attendance.isSuccess} now={clockNow} emptyLabel={emptyLabel} onReviewClick={(sessionId, stage) => openReview(schedule, sessionId, stage)} />
                      </Box>
                    </Grid>
                  </Grid>
                </Box>)}
              </Stack>
              </Stack>)}
            </Stack>
          </DirectoryMobileCard>;
        })}
        {schedules.isSuccess && sortedSchedules.length === 0 && <Alert severity="info">{schedulesData.length ? "No duties match the selected filters." : "No schedules found for " + dateLabel + "."}</Alert>}
      </Stack>}
      {!isMobile && <>
      <OperationsTable sx={operationsListTableSx}>
        <Table size="small" stickyHeader sx={{ minWidth: 850 }} aria-label="Attendance and schedules">
          <TableHead><TableRow>
            {([{ key: "patient", label: "Patient" }, { key: "caregivers", label: "Caregiver" }, { key: "service", label: "Service & Schedule" }, { key: "check_in", label: "Check-in" }, { key: "check_out", label: "Check-out" }, { key: "status", label: "Duty status" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? activeSortDirection : false}>
              <TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? activeSortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
            </TableCell>)}
          </TableRow></TableHead>
          <TableBody>
            {pageGroups.map(group => {
              const groupRowCount = group.duties.reduce((sum, duty) => sum + duty.caregiverRows.length, 0);
              const count = groupBySchedule.get(group.duties[0].schedule.id)?.caregiverCount ?? group.caregiverCount;
              return <Fragment key={group.key}>{group.duties.map(({schedule, caregiverRows, status}, dutyIndex) => {
              const emptyLabel = attendance.isLoading ? "Loading…" : attendance.isError ? "Unavailable" : "—";
              return <Fragment key={schedule.id}>
                {caregiverRows.map((caregiverRow, caregiverIndex) => {
                  const patientTarget = { groupKey: group.key, scheduleId: null, rowKey: null };
                  const scheduleTarget = { groupKey: group.key, scheduleId: schedule.id, rowKey: null };
                  const caregiverTarget = { groupKey: group.key, scheduleId: schedule.id, rowKey: caregiverRow.key };
                  const highlight = attendanceHighlightForRow(hoveredAttendance, group.key, schedule.id, caregiverRow.key);
                  const isCaregiverHovered = highlight.caregiver;
                  const enterPatientGroup = () => setHoveredAttendance(patientTarget);
                  const leavePatientGroup = () => setHoveredAttendance(current => clearAttendanceHighlight(current, patientTarget));
                  const enterScheduleGroup = () => setHoveredAttendance(scheduleTarget);
                  const leaveScheduleGroup = () => setHoveredAttendance(current => clearAttendanceHighlight(current, scheduleTarget));
                  const enterCaregiverRow = () => setHoveredAttendance(caregiverTarget);
                  const leaveCaregiverRow = () => setHoveredAttendance(current => clearAttendanceHighlight(current, caregiverTarget));
                  const neutralHighlight = "#f1f3f4";
                  const patientHighlightSx = {
                    bgcolor: highlight.patient ? neutralHighlight : undefined,
                    transition: "background-color .12s ease",
                  };
                  const cellHighlightSx = {
                    bgcolor: highlight.schedule ? neutralHighlight : undefined,
                    transition: "background-color .12s ease",
                  };
                  const rowHighlightSx = {
                    bgcolor: highlight.row ? neutralHighlight : undefined,
                    transition: "background-color .12s ease",
                  };
                  return <TableRow key={caregiverRow.key} sx={{
                    "& > .MuiTableCell-root": { borderBottomColor: "divider" },
                  }}>
                    {dutyIndex === 0 && caregiverIndex === 0 && <TableCell
                      rowSpan={groupRowCount}
                      tabIndex={0}
                      onMouseEnter={enterPatientGroup}
                      onMouseLeave={leavePatientGroup}
                      onFocus={enterPatientGroup}
                      onBlur={leavePatientGroup}
                      sx={{ minWidth: 190, verticalAlign: "middle", ...(count > 1 ? { borderLeft: "3px solid", borderLeftColor: "primary.main" } : {}), ...patientHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}
                    >
                      <DirectoryNameLink name={schedule.patient.name || "Patient"} accessibleLabel={"View duty details for " + (schedule.patient.name || "Patient")} onOpen={() => openDetails(schedule)} />
                      <Typography variant="caption" color="text.secondary" display="block">Care Manager · {schedule.careManager.name || schedule.careManager.id || "Unassigned"}</Typography>
                      <Typography variant="caption" color="text.secondary" display="block">Duty date · {scheduleDateLabel(schedule.date, selectedDate)}</Typography>
                      {count > 1 && <Chip icon={<GroupsRoundedIcon />} size="small" label={count + " Caregivers" + (group.caregiverCount !== count ? " · " + group.caregiverCount + " shown" : "")} sx={{ mt: 0.5, bgcolor: "primary.light", color: "primary.dark", fontWeight: 700, borderRadius: 1, "& .MuiChip-icon": { color: "inherit" } }}/>}
                    </TableCell>}
                    <TableCell
                      tabIndex={0}
                      onMouseEnter={enterCaregiverRow}
                      onMouseLeave={leaveCaregiverRow}
                      onFocus={enterCaregiverRow}
                      onBlur={leaveCaregiverRow}
                      sx={{ minWidth: 185, cursor: "default", ...rowHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}
                    >
                      <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                        <Box aria-hidden="true" sx={{ width: 25, height: 25, flexShrink: 0, borderRadius: "50%", display: "grid", placeItems: "center", bgcolor: isCaregiverHovered ? "#dfe3e8" : "#edf0f2", color: "#425b82", fontSize: 10, fontWeight: 750 }}>{caregiverIndex + 1}</Box>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" fontWeight={650} noWrap>{caregiverRow.caregiver?.name || caregiverRow.employee?.name || (caregiverRow.caregiver || caregiverRow.employee ? "Caregiver" : "No caregiver assigned")}</Typography>
                          {(caregiverRow.caregiver?.id || caregiverRow.employee?.id) && <Typography variant="caption" color="text.secondary" display="block" noWrap>Staff ID · {caregiverRow.caregiver?.id || caregiverRow.employee?.id}</Typography>}
                        </Box>
                      </Stack>
                    </TableCell>
                    {caregiverIndex === 0 && <TableCell
                      rowSpan={caregiverRows.length}
                      tabIndex={0}
                      onMouseEnter={enterScheduleGroup}
                      onMouseLeave={leaveScheduleGroup}
                      onFocus={enterScheduleGroup}
                      onBlur={leaveScheduleGroup}
                      sx={{ verticalAlign: "middle", ...cellHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}
                    ><Typography variant="body2">{schedule.service || "—"}</Typography>{schedule.carePlan && schedule.carePlan !== schedule.service && <Typography variant="caption" color="text.secondary" display="block">{schedule.carePlan}</Typography>}{group.duties.length > 1 && <DirectoryNameLink name={"Schedule " + (schedule.athulyaScheduleId || schedule.athulyaSchedulePk || "details")} onOpen={() => openDetails(schedule)} />}</TableCell>}
                  <TableCell tabIndex={0} onMouseEnter={enterCaregiverRow} onMouseLeave={leaveCaregiverRow} onFocus={enterCaregiverRow} onBlur={leaveCaregiverRow} sx={{ minWidth: 165, ...rowHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}>
                    <AttendanceStage records={caregiverRow.records} caregivers={caregiverRow.caregiver ? [caregiverRow.caregiver] : []} compact externalStatus={schedule.status} stage="checkIn" scheduleDate={schedule.date} referenceDate={selectedDate} scheduledTime={caregiverDutyTiming(schedule,caregiverRow.caregiver).scheduledStartAt} timingUnavailable={Boolean(caregiverRow.caregiver && !caregiverDutyTiming(schedule,caregiverRow.caregiver).scheduledStartAt)} retryLimit={callingSettings.data?.retry.maxConsecutiveNoAnswer} canAssessCall={attendance.isSuccess} now={clockNow} emptyLabel={emptyLabel} onReviewClick={(sessionId, stage) => openReview(schedule, sessionId, stage)} />
                  </TableCell>
                  <TableCell tabIndex={0} onMouseEnter={enterCaregiverRow} onMouseLeave={leaveCaregiverRow} onFocus={enterCaregiverRow} onBlur={leaveCaregiverRow} sx={{ minWidth: 165, ...rowHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}>
                    <AttendanceStage records={caregiverRow.records} caregivers={caregiverRow.caregiver ? [caregiverRow.caregiver] : []} compact externalStatus={schedule.status} stage="checkOut" scheduleDate={schedule.date} referenceDate={selectedDate} scheduledTime={caregiverDutyTiming(schedule,caregiverRow.caregiver).scheduledEndAt} timingUnavailable={Boolean(caregiverRow.caregiver && !caregiverDutyTiming(schedule,caregiverRow.caregiver).scheduledEndAt)} retryLimit={callingSettings.data?.retry.maxConsecutiveNoAnswer} canAssessCall={attendance.isSuccess} now={clockNow} emptyLabel={emptyLabel} onReviewClick={(sessionId, stage) => openReview(schedule, sessionId, stage)} />
                  </TableCell>
                  {caregiverIndex === 0 && <TableCell rowSpan={caregiverRows.length} tabIndex={0} onMouseEnter={enterScheduleGroup} onMouseLeave={leaveScheduleGroup} onFocus={enterScheduleGroup} onBlur={leaveScheduleGroup} sx={{ verticalAlign: "middle", ...cellHighlightSx, "&:focus-visible": { outline: "2px solid #6c757d", outlineOffset: -2 } }}><Stack spacing={0.5} alignItems="flex-start"><StatusChip compact status={status} />{schedule.caregivers.some(c => caregiverDutyTiming(schedule,c).source === "unassigned") && <Typography variant="caption" color="warning.dark">Time not assigned · {schedule.caregivers.filter(c => caregiverDutyTiming(schedule,c).source === "unassigned").length} caregiver(s)</Typography>}{schedule.caregivers.some(c=>isPartial(schedule,c)) && <Typography variant="caption" color="warning.dark">Partially assigned · {schedule.caregivers.filter(c=>isPartial(schedule,c)).length} caregiver(s)</Typography>}{dutySpanLabel(schedule) && <Typography variant="caption" color="text.secondary">{dutySpanLabel(schedule)}</Typography>}</Stack></TableCell>}
                </TableRow>;})}
              </Fragment>;
            })}</Fragment>;})}
            {schedules.isSuccess && sortedSchedules.length === 0 && <TableRow><TableCell colSpan={6} align="center" sx={{ py: 5 }}>{schedulesData.length ? "No duties match the selected filters." : "No schedules found for " + dateLabel + "."}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </OperationsTable>
      </>}
      <TablePagination component="div" count={visibleGroups.length} page={safePage} onPageChange={(_, nextPage) => { setPage(nextPage); scrollAfterMobilePagination(isMobile); }} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); scrollAfterMobilePagination(isMobile); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Patient groups per page"} sx={operationsListPaginationSx} />
    </Card>

    <ResizableDetailsDialog open={Boolean(selectedSchedule)} onClose={closeDetails} mobileBottomSheet={Boolean(reviewFocus)} aria-labelledby="attendance-details-title">
      {selectedSchedule && <>
        <DialogTitle sx={{ px: { xs: 1.5, sm: 2 }, pt: 1.5, pb: 1 }}>
          <Stack direction={{ xs: "column", sm: "row" }} spacing={{xs:1,sm:1.5}} alignItems={{ sm: "center" }} justifyContent="space-between">
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="caption" color="text.secondary" display="block">Attendance details</Typography>
              <Typography id="attendance-details-title" variant="h6" fontWeight={750} sx={{overflowWrap:"anywhere"}}>{selectedSchedule.patient.name || "Patient schedule"}</Typography>
              <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" sx={{ mt: 0.5 }}>
                <Typography variant="body2" color="text.secondary">{selectedSchedule.service || "Care service"}</Typography>
                <Typography variant="caption" color="text.secondary">· {selectedSchedule.athulyaScheduleId || selectedSchedule.athulyaSchedulePk || selectedSchedule.id}</Typography>
              </Stack>
            </Box>
            <Stack direction="row" alignItems="center" spacing={1}><StatusChip status={unifiedAttendanceStatus(selectedSchedule, scheduleSessions, clockNow)} /><IconButton aria-label="Close attendance details" onClick={closeDetails} disabled={reviewDecision.isPending} sx={{ display: { xs: "none", md: "inline-flex" } }}><CloseRoundedIcon /></IconButton></Stack>
          </Stack>
        </DialogTitle>
        <Tabs value={detailsTab} onChange={(_, value: "overview" | "check_in" | "check_out" | "calls" | "sync") => { if (reviewDecision.isPending) return; setDetailsTab(value); setTechnicalOpen(false); if (value === "check_in" || value === "check_out") { setStageCaregiverKey(""); setCallStage(value); resetCallSelection(); } }} variant="scrollable" scrollButtons="auto" aria-label="Attendance details sections" sx={{ px: { xs: 1, sm: 3 }, flexShrink: 0, borderTop: "1px solid", borderColor: "divider" }}><Tab value="overview" label="Overview" /><Tab value="check_in" label="Check-in" /><Tab value="check_out" label="Check-out" /><Tab value="calls" label="Call History" /><Tab value="sync" label="Athulya Sync" /></Tabs>
        <DialogContent dividers sx={{ px: { xs: 1, sm: 2 }, py: 1.5, bgcolor: "background.paper", flex: 1, minHeight: 0, overflowY: "auto" }}>
          <Stack spacing={1.5}>
            {detailDuties.length > 1 && <TextField select fullWidth size="small" label="Patient duty / schedule" value={selectedSchedule.id} disabled={reviewDecision.isPending} onChange={event => {
              const duty = detailDuties.find(item => item.id === event.target.value);
              if (duty) { setSelectedSchedule(duty); resetDetails(); setReviewFocus(null); }
            }}>{detailDuties.map(duty => <MenuItem key={duty.id} value={duty.id}>{duty.athulyaScheduleId || duty.athulyaSchedulePk || duty.id} · {dateTimeLabel(dutyBounds(duty).start?.toISOString())}</MenuItem>)}</TextField>}
            {scheduleAttendance.isLoading && <LinearProgress />}
            {scheduleAttendance.isError && <Alert severity="error">Attendance details could not be refreshed. Previously loaded records may be incomplete.</Alert>}
            {(detailsTab === "check_in" || detailsTab === "check_out") && detailRows.length > 1 && <TextField select fullWidth size="small" label="Caregiver" value={visibleStageRows.length === detailRows.length ? "" : visibleStageRows[0]?.key || ""} disabled={reviewDecision.isPending} onChange={event => setStageCaregiverKey(event.target.value)}>
              <MenuItem value="">All caregivers</MenuItem>
              {detailRows.map(row => <MenuItem key={row.key} value={row.key}>{detailRowName(row)}{row.caregiver?.id ? " · " + row.caregiver.id : ""}{row.historical ? " · Historical" : ""}</MenuItem>)}
            </TextField>}
            {detailsTab === "calls" && detailRows.length > 0 && <Stack spacing={1}>
              <TextField select fullWidth size="small" label="Caregiver" value={detailRow?.key || ""} disabled={reviewDecision.isPending} onChange={event => selectDetailRow(event.target.value)}>
                {detailRows.map(row => <MenuItem key={row.key} value={row.key}>{detailRowName(row)}{row.caregiver?.id ? " · " + row.caregiver.id : ""}{row.historical ? " · Historical" : ""}</MenuItem>)}
              </TextField>
              {detailRow && detailRow.allRecords.length > 1 && <TextField select fullWidth size="small" label="Recorded duty session" value={detailRecord?.sessionId || ""} disabled={reviewDecision.isPending} onChange={event => { setDetailSessionId(event.target.value); setReviewFocus(null); resetCallSelection(); }}>
                {detailRow.allRecords.map(record => <MenuItem key={record.sessionId} value={record.sessionId}>{dateTimeLabel(record.scheduledStartAt)} – {dateTimeLabel(record.scheduledEndAt)} · {record.sessionStatus} · {record.sessionId.slice(0,8)}</MenuItem>)}
              </TextField>}
            </Stack>}
            {detailsTab === "overview" && reviewFocus && scheduleSessions.filter((record) => record.sessionId === reviewFocus.sessionId).map((record) => {
              const queryIndex = scheduleSessions.findIndex((item) => item.sessionId === record.sessionId);
              const artifacts = conversationQueries[queryIndex]?.data;
              const attempts = (artifacts?.callAttempts || []).filter((attempt) => attempt.stage === reviewFocus.stage && attempt.callTargetRole === "employee").sort((a, b) => a.attemptNumber - b.attemptNumber);
              const attempt = attempts.at(-1);
              const transcript = attempt ? artifacts?.transcripts.find((item) => item.callAttemptId === attempt.id) : undefined;
              const summary = typeof attempt?.outcome?.transcript_summary === "string" ? attempt.outcome.transcript_summary : typeof attempt?.outcome?.summary === "string" ? attempt.outcome.summary : "";
              return <Card key={record.sessionId} variant="outlined" sx={{ p: 2, borderColor: "warning.main", boxShadow: "none" }}>
                <Typography variant="subtitle1" fontWeight={800}>Mark as Completed · {reviewFocus.stage === "check_in" ? "Check-in" : "Check-out"}</Typography>
                <Stack spacing={1} sx={{ mt: 1, mb: 1.5, p: 1.5, bgcolor: "action.hover", borderRadius: 1.5 }}><Typography variant="body2" fontWeight={750}>{record.employee.name || "Caregiver"}</Typography><CaregiverContact phone={caregiverPhoneForRecord(selectedSchedule, record)} masked={record.employee.phoneMasked} /><Detail label="Scheduled attendance" value={reviewScheduledAt ? dateTimeLabel(reviewScheduledAt) : "Unavailable"} /></Stack>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>Review the call recording and transcript, then confirm the actual attendance time or cancel the duty.</Typography>
                {record.stageReasons[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"] && <Alert severity="warning" sx={{mb:1}}>{compactAttendanceReviewReason(record.stageReasons[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"] || "",reviewFocus.stage === "check_in" ? "checkIn" : "checkOut")}</Alert>}
                {record.stageReasons[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"] === "future_reported_time" && <Alert severity="warning" sx={{ mb: 1 }}>Future time reported{record.stageReportedFutureTimes?.[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"] && <>: {dateTimeLabel(record.stageReportedFutureTimes[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"])}</>}. Verify the call evidence before updating attendance.</Alert>}
                {conversationQueries[queryIndex]?.isLoading && <LinearProgress sx={{ mb: 1 }} />}
                {conversationQueries[queryIndex]?.isError && <Alert severity="error" sx={{ mb: 1 }}>Call evidence could not be loaded.</Alert>}
                {!attempt && <Alert severity="warning" sx={{ mb: 1 }}>No caregiver call attempt is available for this stage.</Alert>}
                {attempt && <Stack spacing={{xs:1,sm:1.25}} sx={{ mb: 1.5 }}>
                  {attempt.recordingAvailable ? <CallRecording sessionId={record.sessionId} attemptId={attempt.id} /> : <Alert severity="info">Call recording is not available for this attempt.</Alert>}
                  {summary && <Typography variant="body2"><strong>Call summary:</strong> {summary}</Typography>}
                  {transcript?.text && <Box sx={{ p: 1.25, bgcolor: "action.hover", borderRadius: 1.5 }}><Typography variant="caption" fontWeight={750}>TRANSCRIPT</Typography><Typography variant="body2" sx={{ whiteSpace: "pre-wrap", mt: 0.5 }}>{transcript.text}</Typography></Box>}
                </Stack>}
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ mb: 1.25 }}>
                  <TextField size="small" type="date" label="Attendance date" value={reviewDate?.slice(0, 10) || ""} disabled InputLabelProps={{ shrink: true }} sx={{ width: { xs: "100%", sm: 190 } }} />
                  <TextField size="small" type="time" label="Actual attendance time" value={reviewActualTime} onChange={(event) => setReviewActualAt(event.target.value)} inputProps={{ step: 60 }} InputLabelProps={{ shrink: true }} helperText="Date follows the scheduled stage (IST). Enter the confirmed time." sx={{ width: { xs: "100%", sm: 230 } }} />
                </Stack>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
                  <Button variant="contained" color="success" disabled={!attempt || reviewDecision.isPending || !attendanceTimeOnScheduleDate(reviewDate, reviewActualTime)} onClick={() => reviewDecision.mutate("approve")}>{record[reviewFocus.stage === "check_in" ? "checkIn" : "checkOut"].status === "escalated" ? "Mark Escalation Done" : "Mark as Completed"}</Button>
                  <Button variant="outlined" color="error" disabled={reviewDecision.isPending} onClick={() => reviewDecision.mutate("cancel")}>Cancel duty</Button>
                </Stack>
              </Card>;
            })}
            {detailsTab === "overview" && <>
              <Typography variant="subtitle2" component="h3" fontWeight={750}>Attendance summary</Typography>
              <Box role="group" aria-label="Attendance summary" sx={detailMetricsGridSx}>
                <DetailMetric bordered label="Assigned caregivers" value={String(selectedSchedule.caregivers.length)} />
                <DetailMetric bordered tone="success" label="Confirmed check-in" value={scheduleAttendance.isSuccess ? String(currentDetailRows.filter(row => row.caregiver && row.records.some(r => r.checkIn.status === "confirmed" && caregiverDutyTiming(selectedSchedule,row.caregiver).scheduledStartAt && Date.parse(r.scheduledStartAt || "") === Date.parse(caregiverDutyTiming(selectedSchedule,row.caregiver).scheduledStartAt || ""))).length) : "—"} />
                <DetailMetric bordered tone="success" label="Confirmed check-out" value={scheduleAttendance.isSuccess ? String(currentDetailRows.filter(row => row.caregiver && row.records.some(r => r.checkOut.status === "confirmed" && caregiverDutyTiming(selectedSchedule,row.caregiver).scheduledEndAt && Date.parse(r.scheduledEndAt || "") === Date.parse(caregiverDutyTiming(selectedSchedule,row.caregiver).scheduledEndAt || ""))).length) : "—"} />
              </Box>
              <Card variant="outlined" sx={detailRecordCardSx}>
                <Stack spacing={1.25}>
                  <Box><Typography variant="subtitle2" component="h3" fontWeight={750}>Duty information</Typography><Typography variant="caption" color="text.secondary">{scheduleDateLabel(selectedSchedule.date, selectedDate)}</Typography></Box>
                  <Divider/>
                <Grid container spacing={1.5}>
                  <Grid size={6}><Detail label="Branch" value={selectedSchedule.branch} /></Grid>
                  <Grid size={6}><Detail label="Care Manager" value={selectedSchedule.careManager.name} /></Grid>
                  <Grid size={6}><Detail label="Patient scheduled start (IST)" value={dateTimeLabel(dutyBounds(selectedSchedule).start?.toISOString())} /></Grid>
                  <Grid size={6}><Detail label="Patient scheduled end (IST)" value={dateTimeLabel(dutyBounds(selectedSchedule).end?.toISOString()) + (selectedSchedule.scheduleEndDateInferred ? " (end inferred)" : "")} /></Grid>
                </Grid>
                </Stack>
              </Card>

              <Typography variant="subtitle2" component="h3" fontWeight={750}>Assigned caregivers & attendance</Typography>
              {!selectedSchedule.caregivers.length && <Alert severity="info">No caregiver assigned. Any Care Manager escalation is shown separately.</Alert>}
              {detailRows.map(row => {
                const record = row.records[0];
                const timing = row.caregiver ? caregiverDutyTiming(selectedSchedule,row.caregiver) : null;
                return <Card component="section" key={row.key} variant="outlined" sx={detailRecordCardSx}>
                  <Stack spacing={1.25}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      {row.caregiver && <Box sx={{ width:34,height:34,display:"grid",placeItems:"center",borderRadius:"50%",bgcolor:"action.selected",fontWeight:750,flexShrink:0 }}>{caregiverInitials(row.caregiver)}</Box>}
                      <Box sx={{ flex:1,minWidth:0 }}><Typography fontWeight={700}>{detailRowName(row)}</Typography><Typography variant="caption" color="text.secondary">{row.caregiver?.id || row.employee?.id || "ID unavailable"}{row.historical ? " · Historical session" : ""}</Typography></Box>
                      {record && <StatusChip compact status={attendanceClosureLabel(record,selectedSchedule.status) || record.sessionStatus}/>}
                    </Stack>

                    {record?.sessionStatus === "cancelled" && <Alert severity="info">{attendanceClosureReason(record,selectedSchedule.status)}{record.closure?.closedAt ? " · " + dateTimeLabel(record.closure.closedAt) : ""}</Alert>}
                    <Divider/>
                    <Box sx={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",minWidth:0}}>
                      {(["check_in","check_out"] as const).map(stage => {
                        const isIn=stage==="check_in", key=isIn?"checkIn":"checkOut";
                        const due=isIn?timing?.scheduledStartAt:timing?.scheduledEndAt;
                        const previous=isIn?record?.scheduledStartAt:record?.scheduledEndAt;
                        const changed=Boolean(row.caregiver && record && (!due || !previous || Date.parse(due)!==Date.parse(previous)));
                        const state=record?.[key];
                        const count=record?(isIn?record.checkInAttemptCount:record.checkOutAttemptCount):0;
                        const status=state ? changed||row.historical?"needs review":record?.sessionStatus==="cancelled"?closedAttendanceStageStatus(state.status,count,record.stageReasons[key]):isAttendanceUnreachable(state.status,record?.stageReasons[key])?"unreachable":state.status : due?"not verified":"time not assigned";
                        return <Box key={stage} sx={{minWidth:0,px:isIn?0:1.25,pr:isIn?1.25:0,borderLeft:isIn?"none":"1px solid",borderColor:"divider"}}>
                          <Stack spacing={0.5} alignItems="flex-start">
                            <Button size="small" sx={{ p:0,justifyContent:"flex-start" }} onClick={()=>viewStage(row.key,stage)}>{isIn?"Check-in":"Check-out"} ›</Button>
                            <StatusChip compact status={status}/>
                            <Detail label={changed||row.historical?"Historical actual":state?.status==="confirmed"?"Actual":"Reported (unverified)"} value={dateTimeLabel(state?.reportedAt)}/>
                            <Detail label="Scheduled" value={dateTimeLabel(due || (row.historical?previous:null))}/>
                            {!changed && !row.historical && state?.status === "confirmed" && due && attendanceTimeDifference(new Date(due),state.reportedAt,key) && <Typography variant="caption" color={attendanceTimeDifference(new Date(due),state.reportedAt,key)?.color}>{attendanceTimeDifference(new Date(due),state.reportedAt,key)?.label}</Typography>}
                            {record?.sessionStatus!=="cancelled" && state?.nextCallAt && <Detail label={nextCallLabel(record?.stageReasons[key])} value={dateTimeLabel(state.nextCallAt)}/>}
                            {changed && <Typography variant="caption" color="warning.main">Current timing differs from recorded duty.</Typography>}
                          </Stack>
                        </Box>;
                      })}
                    </Box>
                    <Divider/>
                    <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap><Button size="small" sx={{px:0}} onClick={()=>viewStage(row.key,"check_in",true)}>View call history ›</Button></Stack>
                    <DetailsAdditional title="Caregiver contact"><CaregiverContact phone={row.caregiver?.phone || (record ? caregiverPhoneForRecord(selectedSchedule,record) : "")} masked={record?.employee.phoneMasked}/></DetailsAdditional>
                  </Stack>
                </Card>;
              })}
            </>}
            {(detailsTab === "check_in" || detailsTab === "check_out") && <>
              {visibleStageRows.length === 0 && scheduleAttendance.isSuccess && <Alert severity="info">No caregiver or attendance session is linked to this duty.</Alert>}
              {visibleStageRows.map(row => {
                const detailRow = row;
                const detailRecord = row.allRecords.find(record => record.sessionId === stageSessionIds[row.key]) || row.records[0] || null;
                const detailStageKey = detailsTab === "check_out" ? "checkOut" : "checkIn";
                const detailStage = detailRecord?.[detailStageKey];
                const detailReason = detailRecord?.stageReasons[detailStageKey];
                const detailCompletionClosure = detailRecord?.closure?.eventType === "attendance.athulya_schedule_completed" ||
    (["completed","complete"].includes(String(selectedSchedule?.status || "").trim().toLowerCase()) &&
      detailRecord?.closure?.eventType === "attendance.athulya_schedule_cancelled" && !detailRecord?.closure?.sourceStatus);
  const detailClosed = detailRecord?.sessionStatus === "cancelled" && !detailCompletionClosure;
                const detailTiming = row.caregiver ? caregiverDutyTiming(selectedSchedule, row.caregiver) : null;
                const effectiveTime = detailStageKey === "checkIn" ? detailTiming?.scheduledStartAt : detailTiming?.scheduledEndAt;
                const recordedTime = detailStageKey === "checkIn" ? detailRecord?.scheduledStartAt : detailRecord?.scheduledEndAt;
                const timingChanged = Boolean(row.caregiver && detailRecord && (!effectiveTime || !recordedTime || Date.parse(effectiveTime) !== Date.parse(recordedTime)));
                const stageAttemptCount = detailRecord ? (detailStageKey === "checkIn" ? detailRecord.checkInAttemptCount + detailRecord.checkInCareManagerAttemptCount : detailRecord.checkOutAttemptCount + detailRecord.checkOutCareManagerAttemptCount) : 0;
                const displayStage = detailStage ? timingChanged || row.historical ? "needs review" : detailClosed ? closedAttendanceStageStatus(detailStage.status, stageAttemptCount, detailReason) : isAttendanceUnreachable(detailStage.status, detailReason) ? "unreachable" : detailStage.status : effectiveTime ? "not verified" : "time not assigned";
                return <DetailsSection key={row.key} title={detailRowName(row)} subtitle={[row.caregiver?.id || row.employee?.id, row.historical ? "Historical session" : null].filter(Boolean).join(" · ") || undefined}>
                {row.allRecords.length > 1 && <TextField select fullWidth size="small" label="Recorded duty session" value={detailRecord?.sessionId || ""} disabled={reviewDecision.isPending} onChange={event => setStageSessionIds(previous => ({...previous,[row.key]:event.target.value}))}>
                  {row.allRecords.map(record => <MenuItem key={record.sessionId} value={record.sessionId}>{dateTimeLabel(record.scheduledStartAt)} – {dateTimeLabel(record.scheduledEndAt)} · {record.sessionStatus} · {record.sessionId.slice(0,8)}</MenuItem>)}
                </TextField>}
                <Stack direction="row" alignItems="center" justifyContent="space-between"><Typography variant="body2" color="text.secondary">Attendance result</Typography><StatusChip status={displayStage}/></Stack>
                <Divider/>
                <Grid container spacing={1.5}>
                  <Grid size={6}><Detail label="Effective scheduled time" value={effectiveTime ? dateTimeLabel(effectiveTime) : "Not assigned"}/></Grid>
                  <Grid size={6}><Detail label={timingChanged || detailRow?.historical ? "Historical actual" : "Actual attendance"} value={dateTimeLabel(detailStage?.reportedAt)}/></Grid>
                  <Grid size={6}><Detail label="Timing source" value={detailTiming ? caregiverStageSourceLabel(detailTiming,detailsTab) : "Unavailable"}/></Grid>
                </Grid>
                {timingChanged && <Alert severity="warning">Historical attendance only. Current source timing differs from the recorded session. Requires review.</Alert>}
                {!effectiveTime && detailRow?.caregiver && <Alert severity="info">No automatic call for this stage — time not assigned.{(detailStageKey==="checkIn"?detailRow.caregiver.timing?.startReason:detailRow.caregiver.timing?.endReason) ? " " + chiefVoiceDisplayText((detailStageKey==="checkIn"?detailRow.caregiver.timing?.startReason:detailRow.caregiver.timing?.endReason) || "") : ""}</Alert>}
                {detailRecord && detailClosed && <Alert severity="info">{attendanceClosureReason(detailRecord,selectedSchedule.status)}</Alert>}
                {detailReason && <Detail label="Attendance reason" value={chiefVoiceDisplayText(detailReason)}/>}
                {!detailClosed && detailStage?.nextCallAt && <Detail label={nextCallLabel(detailReason)} value={dateTimeLabel(detailStage.nextCallAt)}/>}
                {detailRecord && <Grid container spacing={1}>
                  <Grid size={6}><Detail label="Caregiver attempts" value={String(detailStageKey==="checkIn"?detailRecord.checkInAttemptCount:detailRecord.checkOutAttemptCount)}/></Grid>
                  <Grid size={6}><Detail label="Manager attempts" value={String(detailStageKey==="checkIn"?detailRecord.checkInCareManagerAttemptCount:detailRecord.checkOutCareManagerAttemptCount)}/></Grid>
                </Grid>}
                <DetailsAdditional title="Original & recorded timing"><Grid container spacing={1.5}>
                  <Grid size={6}><Detail label="Recorded session time" value={dateTimeLabel(recordedTime)}/></Grid>
                  <Grid size={6}><Detail label="Caregiver schedule ID" value={row.caregiver?.caregiverScheduleId}/></Grid>
                  <Grid size={6}><Detail label="Attendance session" value={detailRecord?.sessionId}/></Grid>
                  <Grid size={6}><Detail label="Original caregiver time" value={scheduleClock(detailStageKey==="checkIn"?detailTiming?.rawStartTime:detailTiming?.rawEndTime)}/></Grid>
                  <Grid size={6}><Detail label="Patient schedule time" value={dateTimeLabel((detailStageKey==="checkIn"?dutyBounds(selectedSchedule).start:dutyBounds(selectedSchedule).end)?.toISOString())}/></Grid>
                </Grid></DetailsAdditional>
                {!detailRecord && scheduleAttendance.isSuccess && <Typography variant="body2" color="text.secondary">No attendance session is linked to this duty.</Typography>}
                {detailRecord && <Button variant="outlined" disabled={reviewDecision.isPending} onClick={()=>{selectDetailRow(row.key);setDetailSessionId(detailRecord.sessionId);setCallStage(detailsTab);setDetailsTab("calls");}}>View call history</Button>}
                {detailRecord && !detailRow?.historical && !timingChanged && !["completed","cancelled"].includes(detailRecord.sessionStatus) && ["review","unresolved","not_answered","missed","escalated"].includes(detailStage?.status || "") && <Button variant="contained" disabled={reviewDecision.isPending} onClick={()=>openReview(selectedSchedule,detailRecord.sessionId,detailsTab)}>{detailStage?.status==="escalated"?"Review escalation":"Mark as Completed"}</Button>}
              </DetailsSection>;
              })}
            </>}
            {detailsTab === "calls" && <>
              <Tabs value={callStage} onChange={(_,value:"check_in"|"check_out")=>{setCallStage(value);resetCallSelection();}} variant="fullWidth" aria-label="Call stage"><Tab value="check_in" label="Check-in"/><Tab value="check_out" label="Check-out"/></Tabs>
              <DetailsSection title="Attendance outcome" subtitle={detailRow ? detailRowName(detailRow) : "No caregiver selected"}>
                <Stack direction="row" alignItems="center" justifyContent="space-between"><StatusChip status={displayStage}/><Detail label={timingChanged?"Historical reported time":"Reported time"} value={dateTimeLabel(detailStage?.reportedAt)}/></Stack>
                {timingChanged && <Alert severity="warning">This session belongs to a previous timing, not the revised duty.</Alert>}
                {detailRecord && detailClosed && <Typography variant="body2" color="text.secondary">{attendanceClosureReason(detailRecord,selectedSchedule.status)}</Typography>}
                {!detailClosed && detailStage?.nextCallAt && <Detail label={nextCallLabel(detailReason)} value={dateTimeLabel(detailStage.nextCallAt)}/>}
                {detailReason && <Detail label="Attendance reason" value={chiefVoiceDisplayText(detailReason)}/>}
              </DetailsSection>
              {detailQuery?.isLoading && <LinearProgress/>}
              {detailQuery?.isError && <Alert severity="error">Could not load call evidence for this session.</Alert>}
              {!detailRecord && scheduleAttendance.isSuccess && <Alert severity="info">No call session is linked to this duty yet.</Alert>}
              {detailArtifacts && <>
                <Stack direction="row" spacing={1}>
                  {(["all","employee","care_manager"] as const).map(role=><DetailMetric key={role} label={role==="all"?"All attempts":role==="employee"?"Caregiver":"Manager"} value={String(buildCallTimeline(detailArtifacts.callAttempts,callStage,role).length)}/>)}
                </Stack>
                <ResponsiveCallHistory
                  key={JSON.stringify([detailRecord?.sessionId,callStage,recipientFilter])}
                  timeline={timeline}
                  selectedId={selectedCall?.attempt.id}
                  onSelect={id=>{setSelectedCallId(id);setTranscriptOpen(false);}}
                  filterControl={<TextField select size="small" fullWidth label="Call recipient" value={recipientFilter} onChange={event=>{setRecipientFilter(event.target.value as CallRecipientFilter);setSelectedCallId("");setTranscriptOpen(false);}}>
                  <MenuItem value="all">All recipients</MenuItem><MenuItem value="employee">Caregiver</MenuItem><MenuItem value="care_manager">Care Manager</MenuItem>
                </TextField>}
                  evidence={selectedCall && detailRecord ? <CallEvidence key={selectedCall.attempt.id} attempt={selectedCall.attempt} sessionId={detailRecord.sessionId} transcript={detailArtifacts.transcripts.find(t=>t.callAttemptId===selectedCall.attempt.id)} transcriptOpen={transcriptOpen} onToggleTranscript={()=>setTranscriptOpen(value=>!value)}/> : null}
                />
              </>}
            </>}
            {detailsTab === "sync" && <>
              <Typography variant="subtitle2" component="h3" fontWeight={750}>Athulya attendance submissions</Typography>
              {!isAdmin ? <Alert severity="info">Detailed submission history is available to administrators. Your caregiver attendance records are available in Overview.</Alert> : <>
                {submissionQuery.isLoading && <LinearProgress/>}
                {submissionQuery.isError && <Alert severity="error">Could not load submission history.</Alert>}
                <Typography variant="caption" color="text.secondary">Schedule-wide submissions in the selected date window. Attendance confirmation and delivery are separate.</Typography>
                <Box role="group" aria-label="Submission summary" sx={detailMetricsGridSx}>
                  <DetailMetric bordered tone="success" label="Synced" value={submissionQuery.isSuccess?String(selectedScheduleEvents.filter(e=>e.status==="synced").length):"—"}/>
                  <DetailMetric bordered tone="error" label="Failed" value={submissionQuery.isSuccess?String(selectedScheduleEvents.filter(e=>e.status==="failed").length):"—"}/>
                  <DetailMetric bordered tone="warning" label="Pending / other" value={submissionQuery.isSuccess?String(selectedScheduleEvents.filter(e=>!["synced","failed"].includes(e.status)).length):"—"}/>
                </Box>
                <Divider/>
                <Typography variant="subtitle2" component="h3" fontWeight={750}>Submission history</Typography>
                <TextField select fullWidth size="small" label="Submission status" value={syncFilter} onChange={event=>setSyncFilter(event.target.value)}>
                  {["all","synced","failed","pending","processing","retry_scheduled","awaiting_api_specification"].map(status=><MenuItem key={status} value={status}>{status==="all"?"All statuses":chiefVoiceDisplayText(status)}</MenuItem>)}
                </TextField>
                {submissionQuery.isSuccess && !filteredSubmissions.length && <Alert severity="info">No matching submission records in the selected date window.</Alert>}
                {filteredSubmissions.map(event=><Card component="section" key={event.id} variant="outlined" sx={detailRecordCardSx}>
                  <Stack spacing={1.25}>
                    <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1}>
                      <Box sx={{minWidth:0}}><Typography variant="subtitle2" component="h4" fontWeight={750}>{(event.eventType==="check_in"?"Check-in":"Check-out")+" submission"}</Typography><Typography variant="body2" color="text.secondary" sx={{overflowWrap:"anywhere"}}>{event.caregiverName || "Caregiver unavailable"}</Typography></Box>
                      <StatusChip compact status={event.status}/>
                    </Stack>
                    <Typography variant="caption" color="text.secondary">Created · {dateTimeLabel(event.createdAt)}</Typography>
                    <Divider/>
                    <Grid container spacing={1.5}>
                    <Grid size={6}><Detail label="Attendance time" value={dateTimeLabel(event.eventAt)}/></Grid>
                    <Grid size={6}><Detail label="API response" value={event.responseCode==null?null:"HTTP "+event.responseCode}/></Grid>
                    <Grid size={6}><Detail label="Retry count" value={String(event.retryCount)}/></Grid>
                    <Grid size={6}><Detail label="External reference" value={event.externalReference}/></Grid>
                  </Grid>
                  {event.errorMessage && <Alert severity="warning">{event.errorMessage}</Alert>}
                  </Stack>
                </Card>)}
              </>}
            </>}
            <Button size="small" color="inherit" endIcon={<ExpandMoreRoundedIcon sx={{ transform:technicalOpen?"rotate(180deg)":"none" }}/>} onClick={()=>setTechnicalOpen(value=>!value)} aria-expanded={technicalOpen}>Additional information</Button>
            {technicalOpen && <DetailsSection title="Source information">
              <Grid container spacing={1.5}>
                <Grid size={6}><Detail label="Patient ID" value={selectedSchedule.patient.id}/></Grid>
                <Grid size={6}><Detail label="UHID" value={selectedSchedule.patient.uhid}/></Grid>
                <Grid size={6}><Detail label="Service" value={selectedSchedule.service}/></Grid>
                <Grid size={6}><Detail label="Care plan" value={selectedSchedule.carePlan}/></Grid>
                <Grid size={6}><Detail label="Schedule ID" value={selectedSchedule.athulyaScheduleId || selectedSchedule.athulyaSchedulePk || selectedSchedule.id}/></Grid>
                <Grid size={6}><Detail label="Athulya schedule status" value={selectedSchedule.status}/></Grid>
                <Grid size={6}><Detail label="Schedule imported" value={dateTimeLabel(selectedSchedule.lastSyncedAt)}/></Grid>
                <Grid size={6}><Detail label="Vendor" value={selectedSchedule.vendorCompany}/></Grid>
                {detailsTab !== "check_in" && detailsTab !== "check_out" && <><Grid size={6}><Detail label="Caregiver schedule ID" value={detailRow?.caregiver?.caregiverScheduleId}/></Grid>
                <Grid size={6}><Detail label="Attendance session" value={detailRecord?.sessionId}/></Grid></>}
                <Grid size={6}><Detail label="Time zone" value="Asia/Kolkata"/></Grid>
              </Grid>
            </DetailsSection>}
          </Stack>
        </DialogContent>
        <DetailsFooter mobileOnly onClose={closeDetails} disabled={reviewDecision.isPending} />
      </>}
    </ResizableDetailsDialog>
  </Stack>;
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  return <Stack spacing={0.35} sx={{ minWidth: 0 }}><Typography variant="caption" color="text.secondary" fontWeight={600}>{label}</Typography><Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>{value || "—"}</Typography></Stack>;
}

const detailMetricsGridSx = { display:"grid", gridTemplateColumns:"repeat(3,minmax(0,1fr))", gap:{xs:0.75,sm:1.25}, alignItems:"stretch", minWidth:0 } as const;
const detailRecordCardSx = { minWidth:0,p:{xs:1.25,sm:1.5},borderRadius:1,boxShadow:"none",borderColor:"divider",bgcolor:"background.paper" } as const;
function DetailMetric({label,value,bordered=false,tone}:{label:string;value:string;bordered?:boolean;tone?:"success"|"error"|"warning"}) {
  return <Box sx={{flex:1,minWidth:0,py:0.75,...(bordered?{border:"1px solid",borderColor:"divider",borderRadius:1,p:{xs:1,sm:1.5},bgcolor:"background.paper",display:"flex",flexDirection:"column",gap:0.5,justifyContent:"space-between"}:{})}}>
    <Typography variant="caption" color="text.secondary" display="block" sx={{lineHeight:1.35,overflowWrap:"anywhere"}}>{label}</Typography>
    <Typography variant={bordered?"h5":"subtitle1"} fontWeight={750} color={tone&&value!=="—"?tone+".main":"text.primary"} sx={{fontVariantNumeric:"tabular-nums",lineHeight:1.2}}>{value}</Typography>
  </Box>;
}
function CallEvidence({attempt,sessionId,transcript,transcriptOpen,onToggleTranscript}:{attempt:SessionCallAttempt;sessionId:string;transcript?:SessionTranscript;transcriptOpen:boolean;onToggleTranscript:()=>void}) {
  const summary = [attempt.outcome?.transcript_summary,attempt.outcome?.transcriptSummary,attempt.outcome?.summary].find((value):value is string=>typeof value==="string" && Boolean(value.trim()));
  return <Stack spacing={1.25}>
    <Stack direction="row" justifyContent="space-between" alignItems="center"><StatusChip status={attempt.status}/><Typography variant="caption">{attempt.durationSeconds==null?"Duration unavailable":attempt.durationSeconds+" seconds"}</Typography></Stack>
    <Grid container spacing={1.5}>
      <Grid size={6}><Detail label="Scheduled" value={dateTimeLabel(attempt.scheduledAt)}/></Grid>
      <Grid size={6}><Detail label="Answered" value={dateTimeLabel(attempt.answeredAt)}/></Grid>
      <Grid size={6}><Detail label="Ended" value={dateTimeLabel(attempt.endedAt)}/></Grid>
      <Grid size={6}><Detail label="Call outcome" value={callOutcomeLabel(attempt) || "Unavailable"}/></Grid>
    </Grid>
    {attempt.manualVerification && <Alert severity="info">Manual verification · {dateTimeLabel(attempt.manualVerification.scheduledAt)}. Result requires review; no automatic submission.</Alert>}
    {attempt.failure && <Alert severity={attempt.failure.retryable?"warning":"error"}>ChiefVoice {attempt.failure.stage==="post_call"?"post-call processing":"call"} failed: {chiefVoiceDisplayText(attempt.failure.code)}. {attempt.failure.retryable?"Retryable failure.":"Not retryable."}</Alert>}
    <Box sx={{p:1.25,bgcolor:"action.hover",borderRadius:1}}><Typography variant="subtitle2">Call summary</Typography><Typography variant="body2" sx={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{summary || "No call summary available."}</Typography></Box>
    <Typography variant="subtitle2">Call recording</Typography>
    {attempt.recordingAvailable?<CallRecording sessionId={sessionId} attemptId={attempt.id}/>:<Typography variant="body2" color="text.secondary">Recording not available.</Typography>}
    <Button color="inherit" variant="outlined" aria-expanded={transcriptOpen} onClick={onToggleTranscript} endIcon={<ExpandMoreRoundedIcon sx={{transform:transcriptOpen?"rotate(180deg)":"none"}}/>}>Transcript{transcript?.language?" · "+transcript.language.toUpperCase():""}</Button>
    {transcriptOpen && <Typography variant="body2" sx={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.65}}>{transcript?.text || "Transcript not available."}</Typography>}
  </Stack>;
}
