import { useEffect, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, Grid, InputLabel, LinearProgress, MenuItem, Select, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography } from "@mui/material";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import EditRoundedIcon from "@mui/icons-material/EditRounded";
import { AxiosError } from "axios";
import { fetchAttendance, fetchStaff, updateStaff, type AttendanceRecord, type CreateStaffPayload, type StaffRecord } from "../api/client";
import { DirectoryMobileCard, DirectoryMobileField, DirectoryActions, DirectoryPhone, StatusChip, PageHeader, SearchFilterBar, OperationsTable } from "../components/OperationsUI";
import { INDIAN_MOBILE_ERROR, normalizeIndianMobile } from "../utils/phone";
import { AddressFields } from "../components/AddressFields";
import { APP_TIME_ZONE, formatAppDateTime } from "../utils/dateTime";

type StaffSortKey = "name" | "id" | "company" | "branch" | "phone" | "language" | "duty";
type StaffSort = `${StaffSortKey}_${"ascending" | "descending"}`;

function errorMessage(error: unknown) { return error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed"; }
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
  if (!start || !end) return "Schedule time unavailable";
  return `${formatDutyDateTime(start)} – ${formatDutyDateTime(end)}`;
}

export function StaffRecordsPage({ canEdit = true }: { canEdit?: boolean }) {
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("all");
  const [language, setLanguage] = useState("all");
  const [status, setStatus] = useState("all");
  const [sortBy, setSortBy] = useState<StaffSort>("name_ascending");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [selected, setSelected] = useState<StaffRecord | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [staffForm, setStaffForm] = useState<CreateStaffPayload>({ id: "", name: "", companyName: "ATHULYA", phoneNumber: "", address: "", language: "ta" });
  const [phoneError, setPhoneError] = useState("");
  const queryClient = useQueryClient();
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("sm"));
  useEffect(() => { setRowsPerPage(isMobile ? 5 : 25); setPage(0); }, [isMobile]);
  const query = useQuery({ queryKey: ["staff"], queryFn: () => fetchStaff({ limit: 500 }), refetchInterval: 30_000 });
  const upcomingTasks = useQuery({
    queryKey: ["staff-upcoming-tasks", selected?.id],
    queryFn: () => fetchAttendance({ limit: 500 }),
    enabled: Boolean(selected),
  });
  const updateMutation = useMutation({
    mutationFn: ({ payload, id }: { payload: CreateStaffPayload; id: string }) => updateStaff(id, payload),
    onSuccess: async () => {
      setEditOpen(false);
      setPhoneError("");
      await queryClient.invalidateQueries({ queryKey: ["staff"] });
    },
  });
  const records = query.data || [];
  const filtered = records.filter((row) => (!search || `${row.name} ${displayCompanyName(row.companyName)} ${row.id} ${row.phoneNumber || ""} ${row.patientName} ${row.address}`.toLowerCase().includes(search.toLowerCase()))
    && (branch === "all" || row.branch === branch)
    && (language === "all" || row.language.toLowerCase() === language)
    && (status === "all" || row.dutyStatus === status));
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
      language: row.language, duty: row.dutyStatus,
    })[activeSortKey] || "";
    const comparison = valueFor(a).localeCompare(valueFor(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? comparison : -comparison;
  });
  useEffect(() => setPage(0), [search, branch, language, status, sortBy]);
  const pageRows = sortedStaff.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  const languages = [...new Set(records.map((row) => row.language.toLowerCase()))];
  const branches = [...new Set(records.map((row) => row.branch).filter((value): value is string => Boolean(value)))].sort();
  const upcomingForSelected = (upcomingTasks.data || [])
    .filter((task: AttendanceRecord) => task.employee.id === selected?.id
      && new Date(task.scheduledEndAt).getTime() >= Date.now()
      && !["completed", "cancelled"].includes(task.sessionStatus.toLowerCase()))
    .sort((a, b) => new Date(a.scheduledStartAt).getTime() - new Date(b.scheduledStartAt).getTime());
  const saveStaff = () => {
    if (!canEdit) return;
    const phoneNumber = normalizeIndianMobile(staffForm.phoneNumber);
    if (!phoneNumber) { setPhoneError(INDIAN_MOBILE_ERROR); return; }
    setPhoneError("");
    const payload = { ...staffForm, id: staffForm.id.trim(), name: staffForm.name.trim(), companyName: displayCompanyName(staffForm.companyName), phoneNumber, address: staffForm.address.trim() };
    updateMutation.mutate({ payload, id: payload.id });
  };
  const activeFilters = Number(branch !== "all") + Number(language !== "all") + Number(status !== "all");
  const openEdit = (record: StaffRecord) => {
    if (!canEdit) return;
    setStaffForm({ id: record.id, name: record.name, companyName: displayCompanyName(record.companyName), phoneNumber: record.phoneNumber || "", address: record.address || "", language: record.language || "en" });
    setPhoneError("");
    setEditOpen(true);
  };
  const closeEditDialog = () => {
    if (updateMutation.isPending) return;
    setEditOpen(false);
  };

  return <Stack spacing={{ xs: 1.5, md: 1.75 }} sx={{ height: { xs: "calc(100dvh - 176px)", sm: "calc(100dvh - 152px)" }, minHeight: 440, minWidth: 0, overflow: "hidden" }}>
    <PageHeader eyebrow="WORKFORCE / ATTENDANCE ASSIGNMENTS" title="Care Givers" description="Manage care giver profiles and review their attendance assignments." actions={<Button variant="outlined" startIcon={<DownloadRoundedIcon />} disabled={!records.length}>Export</Button>} />
    {query.isError && <Alert severity="error">Could not load care giver records from the backend.</Alert>}
    <Card sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden", borderRadius: { xs: 1.25, sm: 1 } }}>
      <SearchFilterBar
        search={search}
        onSearchChange={(value) => { setSearch(value); setPage(0); }}
        searchLabel="Search caregiver name, ID, mobile or patient"
        activeFilters={activeFilters}
        resultCount={filtered.length}
        resultLabel="caregivers"
        onClearFilters={() => { setBranch("all"); setLanguage("all"); setStatus("all"); }}
        filters={<>
          <FormControl size="small" fullWidth><InputLabel>Branch</InputLabel><Select label="Branch" value={branch} onChange={(event) => setBranch(event.target.value)}><MenuItem value="all">All branches</MenuItem>{branches.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Language</InputLabel><Select label="Language" value={language} onChange={(event) => setLanguage(event.target.value)}><MenuItem value="all">All languages</MenuItem>{languages.map((value) => <MenuItem key={value} value={value}>{value.toUpperCase()}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Duty status</InputLabel><Select label="Duty status" value={status} onChange={(event) => setStatus(event.target.value)}><MenuItem value="all">All states</MenuItem>{["on duty", "unassigned", "exception", "completed", "cancelled"].map((value) => <MenuItem key={value} value={value} sx={{ textTransform: "capitalize" }}>{value}</MenuItem>)}</Select></FormControl>
        </>}
      />
      {query.isLoading && <LinearProgress />}
      {isMobile ? <Stack spacing={1} sx={{ p: 1.25, flex: "1 1 0", minHeight: 0, overflowY: "auto", "& > *": { flexShrink: 0 } }}>
        {pageRows.map((row) => <DirectoryMobileCard key={`${row.id}:${row.assignmentId}`}>
          <Stack spacing={1.5}>
            <Stack spacing={0.4}>
              <Typography variant="subtitle1" fontWeight={750} sx={{ lineHeight: 1.25, overflowWrap: "anywhere" }}>{row.name}</Typography>
              <Typography variant="caption" color="text.secondary">Care Giver ID · {row.id}</Typography>
            </Stack>
            <Grid container spacing={1}>
              <Grid size={{ xs: 6 }}><DirectoryMobileField label="Company">{displayCompanyName(row.companyName)}</DirectoryMobileField></Grid>
              <Grid size={{ xs: 6 }}><DirectoryMobileField label="Branch">{row.branch}</DirectoryMobileField></Grid>
              <Grid size={{ xs: 6 }}><DirectoryMobileField label="Mobile"><DirectoryPhone phone={row.phoneNumber} masked={row.phoneMasked} /></DirectoryMobileField></Grid>
              <Grid size={{ xs: 6 }}><DirectoryMobileField label="Language">{row.language.toUpperCase()}</DirectoryMobileField></Grid><Grid size={{ xs: 6 }}><DirectoryMobileField label="Duty status"><StatusChip compact status={row.dutyStatus} /></DirectoryMobileField></Grid>
              {row.patientName && <Grid size={12}><DirectoryMobileField label="Current patient">{row.patientName}</DirectoryMobileField></Grid>}
            </Grid>
            <Stack direction="row" spacing={1} sx={{ pt: 0.25 }}>
              <Button fullWidth variant="outlined" onClick={() => setSelected(row)} sx={{ minHeight: 42 }}>View profile</Button>
              {canEdit && <Button fullWidth variant="contained" startIcon={<EditRoundedIcon />} onClick={() => openEdit(row)} sx={{ minHeight: 42 }}>Edit</Button>}
            </Stack>
          </Stack>
        </DirectoryMobileCard>)}
        {query.isSuccess && filtered.length === 0 && <Typography color="text.secondary" align="center" sx={{ py: 5 }}>No care givers match these filters.</Typography>}
      </Stack> : <OperationsTable sx={{ flex: "1 1 0", minHeight: 0, overflow: "auto" }}><Table stickyHeader size="small" aria-label="Care giver directory" sx={{ minWidth: 800 }}>
        <TableHead><TableRow>{([{ key: "name", label: "Caregiver" }, { key: "phone", label: "Mobile number" }, { key: "company", label: "Company / vendor" }, { key: "branch", label: "Branch" }, { key: "language", label: "Language" }, { key: "duty", label: "Duty status" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? sortDirection : false}>
          <TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
        </TableCell>)}<TableCell>Actions</TableCell></TableRow></TableHead>
        <TableBody>{pageRows.map((row) => <TableRow key={`${row.id}:${row.assignmentId}`} hover>
          <TableCell><Typography variant="body2" fontWeight={700}>{row.name}</Typography><Typography variant="caption" color="text.secondary">{row.id}</Typography></TableCell>
          <TableCell><DirectoryPhone phone={row.phoneNumber} masked={row.phoneMasked} /></TableCell>
          <TableCell>{displayCompanyName(row.companyName)}</TableCell><TableCell>{row.branch || "—"}</TableCell>
          <TableCell>{row.language.toUpperCase()}</TableCell>
          <TableCell><StatusChip compact status={row.dutyStatus} /></TableCell><TableCell><DirectoryActions label={`Actions for ${row.name}`} actions={[{ label: "View profile", onClick: () => setSelected(row) }, ...(canEdit ? [{ label: "Edit", onClick: () => openEdit(row) }] : [])]} /></TableCell>
        </TableRow>)}</TableBody>
      </Table></OperationsTable>}
      <TablePagination component="div" count={filtered.length} page={page} onPageChange={(_, nextPage) => setPage(nextPage)} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Staff per page"} sx={{ flexShrink: 0, borderTop: "1px solid", borderColor: "divider", overflowX: "auto", ...(isMobile ? { "& .MuiTablePagination-toolbar": { px: 1, minHeight: 52 }, "& .MuiTablePagination-selectLabel, & .MuiTablePagination-displayedRows": { fontSize: 12 } } : {}) }} />
      {query.isSuccess && filtered.length === 0 && <Typography color="text.secondary" align="center" sx={{ py: 5 }}>No care givers match these filters.</Typography>}
    </Card>
    <Dialog open={canEdit && editOpen} onClose={closeEditDialog} fullWidth maxWidth="sm">
      <DialogTitle>Edit staff record</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {updateMutation.isError && <Alert severity="error">{errorMessage(updateMutation.error)}</Alert>}
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Staff ID" value={staffForm.id} InputProps={{ readOnly: true }} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Full name" value={staffForm.name} onChange={(event) => setStaffForm((current) => ({ ...current, name: event.target.value }))} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth label="Company / vendor name" value={staffForm.companyName || "ATHULYA"} onChange={(event) => setStaffForm((current) => ({ ...current, companyName: event.target.value }))} helperText="N/A is treated as ATHULYA." /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required type="tel" label="Indian mobile number" placeholder="9876543210 or +919876543210" error={Boolean(phoneError)} helperText={phoneError || "Enter 10 digits; 91 or +91 country code is optional."} value={staffForm.phoneNumber} onChange={(event) => { setPhoneError(""); setStaffForm((current) => ({ ...current, phoneNumber: event.target.value })); }} onBlur={() => { const normalized = normalizeIndianMobile(staffForm.phoneNumber); if (!staffForm.phoneNumber.trim()) return; if (!normalized) setPhoneError(INDIAN_MOBILE_ERROR); else { setPhoneError(""); setStaffForm((current) => ({ ...current, phoneNumber: normalized })); } }} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><FormControl fullWidth size="small"><InputLabel>Calling language</InputLabel><Select label="Calling language" value={staffForm.language} onChange={(event) => setStaffForm((current) => ({ ...current, language: event.target.value }))}><MenuItem value="ta">Tamil</MenuItem><MenuItem value="en">English</MenuItem><MenuItem value="ml">Malayalam</MenuItem><MenuItem value="te">Telugu</MenuItem></Select></FormControl></Grid>
            <Grid size={12}><AddressFields required value={staffForm.address} onChange={(address) => setStaffForm((current) => ({ ...current, address }))} /></Grid>
          </Grid>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}><Button onClick={closeEditDialog} disabled={updateMutation.isPending}>Cancel</Button><Button variant="contained" onClick={saveStaff} disabled={updateMutation.isPending || !staffForm.id.trim() || !staffForm.name.trim() || !staffForm.phoneNumber.trim() || !staffForm.address.trim()}>Update staff</Button></DialogActions>
    </Dialog>
    <Dialog open={Boolean(selected)} onClose={() => setSelected(null)} fullWidth maxWidth={false} scroll="paper" sx={{ "& .MuiDialog-container": { justifyContent: "flex-end", alignItems: "stretch" } }} PaperProps={{ sx: { m: 0, width: { xs: "100%", md: "76vw" }, maxWidth: 1200, height: "100dvh", maxHeight: "100dvh", borderRadius: 0 } }}>{selected && <><DialogTitle>Staff profile · {selected.name}</DialogTitle><DialogContent dividers><Stack spacing={2.5} sx={{ pt: 1 }}>
      <Grid container spacing={1.5}>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Staff ID</Typography><Typography>{selected.id}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Mobile number</Typography><DirectoryPhone phone={selected.phoneNumber} masked={selected.phoneMasked} /></Grid>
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
    </Stack></DialogContent><DialogActions><Button onClick={() => setSelected(null)}>Close profile</Button></DialogActions></>}</Dialog>
  </Stack>;
}
