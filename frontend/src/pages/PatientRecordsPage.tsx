import { useEffect, useState } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { scrollAfterMobilePagination } from "../utils/mobileListPagination";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, Grid, InputLabel, LinearProgress, MenuItem, Select, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography } from "@mui/material";
import { AxiosError } from "axios";
import { fetchAttendance, fetchPatients, updatePatient, type AttendanceRecord, type CreatePatientPayload, type PatientRecord } from "../api/client";
import { DirectoryMobileCard, DirectoryMobileHeader, DirectoryProfileTitle, DirectoryMobileField, DirectoryActions, directoryProfileDialogSx, directoryProfilePaperSx, PageHeader, SearchFilterBar, OperationsTable, operationsListCardSx, operationsListTableSx, operationsListMobileSx, operationsListPaginationSx } from "../components/OperationsUI";
import { AddressFields } from "../components/AddressFields";
import { APP_TIME_ZONE, formatAppDateTime } from "../utils/dateTime";

type PatientSortKey = "name" | "id" | "uhid" | "branch" | "category" | "caregiver";
type PatientSort = `${PatientSortKey}_${"ascending" | "descending"}`;

function errorMessage(error: unknown) { return error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed"; }

export function PatientRecordsPage({ canEdit = true }: { canEdit?: boolean }) {
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("all");
  const [category, setCategory] = useState("all");
  const [sortBy, setSortBy] = useState<PatientSort>("name_ascending");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [editOpen, setEditOpen] = useState(false);
  const [viewPatient, setViewPatient] = useState<PatientRecord | null>(null);
  const [newPatient, setNewPatient] = useState<CreatePatientPayload>({ id: "", name: "", phoneNumber: "", address: "", language: "ta", careCategory: "", hub: "" });
  const queryClient = useQueryClient();
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("md"));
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
  const filtered = records.filter((row) => (!search || `${row.id} ${row.name} ${row.patientUhid || ""} ${row.assignedStaff} ${row.address}`.toLowerCase().includes(search.toLowerCase()))
    && (branch === "all" || row.branch === branch) && (category === "all" || row.careCategory === category));
  const activeSortKey = sortBy.replace(/_(ascending|descending)$/, "") as PatientSortKey;
  const sortDirection = sortBy.endsWith("ascending") ? "asc" : "desc";
  const changeSort = (key: PatientSortKey) => setSortBy((current) => {
    const direction = current.startsWith(`${key}_`) && current.endsWith("ascending") ? "descending" : "ascending";
    return `${key}_${direction}` as PatientSort;
  });
  const sortedRecords = [...filtered].sort((a, b) => {
    const valueFor = (row: PatientRecord) => ({
      name: row.name, id: row.id, uhid: row.patientUhid, branch: row.branch,
      category: row.careCategory, caregiver: row.assignedStaff,
    })[activeSortKey] || "";
    const comparison = valueFor(a).localeCompare(valueFor(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? comparison : -comparison;
  });
  useEffect(() => setPage(0), [search, branch, category, sortBy, records.length]);
  const pageRows = sortedRecords.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  const upcomingForPatient = (upcomingTasks.data || [])
    .filter((task: AttendanceRecord) => task.patient.id === viewPatient?.id
      && new Date(task.scheduledEndAt || task.scheduledStartAt || "").getTime() >= Date.now()
      && !["completed", "cancelled"].includes(task.sessionStatus.toLowerCase()))
    .sort((a, b) => new Date(a.scheduledStartAt || a.scheduledEndAt || "").getTime() - new Date(b.scheduledStartAt || b.scheduledEndAt || "").getTime());
  const savePatient = () => {
    if (!canEdit) return;
    const payload = { ...newPatient, id: newPatient.id.trim(), name: newPatient.name.trim(), phoneNumber: newPatient.phoneNumber || undefined, address: newPatient.address.trim(), careCategory: newPatient.careCategory?.trim(), hub: newPatient.hub?.trim() };
    updateMutation.mutate({ payload, id: payload.id });
  };
  const categories = [...new Set(records.map((row) => row.careCategory).filter((value) => value !== "Not specified"))];
  const branches = [...new Set(records.map((row) => row.branch || "").filter(Boolean))].sort();
  const activeFilters = Number(branch !== "all") + Number(category !== "all");
  const openEdit = (record: PatientRecord) => {
    if (!canEdit) return;
    setNewPatient({ id: record.id, name: record.name, phoneNumber: record.phoneNumber || "", address: record.address || "", language: record.language || "en", careCategory: record.careCategory === "Not specified" ? "" : record.careCategory, hub: record.hub === "Not specified" ? "" : record.hub });
    setEditOpen(true);
  };
  const closeEditDialog = () => {
    if (updateMutation.isPending) return;
    setEditOpen(false);
  };

  return <Stack spacing={{xs:1,md:1.75}} sx={{ height:{xs:"auto",md:"calc(100dvh - 152px)"}, minHeight:{xs:0,md:320}, pb:0 }}>
    <PageHeader eyebrow="HOME HEALTH / ASSIGNMENT DIRECTORY" title="Patients" description="Manage saved patient profiles, addresses, and assignment details." />
    {query.isError && <Alert severity="error">Could not load patient assignment records from the backend.</Alert>}
    <Card sx={operationsListCardSx}>
      <SearchFilterBar stickyOnMobile
        search={search}
        onSearchChange={(value) => { setSearch(value); setPage(0); }}
        searchLabel="Search patient, ID or UHID"
        activeFilters={activeFilters}
        resultCount={filtered.length}
        resultLabel="records"
        onClearFilters={() => { setBranch("all"); setCategory("all"); }}
        filters={<>
          <FormControl size="small" fullWidth><InputLabel>Branch</InputLabel><Select label="Branch" value={branch} onChange={(event) => setBranch(event.target.value)}><MenuItem value="all">All branches</MenuItem>{branches.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
          <FormControl size="small" fullWidth><InputLabel>Care category</InputLabel><Select label="Care category" value={category} onChange={(event) => setCategory(event.target.value)}><MenuItem value="all">All categories</MenuItem>{categories.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</Select></FormControl>
        </>}
      />
      {query.isLoading && <LinearProgress />}
      {isMobile ? <Stack spacing={1} sx={operationsListMobileSx}>
        {pageRows.map((row) => <DirectoryMobileCard key={`${row.id}:${row.assignedStaff}`}>
          <Stack spacing={0.75}>
            <DirectoryMobileHeader name={row.name} subtitle={`Patient ID · ${row.id}`} avatar onOpen={() => setViewPatient(row)}
              actions={<DirectoryActions name={row.name} actions={[{ label: "View profile", onClick: () => setViewPatient(row) }, ...(canEdit ? [{ label: "Edit", onClick: () => openEdit(row) }] : [])]} />} />
            <Grid container spacing={0.75} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 0.75 }}>
              <Grid size={6}><DirectoryMobileField label="UHID">{row.patientUhid}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Branch">{row.branch}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Care category">{row.careCategory}</DirectoryMobileField></Grid>
              <Grid size={6}><DirectoryMobileField label="Assigned caregiver">{row.assignedStaff || "—"}</DirectoryMobileField></Grid>
            </Grid>
          </Stack>
        </DirectoryMobileCard>)}
        {query.isSuccess && filtered.length === 0 && <Typography align="center" color="text.secondary" sx={{ py: 5 }}>No patient records match these filters.</Typography>}
      </Stack> : <OperationsTable sx={operationsListTableSx}><Table size="small" stickyHeader aria-label="Patient records" sx={{ minWidth: 820 }}>
        <TableHead><TableRow>{([{ key: "name", label: "Patient" }, { key: "uhid", label: "UHID" }, { key: "branch", label: "Branch" }, { key: "category", label: "Care category" }, { key: "caregiver", label: "Assigned caregiver" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? sortDirection : false}>
          <TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel>
        </TableCell>)}<TableCell>Actions</TableCell></TableRow></TableHead>
        <TableBody>{pageRows.map((row) => <TableRow key={`${row.id}:${row.assignedStaff}`} hover>
          <TableCell><Typography variant="body2" fontWeight={700}>{row.name}</Typography><Typography variant="caption" color="text.secondary">{row.id}</Typography></TableCell>
          <TableCell>{row.patientUhid || "—"}</TableCell><TableCell>{row.branch || "—"}</TableCell>
          <TableCell>{row.careCategory || "—"}</TableCell>
          <TableCell>{row.assignedStaff || "—"}</TableCell>
          <TableCell><DirectoryActions name={row.name} actions={[{ label: "View profile", onClick: () => setViewPatient(row) }, ...(canEdit ? [{ label: "Edit", onClick: () => openEdit(row) }] : [])]} /></TableCell>
        </TableRow>)}{query.isSuccess && filtered.length === 0 && <TableRow><TableCell colSpan={6} align="center" sx={{ py: 5 }}>No patients match these filters.</TableCell></TableRow>}</TableBody>
      </Table></OperationsTable>}
      <TablePagination component="div" count={filtered.length} page={page} onPageChange={(_, nextPage) => { setPage(nextPage); scrollAfterMobilePagination(isMobile); }} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); scrollAfterMobilePagination(isMobile); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Patients per page"} sx={operationsListPaginationSx} />
    </Card>
    <Dialog open={canEdit && editOpen} onClose={closeEditDialog} fullWidth maxWidth="sm">
      <DialogTitle>Edit patient record</DialogTitle>
      <DialogContent>
        <Stack spacing={{xs:1,sm:2}} sx={{ pt: 1 }}>
          {updateMutation.isError && <Alert severity="error">{errorMessage(updateMutation.error)}</Alert>}
          <Grid container spacing={{xs:1,sm:1.5}}>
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
    <Dialog open={Boolean(viewPatient)} onClose={() => setViewPatient(null)} fullWidth maxWidth={false} scroll="paper" sx={directoryProfileDialogSx} PaperProps={{ sx: directoryProfilePaperSx }}>{viewPatient && <><DirectoryProfileTitle onClose={() => setViewPatient(null)}>Patient profile · {viewPatient.name}</DirectoryProfileTitle><DialogContent dividers><Stack spacing={{xs:1,sm:2.5}} sx={{ pt: 1 }}>
      <Grid container spacing={{xs:1,sm:1.5}}>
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

function formatTaskInterval(start: string | null, end: string | null) {
  const format = (value: string | null) => {
    if (!value) return "Time not assigned";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : formatAppDateTime(date, {
      weekday: "short", year: "numeric", month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short", timeZone: APP_TIME_ZONE,
    });
  };
  return `${format(start)} – ${format(end)}`;
}
