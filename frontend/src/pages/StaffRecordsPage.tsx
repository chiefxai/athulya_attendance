import { ResizableDetailsDialog } from "../components/ResizableDetailsDialog";
import { useEffect, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { scrollAfterMobilePagination } from "../utils/mobileListPagination";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, DialogActions, DialogContent, FormControl, Grid, InputLabel, LinearProgress, MenuItem, Select, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, Typography } from "@mui/material";
import { fetchAttendance, fetchStaff, type AttendanceRecord, type StaffRecord } from "../api/client";
import { DirectoryMobileCard, DirectoryMobileHeader, DirectoryProfileTitle, DirectoryMobileField, DirectoryNameLink, DirectoryPhone, PageHeader, SearchFilterBar, OperationsTable, operationsListCardSx, operationsListTableSx, operationsListMobileSx, operationsListPaginationSx } from "../components/OperationsUI";
import { APP_TIME_ZONE, formatAppDateTime } from "../utils/dateTime";

type StaffSortKey = "name" | "id" | "company" | "branch" | "phone" | "language";
type StaffSort = `${StaffSortKey}_${"ascending" | "descending"}`;

function displayCompanyName(value?: string | null) {
  const name = value?.trim();
  return !name || /^n\/a$/i.test(name) ? "ATHULYA" : name;
}

function formatDutyDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatAppDateTime(date, {
    weekday: "short", year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short", timeZone: APP_TIME_ZONE,
  });
}

function formatDutyInterval(start: string | null, end: string | null) {
  return `${start ? formatDutyDateTime(start) : "Time not assigned"} – ${end ? formatDutyDateTime(end) : "Time not assigned"}`;
}

export function StaffRecordsPage(_props: { canEdit?: boolean } = {}) {
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("all");
  const [language, setLanguage] = useState("all");
  const [sortBy, setSortBy] = useState<StaffSort>("name_ascending");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [selected, setSelected] = useState<StaffRecord | null>(null);
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("md"));
  useEffect(() => { setRowsPerPage(isMobile ? 5 : 25); setPage(0); }, [isMobile]);
  const query = useQuery({ queryKey: ["staff"], queryFn: () => fetchStaff({ limit: 500 }), refetchInterval: 30_000 });
  const upcomingTasks = useQuery({
    queryKey: ["staff-upcoming-tasks", selected?.id],
    queryFn: () => fetchAttendance({ limit: 500 }),
    enabled: Boolean(selected),
  });
  const records = query.data || [];
  const filtered = records.filter((row) => (!search || `${row.name} ${displayCompanyName(row.companyName)} ${row.id} ${row.phoneNumber || ""} ${row.patientName} ${row.address}`.toLowerCase().includes(search.toLowerCase()))
    && (branch === "all" || row.branch === branch)
    && (language === "all" || row.language.toLowerCase() === language));
  const activeSortKey = sortBy.replace(/_(ascending|descending)$/, "") as StaffSortKey;
  const sortDirection = sortBy.endsWith("ascending") ? "asc" : "desc";
  const changeSort = (key: StaffSortKey) => setSortBy((current) => {
    const direction = current.startsWith(`${key}_`) && current.endsWith("ascending") ? "descending" : "ascending";
    return `${key}_${direction}` as StaffSort;
  });
  const sortedStaff = [...filtered].sort((a, b) => {
    const valueFor = (row: StaffRecord) => ({
      name: row.name, id: row.id, company: displayCompanyName(row.companyName),
      branch: row.branch, phone: row.phoneNumber || row.phoneMasked || "",
      language: row.language,
    })[activeSortKey] || "";
    const comparison = valueFor(a).localeCompare(valueFor(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? comparison : -comparison;
  });
  useEffect(() => setPage(0), [search, branch, language, sortBy, records.length]);
  const pageRows = sortedStaff.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  const branches = [...new Set(records.map((row) => row.branch || "").filter(Boolean))].sort();
  const languages = [...new Set(records.map((row) => row.language.toLowerCase()))];
  const upcomingForSelected = (upcomingTasks.data || [])
    .filter((task: AttendanceRecord) => task.employee.id === selected?.id
      && new Date(task.scheduledEndAt || task.scheduledStartAt || "").getTime() >= Date.now()
      && !["completed", "cancelled"].includes(task.sessionStatus.toLowerCase()))
    .sort((a, b) => new Date(a.scheduledStartAt || a.scheduledEndAt || "").getTime() - new Date(b.scheduledStartAt || b.scheduledEndAt || "").getTime());
  const activeFilters = Number(branch !== "all") + Number(language !== "all");
  return <Stack spacing={{xs:1,md:1.75}} sx={{ height:{xs:"auto",md:"calc(100dvh - 152px)"}, minHeight:{xs:0,md:320}, pb:0 }}>
    <PageHeader eyebrow="WORKFORCE / ATTENDANCE ASSIGNMENTS" title="Care Givers" description="Manage care giver profiles and review their attendance assignments." />
    {query.isError && <Alert severity="error">Could not load care giver records from the backend.</Alert>}
    <Card sx={operationsListCardSx}>
      <SearchFilterBar stickyOnMobile
        search={search}
        onSearchChange={(value) => { setSearch(value); setPage(0); }}
        searchLabel="Search caregiver name, staff ID or mobile"
        activeFilters={activeFilters}
        resultCount={filtered.length}
        resultLabel="caregivers"
        onClearFilters={() => { setBranch("all"); setLanguage("all"); }}
        filters={<>
          <FormControl size="small" fullWidth><InputLabel>Branch</InputLabel><Select label="Branch" value={branch} onChange={(event) => setBranch(event.target.value)}><MenuItem value="all">All branches</MenuItem>{branches.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Language</InputLabel><Select label="Language" value={language} onChange={(event) => setLanguage(event.target.value)}><MenuItem value="all">All languages</MenuItem>{languages.map((value) => <MenuItem key={value} value={value}>{value.toUpperCase()}</MenuItem>)}</Select></FormControl>
        </>}
      />
      {query.isLoading && <LinearProgress />}
      {isMobile ? <Stack spacing={1} sx={operationsListMobileSx}>
        {pageRows.map((row) => <DirectoryMobileCard key={`${row.id}:${row.assignmentId}`}>
          <Stack spacing={0.75}>
            <DirectoryMobileHeader name={row.name} subtitle={`Staff ID · ${row.id}`} avatar onOpen={() => setSelected(row)} />
            <Grid container spacing={0.75} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 0.75 }}>
              <Grid size={6}><DirectoryMobileField label="Company">{displayCompanyName(row.companyName)}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Branch">{row.branch}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Mobile"><DirectoryPhone phone={row.phoneNumber} masked={row.phoneMasked} /></DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Language">{row.language.toUpperCase()}</DirectoryMobileField></Grid>
            </Grid>
          </Stack>
        </DirectoryMobileCard>)}
        {query.isSuccess && filtered.length === 0 && <Typography color="text.secondary" align="center" sx={{ py: 5 }}>No care givers match these filters.</Typography>}
      </Stack> : <OperationsTable sx={operationsListTableSx}><Table size="small" stickyHeader aria-label="Care giver directory" sx={{ minWidth: 850 }}>
        <TableHead><TableRow>{([{ key: "name", label: "Caregiver" }, { key: "phone", label: "Mobile number" }, { key: "company", label: "Company / Vendor" }, { key: "branch", label: "Branch" }, { key: "language", label: "Language" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? sortDirection : false}>
          <TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
        </TableCell>)}</TableRow></TableHead>
        <TableBody>{pageRows.map((row) => <TableRow key={`${row.id}:${row.assignmentId}`} hover>
          <TableCell><DirectoryNameLink name={row.name} onOpen={() => setSelected(row)} /><Typography variant="caption" color="text.secondary" display="block">Staff ID · {row.id || "—"}</Typography></TableCell>
          <TableCell><DirectoryPhone phone={row.phoneNumber} masked={row.phoneMasked} /></TableCell>
          <TableCell>{displayCompanyName(row.companyName)}</TableCell><TableCell>{row.branch || "—"}</TableCell>
          <TableCell>{({ ta: "Tamil", en: "English", ml: "Malayalam", te: "Telugu" } as Record<string, string>)[row.language.toLowerCase()] || row.language.toUpperCase()}</TableCell>
        </TableRow>)}{query.isSuccess && filtered.length === 0 && <TableRow><TableCell colSpan={5} align="center" sx={{ py: 5 }}>No caregivers match these filters.</TableCell></TableRow>}</TableBody>
      </Table></OperationsTable>}
      <TablePagination component="div" count={filtered.length} page={page} onPageChange={(_, nextPage) => { setPage(nextPage); scrollAfterMobilePagination(isMobile); }} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); scrollAfterMobilePagination(isMobile); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Caregivers per page"} sx={operationsListPaginationSx} />
    </Card>
    <ResizableDetailsDialog open={Boolean(selected)} onClose={() => setSelected(null)}>{selected && <><DirectoryProfileTitle onClose={() => setSelected(null)}>Caregiver profile · {selected.name}</DirectoryProfileTitle><DialogContent dividers><Stack spacing={{xs:1,sm:2.5}} sx={{ pt: 1 }}>
      <Grid container spacing={{xs:1,sm:1.5}}>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Staff ID</Typography><Typography>{selected.id}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Mobile number</Typography><Typography><DirectoryPhone phone={selected.phoneNumber} masked={selected.phoneMasked} /></Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Company / vendor</Typography><Typography>{displayCompanyName(selected.companyName)}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Branch</Typography><Typography>{selected.branch || "Not provided"}</Typography></Grid>
        <Grid size={12}><Typography variant="overline" color="text.secondary">Address</Typography><Typography>{selected.address || "Not provided"}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Calling language</Typography><Typography>{selected.language.toUpperCase()}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Current duty status</Typography><Typography sx={{ textTransform: "capitalize" }}>{selected.dutyStatus}</Typography></Grid>
        <Grid size={12}><Typography variant="overline" color="text.secondary">Current/last assigned patient</Typography><Typography>{selected.patientName}{selected.patientId ? ` · ${selected.patientId}` : ""}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Current/last duty interval · local time</Typography><Typography>{formatDutyInterval(selected.scheduledStartAt, selected.scheduledEndAt)}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Assignment ID</Typography><Typography>{selected.assignmentId}</Typography></Grid>
      </Grid>
      <Stack spacing={1}>
        <Typography variant="h6" fontWeight={700}>Upcoming tasks</Typography>
        {upcomingTasks.isLoading && <LinearProgress />}
        {upcomingTasks.isError && <Alert severity="error">Could not load this staff member’s upcoming tasks.</Alert>}
        {upcomingTasks.isSuccess && upcomingForSelected.length === 0 && <Alert severity="info">No upcoming assigned tasks for this staff member.</Alert>}
        {upcomingForSelected.length > 0 && <Card variant="outlined"><OperationsTable><Table size="small" aria-label="Upcoming staff tasks"><TableHead><TableRow><TableCell>Patient</TableCell><TableCell>Duty interval · local time</TableCell><TableCell>Check in</TableCell><TableCell>Check out</TableCell><TableCell>Status</TableCell></TableRow></TableHead><TableBody>{upcomingForSelected.map((task) => <TableRow key={task.sessionId}>
          <TableCell><Typography variant="body2" fontWeight={650}>{task.patient.name || "Patient"}</Typography><Typography variant="caption" color="text.secondary">{task.assignmentId}</Typography></TableCell>
          <TableCell>{formatDutyInterval(task.scheduledStartAt, task.scheduledEndAt)}</TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.checkIn.status.replaceAll("_", " ")}</TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.checkOut.status.replaceAll("_", " ")}</TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.sessionStatus.replaceAll("_", " ")}</TableCell>
        </TableRow>)}</TableBody></Table></OperationsTable></Card>}
      </Stack>
      <Alert severity="info">Voice biometrics and carrier whitelist checks are not connected in this service.</Alert>
    </Stack></DialogContent><DialogActions><Button onClick={() => setSelected(null)}>Close profile</Button></DialogActions></>}</ResizableDetailsDialog>
  </Stack>;
}
