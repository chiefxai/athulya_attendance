import { useEffect, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Box, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, Grid, InputLabel, LinearProgress, MenuItem, Select, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography } from "@mui/material";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import ElderlyRoundedIcon from "@mui/icons-material/ElderlyRounded";
import MedicalServicesRoundedIcon from "@mui/icons-material/MedicalServicesRounded";
import ShareLocationRoundedIcon from "@mui/icons-material/ShareLocationRounded";
import EditRoundedIcon from "@mui/icons-material/EditRounded";
import { AxiosError } from "axios";
import { fetchAttendance, fetchPatients, updatePatient, type AttendanceRecord, type CreatePatientPayload, type PatientRecord } from "../api/client";
import { MetricCard, PageHeader, SearchFilterBar, OperationsTable } from "../components/OperationsUI";
import { AddressFields } from "../components/AddressFields";
import { APP_TIME_ZONE, formatAppDateTime } from "../utils/dateTime";

type PatientSortKey = "name" | "id" | "uhid" | "branch" | "address" | "language";
type PatientSort = `${PatientSortKey}_${"ascending" | "descending"}`;

function errorMessage(error: unknown) { return error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed"; }

export function PatientRecordsPage() {
  const [search, setSearch] = useState("");
  const [hub, setHub] = useState("all");
  const [category, setCategory] = useState("all");
  const [language, setLanguage] = useState("all");
  const [status, setStatus] = useState("all");
  const [sortBy, setSortBy] = useState<PatientSort>("name_ascending");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [editOpen, setEditOpen] = useState(false);
  const [viewPatient, setViewPatient] = useState<PatientRecord | null>(null);
  const [newPatient, setNewPatient] = useState<CreatePatientPayload>({ id: "", name: "", phoneNumber: "", address: "", language: "ta", careCategory: "", hub: "" });
  const queryClient = useQueryClient();
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("sm"));
  useEffect(() => { setRowsPerPage(isMobile ? 5 : 25); setPage(0); }, [isMobile]);
  const query = useQuery({ queryKey: ["patients"], queryFn: () => fetchPatients({ limit: 500 }), refetchInterval: 30_000 });
  const upcomingTasks = useQuery({
    queryKey: ["patient-upcoming-tasks", viewPatient?.id],
    queryFn: () => fetchAttendance({ limit: 500 }),
    enabled: Boolean(viewPatient),
  });
  const updateMutation = useMutation({
    mutationFn: ({ payload, id }: { payload: CreatePatientPayload; id: string }) => updatePatient(id, payload),
    onSuccess: async () => {
      setEditOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["patients"] });
    },
  });
  const records = query.data || [];
  const filtered = records.filter((row) => (!search || `${row.id} ${row.name} ${row.assignedStaff} ${row.address}`.toLowerCase().includes(search.toLowerCase()))
    && (hub === "all" || row.hub === hub) && (category === "all" || row.careCategory === category)
    && (language === "all" || row.language.toLowerCase().includes(language)) && (status === "all" || row.status === status));
  const activeSortKey = sortBy.replace(/_(ascending|descending)$/, "") as PatientSortKey;
  const sortDirection = sortBy.endsWith("ascending") ? "asc" : "desc";
  const changeSort = (key: PatientSortKey) => setSortBy((current) => {
    const direction = current.startsWith(`${key}_`) && current.endsWith("ascending") ? "descending" : "ascending";
    return `${key}_${direction}` as PatientSort;
  });
  const sortedRecords = [...filtered].sort((a, b) => {
    const valueFor = (row: PatientRecord) => ({
      name: row.name, id: row.id, uhid: row.patientUhid, branch: row.branch,
      address: row.address, language: row.language,
    })[activeSortKey] || "";
    const comparison = valueFor(a).localeCompare(valueFor(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? comparison : -comparison;
  });
  useEffect(() => setPage(0), [search, hub, category, language, status, sortBy]);
  const pageRows = sortedRecords.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  const active = records.filter((row) => row.status === "active").length;
  const upcomingForPatient = (upcomingTasks.data || [])
    .filter((task: AttendanceRecord) => task.patient.id === viewPatient?.id
      && new Date(task.scheduledEndAt).getTime() >= Date.now()
      && !["completed", "cancelled"].includes(task.sessionStatus.toLowerCase()))
    .sort((a, b) => new Date(a.scheduledStartAt).getTime() - new Date(b.scheduledStartAt).getTime());
  const savePatient = () => {
    const payload = { ...newPatient, id: newPatient.id.trim(), name: newPatient.name.trim(), phoneNumber: newPatient.phoneNumber || undefined, address: newPatient.address.trim(), careCategory: newPatient.careCategory?.trim(), hub: newPatient.hub?.trim() };
    updateMutation.mutate({ payload, id: payload.id });
  };
  const categories = [...new Set(records.map((row) => row.careCategory).filter((value) => value !== "Not specified"))];
  const hubs = [...new Set(records.map((row) => row.hub).filter((value) => value !== "Not specified"))];
  const activeFilters = Number(hub !== "all") + Number(category !== "all") + Number(language !== "all") + Number(status !== "all");
  const openEdit = (record: PatientRecord) => {
    setNewPatient({ id: record.id, name: record.name, phoneNumber: record.phoneNumber || "", address: record.address || "", language: record.language || "en", careCategory: record.careCategory === "Not specified" ? "" : record.careCategory, hub: record.hub === "Not specified" ? "" : record.hub });
    setPhoneError("");
    setEditOpen(true);
  };
  const closeEditDialog = () => {
    if (updateMutation.isPending) return;
    setEditOpen(false);
  };

  return <Stack spacing={{ xs: 1.5, md: 1.75 }} sx={{ height: { xs: "auto", md: "calc(100dvh - 152px)" }, minHeight: { xs: 0, md: 440 }, pb: { xs: 1, md: 0 } }}>
    <PageHeader eyebrow="HOME HEALTH / ASSIGNMENT DIRECTORY" title="Patient records" description="Manage saved patient profiles, addresses, and assignment details." actions={<Button variant="outlined" startIcon={<DownloadRoundedIcon />} disabled>Export</Button>} />
    {query.isError && <Alert severity="error">Could not load patient assignment records from the backend.</Alert>}
    <Grid container spacing={1.75}>
      <Grid size={{ xs: 6, md: 3 }}><MetricCard label="Patient records" value={query.isLoading ? "—" : String(records.length)} detail="Saved and assigned patients" icon={<ElderlyRoundedIcon />} compact /></Grid>
      <Grid size={{ xs: 6, md: 3 }}><MetricCard label="Active assignment" value={query.isLoading ? "—" : String(active)} detail="Sessions currently active" icon={<MedicalServicesRoundedIcon />} tint="#e5f5ee" accent="#178264" compact /></Grid>
      <Grid size={{ xs: 6, md: 3 }}><MetricCard label="Care categories" value={query.isLoading ? "—" : String(categories.length)} detail="Categories supplied in assignments" icon={<MedicalServicesRoundedIcon />} tint="#e9efff" accent="#1557c0" compact /></Grid>
      <Grid size={{ xs: 6, md: 3 }}><MetricCard label="GPS perimeter" value="Not connected" detail="Location verification is unavailable" icon={<ShareLocationRoundedIcon />} tint="#edf1f8" accent="#69778d" compact /></Grid>
    </Grid>
    <Card sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: { xs: 380, md: 0 }, overflow: "hidden" }}>
      <SearchFilterBar
        search={search}
        onSearchChange={(value) => { setSearch(value); setPage(0); }}
        searchLabel="Search patient, ID, or employee"
        activeFilters={activeFilters}
        resultCount={filtered.length}
        resultLabel="records"
        onClearFilters={() => { setHub("all"); setCategory("all"); setLanguage("all"); setStatus("all"); }}
        filters={<>
          <FormControl size="small" fullWidth><InputLabel>Hub</InputLabel><Select label="Hub" value={hub} onChange={(event) => setHub(event.target.value)}><MenuItem value="all">All hubs</MenuItem>{hubs.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Care category</InputLabel><Select label="Care category" value={category} onChange={(event) => setCategory(event.target.value)}><MenuItem value="all">All categories</MenuItem>{categories.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Language</InputLabel><Select label="Language" value={language} onChange={(event) => setLanguage(event.target.value)}><MenuItem value="all">All languages</MenuItem>{["ta", "en", "ml", "te"].map((value) => <MenuItem key={value} value={value}>{value.toUpperCase()}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Session state</InputLabel><Select label="Session state" value={status} onChange={(event) => setStatus(event.target.value)}><MenuItem value="all">All states</MenuItem>{["active", "unassigned", "completed", "exception", "cancelled"].map((value) => <MenuItem key={value} value={value} sx={{ textTransform: "capitalize" }}>{value}</MenuItem>)}</Select></FormControl>
        </>}
      />
      {query.isLoading && <LinearProgress />}
      {isMobile ? <Stack spacing={1} sx={{ p: 1.25, flex: 1, overflowY: "auto" }}>
        {pageRows.map((row) => <Card key={`${row.id}:${row.assignedStaff}`} variant="outlined" sx={{ borderColor: "#e3e9ef", borderRadius: 2.5 }}>
          <Stack spacing={1.25} sx={{ p: 1.5 }}>
            <Stack direction="row" spacing={1} alignItems="flex-start" justifyContent="space-between">
              <Box sx={{ minWidth: 0 }}><Typography variant="subtitle1" fontWeight={750} sx={{ overflowWrap: "anywhere" }}>{row.name}</Typography><Typography variant="caption" color="text.secondary">ID {row.id}</Typography></Box>
              <Stack direction="row" spacing={0.5}><Button size="small" onClick={() => setViewPatient(row)} sx={{ minHeight: 40 }}>View</Button><Button size="small" startIcon={<EditRoundedIcon />} onClick={() => openEdit(row)} sx={{ minHeight: 40 }}>Edit</Button></Stack>
            </Stack>
            <Grid container spacing={1}>
              <Grid size={{ xs: 6 }}><Typography variant="caption" color="text.secondary" display="block">UHID</Typography><Typography variant="body2" fontWeight={600}>{row.patientUhid || "—"}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant="caption" color="text.secondary" display="block">Branch</Typography><Typography variant="body2" fontWeight={600}>{row.branch || "—"}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant="caption" color="text.secondary" display="block">Language</Typography><Typography variant="body2" fontWeight={600}>{row.language.toUpperCase()}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant="caption" color="text.secondary" display="block">Care category</Typography><Typography variant="body2" fontWeight={600}>{row.careCategory || "—"}</Typography></Grid>
              <Grid size={12}><Typography variant="caption" color="text.secondary" display="block">Address</Typography><Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{row.address || "Not provided"}</Typography></Grid>
            </Grid>
          </Stack>
        </Card>)}
        {query.isSuccess && filtered.length === 0 && <Typography align="center" color="text.secondary" sx={{ py: 5 }}>No patient records match these filters.</Typography>}
      </Stack> : <OperationsTable sx={{ flex: 1, minHeight: 0, overflow: "auto" }}><Table size="small" aria-label="Patient records" sx={{ minWidth: 820 }}>
        <TableHead><TableRow>{([{ key: "name", label: "Patient name" }, { key: "id", label: "Patient ID" }, { key: "uhid", label: "UHID" }, { key: "branch", label: "Branch" }, { key: "address", label: "Address" }, { key: "language", label: "Language" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? sortDirection : false}>
          <TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
        </TableCell>)}<TableCell>Actions</TableCell></TableRow></TableHead>
        <TableBody>{pageRows.map((row) => <TableRow key={`${row.id}:${row.assignedStaff}`} hover>
          <TableCell><Typography variant="body2" fontWeight={700}>{row.name}</Typography></TableCell>
          <TableCell>{row.id}</TableCell><TableCell>{row.patientUhid || "—"}</TableCell><TableCell>{row.branch || "—"}</TableCell>
          <TableCell sx={{ minWidth: 240, maxWidth: 360, whiteSpace: "normal" }}>{row.address || "Not provided"}</TableCell>
          <TableCell>{row.language.toUpperCase()}</TableCell>
          <TableCell><Stack direction="row" spacing={.5}><Button size="small" onClick={() => setViewPatient(row)}>View</Button><Button size="small" startIcon={<EditRoundedIcon />} onClick={() => openEdit(row)}>Edit</Button></Stack></TableCell>
        </TableRow>)}</TableBody>
      </Table></OperationsTable>}
      <TablePagination component="div" count={filtered.length} page={page} onPageChange={(_, nextPage) => setPage(nextPage)} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Patients per page"} sx={isMobile ? { overflowX: "auto", "& .MuiTablePagination-toolbar": { px: 1, minHeight: 52 }, "& .MuiTablePagination-selectLabel, & .MuiTablePagination-displayedRows": { fontSize: 12 } } : undefined} />
      {query.isSuccess && filtered.length === 0 && <Typography align="center" color="text.secondary" sx={{ py: 5 }}>No patient records match these filters.</Typography>}
    </Card>
    <Dialog open={editOpen} onClose={closeEditDialog} fullWidth maxWidth="sm">
      <DialogTitle>Edit patient record</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {updateMutation.isError && <Alert severity="error">{errorMessage(updateMutation.error)}</Alert>}
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Patient ID" value={newPatient.id} InputProps={{ readOnly: true }} helperText="Generated automatically" /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth required label="Full name" value={newPatient.name} onChange={(event) => setNewPatient((current) => ({ ...current, name: event.target.value }))} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><FormControl fullWidth size="small"><InputLabel>Preferred language</InputLabel><Select label="Preferred language" value={newPatient.language} onChange={(event) => setNewPatient((current) => ({ ...current, language: event.target.value }))}><MenuItem value="ta">Tamil</MenuItem><MenuItem value="en">English</MenuItem><MenuItem value="ml">Malayalam</MenuItem><MenuItem value="te">Telugu</MenuItem></Select></FormControl></Grid>
            <Grid size={12}><AddressFields required value={newPatient.address} onChange={(address) => setNewPatient((current) => ({ ...current, address }))} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth label="Care category (optional)" value={newPatient.careCategory || ""} onChange={(event) => setNewPatient((current) => ({ ...current, careCategory: event.target.value }))} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth label="Hub (optional)" value={newPatient.hub || ""} onChange={(event) => setNewPatient((current) => ({ ...current, hub: event.target.value }))} /></Grid>
          </Grid>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}><Button onClick={closeEditDialog} disabled={updateMutation.isPending}>Cancel</Button><Button variant="contained" onClick={savePatient} disabled={updateMutation.isPending || !newPatient.id.trim() || !newPatient.name.trim() || !newPatient.address.trim()}>Update patient</Button></DialogActions>
    </Dialog>
    <Dialog open={Boolean(viewPatient)} onClose={() => setViewPatient(null)} fullWidth maxWidth="md" scroll="paper">{viewPatient && <><DialogTitle>Patient profile · {viewPatient.name}</DialogTitle><DialogContent dividers><Stack spacing={2.5} sx={{ pt: 1 }}>
      <Grid container spacing={1.5}>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Patient ID</Typography><Typography>{viewPatient.id}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Patient UHID</Typography><Typography>{viewPatient.patientUhid || "Not provided"}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Branch</Typography><Typography>{viewPatient.branch || "Not provided"}</Typography></Grid>
        <Grid size={12}><Typography variant="overline" color="text.secondary">Address</Typography><Typography>{viewPatient.address || "Not provided"}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Preferred language</Typography><Typography>{viewPatient.language.toUpperCase()}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Care category</Typography><Typography>{viewPatient.careCategory}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Hub</Typography><Typography>{viewPatient.hub}</Typography></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><Typography variant="overline" color="text.secondary">Current session status</Typography><Typography sx={{ textTransform: "capitalize" }}>{viewPatient.status}</Typography></Grid>
        <Grid size={12}><Typography variant="overline" color="text.secondary">Assigned staff</Typography><Typography>{viewPatient.assignedStaff}{viewPatient.employeeId ? ` · ${viewPatient.employeeId}` : ""}</Typography></Grid>
      </Grid>
      <Stack spacing={1}>
        <Typography variant="h6" fontWeight={700}>Upcoming tasks</Typography>
        {upcomingTasks.isLoading && <LinearProgress />}
        {upcomingTasks.isError && <Alert severity="error">Could not load this patient’s upcoming tasks.</Alert>}
        {upcomingTasks.isSuccess && upcomingForPatient.length === 0 && <Alert severity="info">No upcoming assigned tasks for this patient.</Alert>}
        {upcomingForPatient.length > 0 && <Card variant="outlined"><OperationsTable><Table size="small" aria-label="Upcoming patient tasks"><TableHead><TableRow><TableCell>Duty interval · local time</TableCell><TableCell>Assigned staff</TableCell><TableCell>Check in</TableCell><TableCell>Check out</TableCell><TableCell>Status</TableCell></TableRow></TableHead><TableBody>{upcomingForPatient.map((task) => <TableRow key={task.sessionId}>
          <TableCell>{formatTaskInterval(task.scheduledStartAt, task.scheduledEndAt)}</TableCell>
          <TableCell><Typography variant="body2">{task.employee.name}</Typography><Typography variant="caption" color="text.secondary">{task.employee.id || "Employee ID unavailable"}</Typography></TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.checkIn.status.replaceAll("_", " ")}</TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.checkOut.status.replaceAll("_", " ")}</TableCell>
          <TableCell sx={{ textTransform: "capitalize" }}>{task.sessionStatus.replaceAll("_", " ")}</TableCell>
        </TableRow>)}</TableBody></Table></OperationsTable></Card>}
      </Stack>
    </Stack></DialogContent><DialogActions><Button onClick={() => setViewPatient(null)}>Close profile</Button></DialogActions></>}</Dialog>
  </Stack>;
}

function formatTaskInterval(start: string, end: string) {
  const format = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : formatAppDateTime(date, {
      weekday: "short", year: "numeric", month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short", timeZone: APP_TIME_ZONE,
    });
  };
  return `${format(start)} – ${format(end)}`;
}
