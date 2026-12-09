import { refresh, scheduleKey, artifactInterval } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter, DetailsSection, DetailsAdditional } from "../components/ResizableDetailsDialog";
import { useToast } from "../components/ToastProvider";
import { useEffect, useMemo, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { scrollAfterMobilePagination } from "../utils/mobileListPagination";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Box, Button, Card, DialogContent, FormControl, Grid, InputLabel, LinearProgress, MenuItem, Select, Stack, Tab, Tabs, TextField, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, Typography } from "@mui/material";
import { ResponsiveCallHistory } from "../components/ResponsiveCallHistory";
import { buildCallTimeline, callOutcomeLabel, type CallRecipientFilter } from "../utils/attendanceCallTimeline";
import { chiefVoiceDisplayText } from "../utils/attendanceStagePresentation";
import { fetchAthulyaSchedules, fetchScheduledAthulyaCalls, fetchSessionArtifacts, retryAttendanceTasksNow, retryClosedDutyVerification, retryUnqueuedAthulyaCall, type AthulyaSchedule, type ScheduledAthulyaCallItem, type SessionArtifacts } from "../api/client";
import { CallRecording } from "../components/CallRecording";
import { HeaderDateControls, PageHeader, StatusChip, attendanceClosureLabel, attendanceClosureReason, OperationsTable, SearchFilterBar, DirectoryNameLink, DirectoryMobileCard, DirectoryMobileHeader, DirectoryProfileTitle, DirectoryMobileField, operationsListCardSx, operationsListTableSx, operationsListMobileSx, operationsListPaginationSx } from "../components/OperationsUI";

import { appDateKey } from "../utils/dateTime";
import { shiftCallDate, stageFallsOnDate, withinClosedDutyRetryWindow, canOfferRecoveredCheckoutRetry } from "../utils/scheduledCallDates";
import { caregiverDutyTiming } from "../utils/attendanceDuty";
import { sortScheduledCalls, scheduledCallSortColumns, type ScheduledCallSortKey } from "../utils/scheduledCallSort";

const ZONE = "Asia/Kolkata";

function todayInIndia() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function formatCallTime(date: Date, includeDate = false) {
  return new Intl.DateTimeFormat("en-IN", {
    ...(includeDate ? { day: "numeric", month: "short" } : {}),
    hour: "numeric", minute: "2-digit", hour12: true, timeZone: ZONE,
  }).formatToParts(date).map(part => part.type === "dayPeriod" ? part.value.toUpperCase() : part.value).join("");
}

function timeLabel(value: string | null | undefined) {
  if (!value) return "—";
  if (/[T ]/.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return formatCallTime(date);
  }
  const match = value.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return value;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return value;
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

function fullDateTime(value: string | null | undefined) {
  if (!value) return "No queued run";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return formatCallTime(date, true);
}

function dateLabel(value: string) {
  const date = new Date(`${value}T12:00:00+05:30`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: ZONE }).format(date);
}

function dutyDateLabel(value: string) {
  const today = todayInIndia();
  if (value === today) return "Today";
  if (value === shiftCallDate(today, -1)) return "Yesterday";
  if (value === shiftCallDate(today, 1)) return "Tomorrow";
  const date = new Date(value + "T12:00:00+05:30");
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: ZONE }).format(date);
}

function queueStatus(item: ScheduledAthulyaCallItem | undefined, schedule: AthulyaSchedule) {
  const task = String(item?.taskStatus || "").toLowerCase().replaceAll(/[_-]/g, " ");
  if (["confirmed", "completed"].includes(task)) return "completed";
  if (item?.sessionStatus === "cancelled") {
    if (["review","failed","placement failed","not answered","no answer","missed","unresolved"].includes(task)) return "needs attention";
    return item.attemptCount > 0 ? "verification stopped" : "call skipped";
  }
  const external = String(schedule.status || "").trim().toLowerCase();
  if (["cancelled", "canceled"].includes(external)) return "cancelled in Athulya";
  if (!item && ["completed", "complete"].includes(external)) return "completed in Athulya";
  if (item?.activeCallStatus) return "calling";
  if (item?.queueJobStatus === "queued") return "queued";
  if (item?.queueJobStatus === "running") return "processing";
  if (["review", "failed", "placement failed", "not answered", "no answer", "missed", "unresolved"].includes(task)) return "needs attention";
  if (["cancelled", "canceled"].includes(task)) return "cancelled";
  const latest = String(item?.latestAttemptStatus || "").toLowerCase().replaceAll(/[_-]/g, " ");
  if (["no answer", "not answered", "failed", "placement failed", "missed"].includes(latest) && !item?.queueJobStatus) return "needs attention";
  return "not queued";
}

type Row = {
  key: string;
  schedule: AthulyaSchedule;
  caregiverName: string;
  caregiverId: string;
  dutyDate: string;
  stage: "Check-in" | "Check-out";
  stageKey: "check_in" | "check_out";
  dutyTime: string;
  scheduledAt: string;
  queueStatus: string;
  callTime: string;
  nextCallSortAt: string | null;
  attemptNumber: number | null;
  systemItem: ScheduledAthulyaCallItem | undefined;
  timingChanged: boolean;
};

function closedVerificationAvailable(row:Row) {
  const item=row.systemItem;
  const caregiver=row.schedule.caregivers.find(c=>c.id===row.caregiverId);
  const latest=String(item?.latestAttemptStatus||"").toLowerCase().replace(/[ _-]/g,"");
  return Boolean(item?.taskId && item.sessionStatus==="cancelled" && item.closure?.eventType==="attendance.athulya_schedule_completed"
    && ["completed","complete"].includes(String(row.schedule.status||"").trim().toLowerCase())
    && caregiver && !["cancelled","canceled"].includes(String(caregiver.status||"").trim().toLowerCase())
    && withinClosedDutyRetryWindow(caregiverDutyTiming(row.schedule,caregiver).scheduledEndAt)
    && Number.isFinite(Date.parse(row.scheduledAt)) && Date.parse(row.scheduledAt)<=Date.now()
    && (!["confirmed","completed"].includes(item.taskStatus)||row.timingChanged)
    && ["review","scheduled","unresolved","missed","not_answered","failed","confirmed","completed"].includes(item.taskStatus)
    && !item.queueJobStatus && !item.activeCallStatus && !["scheduled","placing","starting","calling","ringing","answered","inprogress","timeoutunknown"].includes(latest)
    && (latest !== "placementfailed" || item.latestAllowlistRejected === true));
}

function canRetryCall(row: Row) {
  const item = row.systemItem;
  if(closedVerificationAvailable(row)) return true;
  if(row.timingChanged) return false;
  if(!["not queued","needs attention"].includes(row.queueStatus)) return false;
  const sourceStatus=String(row.schedule.status||"").trim().toLowerCase().replace(/[\s-]+/g,"_");
  const caregiver=row.schedule.caregivers.find(c=>c.id===row.caregiverId);
  if (!caregiver || ["cancelled","canceled"].includes(String(caregiver.status||"").trim().toLowerCase())) return false;
  const recoveredRetry = canOfferRecoveredCheckoutRetry({
    item, stage: row.stageKey, sourceStatus, scheduledAt: row.scheduledAt, timingChanged: row.timingChanged,
  });
  if (!recoveredRetry && (!["pending","scheduled","active","confirmed","approved","assigned","in_progress"].includes(sourceStatus)
    || ["completed","complete"].includes(String(caregiver.status||"").trim().toLowerCase()))) return false;
  const scheduledAt = Date.parse(row.scheduledAt);
  if (!Number.isFinite(scheduledAt) || scheduledAt > Date.now()) return false;
  if(!item?.taskId) return row.queueStatus==="not queued" && row.dutyDate===todayInIndia() && Boolean(row.schedule.id && row.caregiverId);
  if(item.sessionStatus === "cancelled" || item.sessionStatus==="completed" || item.queueJobStatus || item.activeCallStatus) return false;
  if (item.nextCallAt && new Date(item.nextCallAt).getTime() > Date.now()) return false;
  const latest = String(item.latestAttemptStatus || "").toLowerCase().replaceAll(/[\s_-]/g, "");
  if (["scheduled", "placing", "starting", "calling", "ringing", "answered", "inprogress", "timeoutunknown"].includes(latest)) return false;
  const taskStatus = String(item.taskStatus || "").toLowerCase().replaceAll(/[_-]/g, " ");
  if (["confirmed", "completed", "cancelled", "canceled", "processing", "calling", "in progress", "not assigned"].includes(taskStatus)) return false;
  return true;
}

export function ScheduledCallsPage() {
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState(todayInIndia);
  const [statusFilter, setStatusFilter] = useState("all");
  const [stageFilter, setStageFilter] = useState("all");
  const [sortKey, setSortKey] = useState<ScheduledCallSortKey>("dutyTime");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const isMobile=useMediaQuery(theme=>theme.breakpoints.down("md"));
  useEffect(()=>{setRowsPerPage(isMobile?5:25);setPage(0);},[isMobile]);
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [detailsTab, setDetailsTab] = useState(0);
  const [search, setSearch] = useState("");
  const notify = useToast();
  const retryMutation = useMutation({
    mutationFn: (row: Row) => closedVerificationAvailable(row) && row.systemItem?.taskId
      ? retryClosedDutyVerification(row.systemItem.taskId,row.scheduledAt)
      : row.systemItem?.taskId
      ? retryAttendanceTasksNow([row.systemItem.taskId])
      : retryUnqueuedAthulyaCall({scheduleId:row.schedule.id,caregiverId:row.caregiverId,stage:row.stageKey,scheduledAt:row.scheduledAt}),
    onSuccess: async (result) => {
      notify({ severity: "success", text: `${result.enqueued.length} call${result.enqueued.length === 1 ? "" : "s"} queued to start as soon as a call slot is available.` });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin-scheduled-calls", "system-queue", selectedDate] }),
        queryClient.invalidateQueries({ queryKey: ["attendance"] }),
        queryClient.invalidateQueries({ queryKey: ["session-artifacts"] }),
      ]);
    },
    onError: async (error) => {
      notify({ severity: "error", text: error instanceof Error ? error.message : "Could not queue this call for retry." });
      await queryClient.invalidateQueries({queryKey:["admin-scheduled-calls"]});
    },
  });
  const schedulesQuery = useQuery({
    queryKey: scheduleKey(selectedDate),
    queryFn: () => fetchAthulyaSchedules({ fromDate: selectedDate, toDate: selectedDate, limit: 5000 }),
    staleTime: refresh.schedules,
    refetchInterval: selectedDate === todayInIndia() ? refresh.schedules : false,
  });
  const systemCallsQuery = useQuery({
    queryKey: ["admin-scheduled-calls", "system-queue", selectedDate],
    queryFn: () => fetchScheduledAthulyaCalls(selectedDate),
    refetchInterval: selectedDate === todayInIndia() ? refresh.liveCalls : false,
  });

  const schedules = schedulesQuery.data || [];
  const systemCalls = systemCallsQuery.data?.items || [];
  const rows = useMemo<Row[]>(() => {
    const result: Row[] = [];
    const represented = new Set<string>();
    const identity = (assignmentId: string, pk: string, caregiverId: string, stage: string, date: string) =>
      JSON.stringify([assignmentId, pk || "", caregiverId, stage, date]);
    const addRow = (schedule: AthulyaSchedule, caregiverId: string, caregiverName: string, stageKey: Row["stageKey"], instant: Date, item?: ScheduledAthulyaCallItem) => {
      const dutyDate = appDateKey(instant);
      const key = identity(schedule.athulyaScheduleId, schedule.athulyaSchedulePk, caregiverId, stageKey, dutyDate);
      if (represented.has(key)) return;
      represented.add(key);
      const timingChanged=Boolean(item && Date.parse(item.scheduledAt)!==instant.getTime());
      const actualQueueStatus = item?.activeCallStatus ? "calling" : item?.queueJobStatus==="queued" ? "queued" : item?.queueJobStatus==="running" ? "processing"
        : timingChanged ? "needs attention" : !item && systemCallsQuery.isError ? "queue unavailable" : queueStatus(item, schedule);
      const noFurtherCalls = ["call skipped", "verification stopped", "completed in Athulya", "cancelled in Athulya", "cancelled"].includes(actualQueueStatus);
      const nextCallSortAt = noFurtherCalls || actualQueueStatus === "completed" || item?.activeCallStatus ? null : item?.queueRunAt || item?.nextCallAt || null;
      const callTime = noFurtherCalls
        ? "No further calls"
        : actualQueueStatus === "completed" ? "—"
        : item?.activeCallStatus ? "Call in progress"
        : item?.queueRunAt ? fullDateTime(item.queueRunAt)
        : item?.nextCallAt ? "Expected " + fullDateTime(item.nextCallAt) + " · no job queued"
        : "Not scheduled";
      const attemptNumber = item?.sessionStatus === "cancelled" ? item.latestAttemptNumber : item?.activeAttemptNumber || item?.queuedAttemptNumber || item?.latestAttemptNumber || null;
      result.push({ key, schedule, caregiverId, caregiverName, stage: stageKey === "check_in" ? "Check-in" : "Check-out", stageKey,
        dutyDate, dutyTime: timeLabel(instant.toISOString()), scheduledAt:instant.toISOString(), queueStatus: actualQueueStatus, callTime, nextCallSortAt, attemptNumber, systemItem: item, timingChanged });
    };
    for (const schedule of schedules) {
      for (const caregiver of schedule.caregivers) {
        const timing = caregiverDutyTiming(schedule,caregiver);
        for (const stageKey of ["check_in", "check_out"] as const) {
          const value=stageKey==="check_in"?timing.scheduledStartAt:timing.scheduledEndAt;
          if(!value) continue;
          const instant=new Date(value);
          if(!Number.isFinite(instant.getTime())) continue;
          const dutyDate = appDateKey(instant);
          const candidates=systemCalls.filter(call => call.assignmentId===schedule.athulyaScheduleId
            && call.schedulePk===(schedule.athulyaSchedulePk||"")
            && call.scheduleDate===String(schedule.date).slice(0,10)
            && call.caregiverId===caregiver.id && call.stage===stageKey);
          const exact=candidates.filter(call=>Date.parse(call.scheduledAt)===instant.getTime());
          const item=exact.length===1?exact[0]:exact.length>1?exact.find(call=>call.sessionStatus!=="cancelled"):candidates.length===1?candidates[0]:undefined;
          if (!stageFallsOnDate(instant, selectedDate) && (!item || Date.parse(item.scheduledAt)!==instant.getTime())) continue;
          addRow(schedule, caregiver.id, caregiver.name || caregiver.phone || "—", stageKey, instant, item);
          if (item) represented.add(identity(item.assignmentId, item.schedulePk, item.caregiverId, item.stage, dutyDate));
        }
      }
    }
    // A retry may belong to a duty outside the imported date window. Keep
    // the original task date and use the session's own patient/caregiver identity.
    for (const item of systemCalls) {
      const instant = new Date(item.scheduledAt);
      if (!Number.isFinite(instant.getTime())) continue;
      const key = identity(item.assignmentId, item.schedulePk, item.caregiverId, item.stage, appDateKey(instant));
      if (represented.has(key)) continue;
      const source = schedules.find(s => s.athulyaScheduleId === item.assignmentId && s.athulyaSchedulePk === item.schedulePk
        && (!item.scheduleDate || item.scheduleDate===String(s.date).slice(0,10))
        && s.caregivers.some(c => c.id===item.caregiverId && Date.parse((item.stage==="check_in"?caregiverDutyTiming(s,c).scheduledStartAt:caregiverDutyTiming(s,c).scheduledEndAt) || "") === instant.getTime()));
      // Never recreate a current duty from historical calls. Preserve the
      // no-caregiver escalation only for a currently returned empty roster.
      const managerEscalation = item.caregiverId==="__no_caregiver_assigned__"
        ? schedules.find(s=>s.athulyaScheduleId===item.assignmentId && s.athulyaSchedulePk===item.schedulePk
          && String(s.date).slice(0,10)===item.scheduleDate && s.caregivers.length===0)
        : undefined;
      const schedule = source || managerEscalation;
      if(!schedule) continue;
      addRow(schedule, item.caregiverId, item.caregiverName, item.stage, instant, item);
    }
    return result;
  }, [schedules, systemCalls, selectedDate, systemCallsQuery.isError]);
  const selectedRow = rows.find(row => row.key === selectedRowKey) || null;
  const selectedSessionId = selectedRow?.systemItem?.sessionId || "";
  const artifactsQuery = useQuery({
    queryKey: ["session-artifacts", selectedSessionId],
    queryFn: () => fetchSessionArtifacts(selectedSessionId),
    enabled: Boolean(selectedSessionId) && detailsTab === 1,
    retry: false,
    staleTime: query => artifactInterval(query.state.data?.session.sessionStatus, refresh.liveCalls) === false ? refresh.history : 0,
    refetchInterval: query => selectedRow && detailsTab === 1 ? artifactInterval(query.state.data?.session.sessionStatus, refresh.liveCalls) : false,
  });

  const filtered = rows.filter(row =>
    (stageFilter === "all" || row.stageKey === stageFilter)
    && (statusFilter === "all" || row.queueStatus === statusFilter)
    && [row.schedule.patient.name, row.schedule.patient.uhid, row.schedule.athulyaScheduleId, row.schedule.athulyaSchedulePk, row.caregiverName, row.caregiverId].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const safePage = Math.min(page, Math.max(0, Math.ceil(filtered.length / rowsPerPage) - 1));
  const sortedRows = sortScheduledCalls(filtered, sortKey, sortDirection);
  const pageRows = sortedRows.slice(safePage * rowsPerPage, (safePage + 1) * rowsPerPage);
  const changeSort = (key: ScheduledCallSortKey) => {
    setSortDirection(sortKey === key && sortDirection === "asc" ? "desc" : "asc");
    setSortKey(key);
    setPage(0);
  };
  const dateText = dateLabel(selectedDate);
  const selectDate = (value: string) => { setSelectedDate(value); setPage(0); setSelectedRowKey(null); };
  const retryAvailable=(row:Row)=>schedulesQuery.isSuccess && systemCallsQuery.isSuccess && !schedulesQuery.isFetching && !systemCallsQuery.isFetching && canRetryCall(row);
  const requestRetry=(row:Row)=>{
    if(retryMutation.isPending||!retryAvailable(row)) return;
    const warning=closedVerificationAvailable(row)
      ? "Athulya closed this duty. Verify only "+row.stage.toLowerCase()+" for "+row.caregiverName+" at "+fullDateTime(row.scheduledAt)+"? "+(row.timingChanged?"Previous attendance belongs to "+fullDateTime(row.systemItem?.scheduledAt)+". ":"")+"The result will be held for review; no attendance will be submitted automatically."
      : "Retry this "+row.stage.toLowerCase()+" call for "+row.caregiverName+" now?";
    if(window.confirm(warning)) retryMutation.mutate(row);
  };
  const openDetails = (row: Row) => { setSelectedRowKey(row.key); setDetailsTab(0); };
  const retryAction = (row: Row) => retryAvailable(row) ? <Button size="small" variant="outlined" disabled={retryMutation.isPending} onClick={() => requestRetry(row)}>Retry</Button> : null;
  const patientCell = (row: Row) => <><DirectoryNameLink name={row.schedule.patient.name || "Patient"} onOpen={() => openDetails(row)} /><Typography variant="caption" color="text.secondary" display="block">{row.schedule.athulyaScheduleId || row.schedule.athulyaSchedulePk || "—"}</Typography></>;
  const caregiverCell = (row: Row) => <><Typography variant="body2" fontWeight={650}>{row.caregiverName}</Typography><Typography variant="caption" color="text.secondary" display="block">{row.caregiverId ? "Staff ID · " + row.caregiverId : "—"}</Typography></>;
  const dutyCell = (row: Row) => <><Typography variant="body2" fontWeight={650}>{row.dutyTime}</Typography><Typography variant="caption" color="text.secondary" display="block">{dutyDateLabel(row.dutyDate)}</Typography></>;
  const statusCell = (row: Row, showChip = true) => <>{showChip && <StatusChip status={row.queueStatus} />}{row.timingChanged && <Typography variant="caption" color="warning.dark" display="block">Timing changed · history {fullDateTime(row.systemItem?.scheduledAt)}</Typography>}{row.systemItem?.sessionStatus === "cancelled" && row.queueStatus !== "completed" && <Typography variant="caption" color="text.secondary" display="block" sx={{ textTransform: "capitalize" }}>{attendanceClosureLabel(row.systemItem, row.schedule.status)}</Typography>}{row.attemptNumber ? <Typography variant="caption" color="text.secondary" display="block">Attempt {row.attemptNumber}{row.queueStatus === "needs attention" && row.systemItem?.latestAttemptStatus ? " · " + row.systemItem.latestAttemptStatus.replaceAll(/[_-]/g, " ") : ""}</Typography> : null}</>;
  const nextCell = (row: Row) => row.systemItem?.queueRunAt && row.queueStatus === "queued" ? <><Typography variant="body2" fontWeight={650}>{timeLabel(row.systemItem.queueRunAt)}</Typography><Typography variant="caption" color="text.secondary" display="block">{dateLabel(appDateKey(row.systemItem.queueRunAt))}</Typography></> : <Typography variant="body2">{row.callTime}</Typography>;
  const emptyMessage = rows.length ? "No call items match these filters." : "No calls are scheduled for " + dateText + ".";
  return <Stack spacing={{xs:1,md:1.75}} sx={{height:{xs:"auto",md:"calc(100dvh - 152px)"},minHeight:{xs:0,md:320},pb:0,minWidth:0}}>
    <PageHeader title="Scheduled Calls" inlineMobileActions actions={<HeaderDateControls label="Schedule date" value={selectedDate} today={todayInIndia()} onChange={selectDate}/>} />
    <Card sx={operationsListCardSx}>
      {(schedulesQuery.isLoading || systemCallsQuery.isFetching) && <LinearProgress sx={{ flexShrink: 0 }} />}
      {schedulesQuery.isError && <Alert severity="error" sx={{ m: 2, flexShrink: 0 }}>Could not load Athulya schedules. Check the Athulya sync status in Settings.</Alert>}
      {systemCallsQuery.isError && <Alert severity="error" sx={{ m: 2, flexShrink: 0 }}>Could not verify the system call queue. Queue status is not available.</Alert>}
      <SearchFilterBar stickyOnMobile search={search} onSearchChange={value => { setSearch(value); setPage(0); }} searchLabel="Search patient, caregiver, staff or schedule ID"
        activeFilters={Number(stageFilter !== "all") + Number(statusFilter !== "all")} onClearFilters={() => { setStageFilter("all"); setStatusFilter("all"); setPage(0); }} resultCount={filtered.length} resultLabel="calls" showDone
        filters={<>
          <FormControl size="small" fullWidth><InputLabel id="scheduled-stage-label">Call stage</InputLabel><Select labelId="scheduled-stage-label" value={stageFilter} label="Call stage" onChange={event => { setStageFilter(event.target.value); setPage(0); }}><MenuItem value="all">All stages</MenuItem><MenuItem value="check_in">Check-in</MenuItem><MenuItem value="check_out">Check-out</MenuItem></Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel id="scheduled-status-label">Call status</InputLabel><Select labelId="scheduled-status-label" value={statusFilter} label="Call status" onChange={event => { setStatusFilter(event.target.value); setPage(0); }}><MenuItem value="all">All statuses</MenuItem>{["queued", "processing", "calling", "completed", "not queued", "needs attention", "cancelled", "call skipped", "verification stopped", "completed in Athulya", "cancelled in Athulya", "queue unavailable"].map(status => <MenuItem key={status} value={status} sx={{ textTransform: "capitalize" }}>{status}</MenuItem>)}</Select></FormControl>
        </>} />
      {!isMobile&&<OperationsTable sx={operationsListTableSx}>
        <Table stickyHeader size="small" sx={{ minWidth: 900 }} aria-label="Scheduled calls">
          <TableHead><TableRow>{scheduledCallSortColumns.map(({ key, label }) => <TableCell key={key} sortDirection={sortKey === key ? sortDirection : false}>
            <TableSortLabel active={sortKey === key} direction={sortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
          </TableCell>)}<TableCell>Actions</TableCell></TableRow></TableHead>
          <TableBody>
            {pageRows.map(row => <TableRow key={row.key} hover>
              <TableCell>{patientCell(row)}</TableCell><TableCell>{caregiverCell(row)}</TableCell>
              <TableCell>{row.stage}</TableCell><TableCell>{dutyCell(row)}</TableCell><TableCell>{statusCell(row)}</TableCell>
              <TableCell>{nextCell(row)}</TableCell><TableCell>{retryAction(row)}</TableCell>
            </TableRow>)}
            {schedulesQuery.isSuccess && systemCallsQuery.isSuccess && !filtered.length && <TableRow><TableCell colSpan={7} align="center" sx={{ py: 5 }}>{emptyMessage}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </OperationsTable>}
      {isMobile&&<Stack spacing={1} sx={operationsListMobileSx}>
        {pageRows.map(row => <DirectoryMobileCard key={row.key}>
          <Stack spacing={0.75}>
            <DirectoryMobileHeader name={row.schedule.patient.name || "Patient"}
              subtitle={`Schedule ${row.schedule.athulyaScheduleId || row.schedule.athulyaSchedulePk || "—"}`}
              status={<StatusChip compact status={row.queueStatus} />} onOpen={() => openDetails(row)} actions={retryAction(row)} />
            <Box sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{caregiverCell(row)}</Box>
            <Grid container spacing={0.75} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 0.75 }}>
              <Grid size={6}><DirectoryMobileField label="Call stage">{row.stage}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Duty time">{dutyCell(row)}</DirectoryMobileField></Grid>
            </Grid>
            {((row.systemItem?.sessionStatus === "cancelled" && row.queueStatus !== "completed") || !!row.attemptNumber) && <Box sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{statusCell(row, false)}</Box>}
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, minWidth: 0, bgcolor: "background.default", px: 0.75, py: 0.5, borderRadius: 1 }}>
              <Typography variant="caption" color="text.secondary">Next call</Typography>
              <Box sx={{ textAlign: "right", minWidth: 0, overflowWrap: "anywhere" }}>{nextCell(row)}</Box>
            </Box>
          </Stack>
        </DirectoryMobileCard>)}
        {schedulesQuery.isSuccess && systemCallsQuery.isSuccess && !filtered.length && <Typography color="text.secondary" textAlign="center" sx={{ py: 4 }}>{emptyMessage}</Typography>}
      </Stack>}
      <TablePagination component="div" sx={operationsListPaginationSx} count={filtered.length} page={safePage} onPageChange={(_, next) => { setPage(next); scrollAfterMobilePagination(isMobile); }} rowsPerPage={rowsPerPage} onRowsPerPageChange={event => { setRowsPerPage(Number(event.target.value)); setPage(0); scrollAfterMobilePagination(isMobile); }} rowsPerPageOptions={isMobile?[5,10,25]:[10,25,50,100]} labelRowsPerPage={isMobile?"Rows":"Rows per page"} />
    </Card>

    <ResizableDetailsDialog open={Boolean(selectedRow)} onClose={() => setSelectedRowKey(null)}>
      {selectedRow && <>
        <DirectoryProfileTitle bottomClose onClose={() => setSelectedRowKey(null)}><Typography variant="caption" display="block" color="text.secondary">Scheduled call details</Typography><Typography variant="h6" fontWeight={750}>{selectedRow.schedule.patient.name || "Patient"}</Typography><Typography variant="body2" color="text.secondary">{selectedRow.schedule.athulyaScheduleId || selectedRow.schedule.athulyaSchedulePk} · {selectedRow.stage}</Typography></DirectoryProfileTitle>
        <Tabs value={detailsTab} onChange={(_, value) => setDetailsTab(value)} sx={{ px: 2 }}><Tab label="Overview" /><Tab label="Call History" /></Tabs>
        <DialogContent dividers>
          <Stack spacing={{xs:1,sm:2}}>
            {detailsTab === 0 && <>
            <DetailsSection title="Call status & next call">
              {selectedRow.systemItem?.sessionStatus === "cancelled" && <Alert severity="info" sx={{ mb: 1.5 }}>{attendanceClosureReason(selectedRow.systemItem, selectedRow.schedule.status)}{selectedRow.systemItem.closure?.closedAt ? ` Closed at ${fullDateTime(selectedRow.systemItem.closure.closedAt)} IST.` : ""}</Alert>}
              {selectedRow.timingChanged && <Alert severity="warning" sx={{mb:1.5}}>Previous task timing: {fullDateTime(selectedRow.systemItem?.scheduledAt)}. Current caregiver timing: {fullDateTime(selectedRow.scheduledAt)}. Historical confirmation does not verify the revised duty.</Alert>}
              <Grid container spacing={{xs:1,sm:1.5}}>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Call status</Typography><Box><StatusChip status={selectedRow.queueStatus} /></Box></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Next call</Typography><Typography>{selectedRow.callTime}</Typography></Grid>
              </Grid>
              <DetailsAdditional><Grid container spacing={{xs:1,sm:1.5}}>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Queue job ID</Typography><Typography sx={{ overflowWrap: "anywhere" }}>{selectedRow.systemItem?.queueJobId || "No active queue job"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Internal session ID</Typography><Typography sx={{ overflowWrap: "anywhere" }}>{selectedRow.systemItem?.sessionId || "No internal session found"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Task status</Typography><Typography>{selectedRow.systemItem?.sessionStatus === "cancelled" && !["confirmed", "completed"].includes(selectedRow.systemItem.taskStatus) ? selectedRow.queueStatus : selectedRow.systemItem?.taskStatus || "No task created"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Delivery status</Typography><Typography>{selectedRow.systemItem?.deliveryStatus || "—"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Call attempts</Typography><Typography>{selectedRow.systemItem?.attemptCount ?? 0}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Latest attempt</Typography><Typography>{selectedRow.systemItem?.latestAttemptNumber ? `#${selectedRow.systemItem.latestAttemptNumber} · ${selectedRow.systemItem.latestAttemptStatus || "status unavailable"}` : "No attempts yet"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Current call state</Typography><Typography>{selectedRow.systemItem?.activeCallStatus || "No active call"}</Typography></Grid>
              </Grid></DetailsAdditional>
            </DetailsSection>
            <DetailsSection title="Duty information">
              <Grid container spacing={{xs:1,sm:1.5}}>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Schedule ID</Typography><Typography>{selectedRow.schedule.athulyaScheduleId || selectedRow.schedule.athulyaSchedulePk}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Call stage</Typography><Typography>{selectedRow.stage}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Patient</Typography><Typography>{selectedRow.schedule.patient.name || "—"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Caregiver</Typography><Typography>{selectedRow.caregiverName}</Typography><Typography variant="caption" color="text.secondary">{selectedRow.caregiverId}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Service</Typography><Typography>{selectedRow.schedule.service || "—"}</Typography></Grid>
                <Grid size={{ xs: 12, sm: 6 }}><Typography variant="caption" color="text.secondary">Duty date and time</Typography><Typography>{dateLabel(selectedRow.dutyDate)} · {selectedRow.dutyTime} IST</Typography></Grid>
              </Grid>
            </DetailsSection>
            </>}
            {detailsTab === 1 && <Box>
              <Typography variant="subtitle2" fontWeight={750} sx={{ mb: 1 }}>Call recording and transcript · {selectedRow.stage}</Typography>
              {!selectedSessionId && <Alert severity="info">No system session exists for this caregiver and call stage yet.</Alert>}
              {selectedSessionId && artifactsQuery.isLoading && <LinearProgress />}
              {selectedSessionId && artifactsQuery.isError && <Alert severity="error">Could not load the call recording and transcript.</Alert>}
              {selectedSessionId && artifactsQuery.isSuccess && <ScheduledCallHistory key={selectedSessionId + ":" + selectedRow.stageKey} sessionId={selectedSessionId} artifacts={artifactsQuery.data} stage={selectedRow.stageKey}/>} 
            </Box>}

          </Stack>
        </DialogContent>
        <DetailsFooter onClose={() => setSelectedRowKey(null)} />
      </>}
    </ResizableDetailsDialog>
  </Stack>;
}

function ScheduledCallHistory({sessionId,artifacts,stage}:{sessionId:string;artifacts:SessionArtifacts;stage:"check_in"|"check_out"}) {
  const [filter,setFilter]=useState<CallRecipientFilter>("all");
  const [selectedId,setSelectedId]=useState("");
  const [transcriptOpen,setTranscriptOpen]=useState(false);
  const timeline=buildCallTimeline(artifacts.callAttempts,stage,filter);
  const attempt=(timeline.find(item=>item.attempt.id===selectedId)||timeline.at(-1))?.attempt;
  const transcript=artifacts.transcripts.find(item=>item.callAttemptId===attempt?.id);
  const summary=[attempt?.outcome?.transcript_summary,attempt?.outcome?.transcriptSummary,attempt?.outcome?.summary].find((value):value is string=>typeof value==="string"&&Boolean(value.trim()));
  return <ResponsiveCallHistory key={filter} timeline={timeline} selectedId={attempt?.id} onSelect={id=>{setSelectedId(id);setTranscriptOpen(false);}}
    filterControl={<TextField select size="small" fullWidth label="Call recipient" value={filter} onChange={event=>{setFilter(event.target.value as CallRecipientFilter);setSelectedId("");setTranscriptOpen(false);}}>
      <MenuItem value="all">All recipients</MenuItem><MenuItem value="employee">Caregiver</MenuItem><MenuItem value="care_manager">Care Manager</MenuItem>
    </TextField>}
    evidence={attempt?<Stack spacing={1.5} key={attempt.id}>
      <Stack direction="row" alignItems="center" justifyContent="space-between"><StatusChip status={attempt.status}/><Typography variant="caption">{attempt.durationSeconds==null?"Duration unavailable":attempt.durationSeconds+"s"}</Typography></Stack>
      <DetailsSection title="Call outcome">
        <Typography variant="body2">{callOutcomeLabel(attempt)||"Outcome unavailable"}</Typography>
        {attempt.answeredAt&&<Typography variant="caption">Answered {fullDateTime(attempt.answeredAt)}</Typography>}
        {attempt.manualVerification&&<Alert severity="info">Manual verification · {fullDateTime(attempt.manualVerification.scheduledAt)}. Result held for review; no automatic submission.{typeof attempt.outcome?.reviewReason==="string"?" "+chiefVoiceDisplayText(attempt.outcome.reviewReason):""}</Alert>}
        {attempt.failure&&<Alert severity={attempt.failure.retryable?"warning":"error"}>{chiefVoiceDisplayText(attempt.failure.code)} · {attempt.failure.retryable?"Retryable":"Not retryable"}</Alert>}
        <Typography variant="body2" sx={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{summary||"No call summary available."}</Typography>
      </DetailsSection>
      <DetailsSection title="Recording">{attempt.recordingAvailable?<CallRecording sessionId={sessionId} attemptId={attempt.id}/>:<Typography variant="body2" color="text.secondary">Recording is not available for this attempt yet.</Typography>}</DetailsSection>
      <Button variant="outlined" color="inherit" onClick={()=>setTranscriptOpen(value=>!value)} aria-expanded={transcriptOpen}>Transcript{transcript?.language?" · "+transcript.language.toUpperCase():""}</Button>
      {transcriptOpen&&<Typography variant="body2" sx={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{transcript?.text||"Transcript is not available yet."}</Typography>}
    </Stack>:null}
  />;
}
