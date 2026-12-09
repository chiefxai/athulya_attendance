import { refresh } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter, DetailsSection, DetailsField, DetailsAdditional } from "../components/ResizableDetailsDialog";
import { useToast } from "../components/ToastProvider";
import { useEffect, useState, type FormEvent } from "react";
import useMediaQuery from "@mui/material/useMediaQuery";
import { scrollAfterMobilePagination } from "../utils/mobileListPagination";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Chip, LinearProgress, FormControl, Grid, InputLabel, MenuItem, Select, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, TableSortLabel, TextField, Typography } from "@mui/material";
import { AxiosError } from "axios";
import { fetchCareManagers, provisionCareManagerAccount, resetCareManagerPassword, setCareManagerActive, type CareManager } from "../api/client";
import { DirectoryMobileCard, DirectoryMobileHeader, DirectoryProfileTitle, DirectoryMobileField, DirectoryNameLink, DirectoryActions, DirectoryPhone, PageHeader, OperationsTable, SearchFilterBar, operationsListCardSx, operationsListTableSx, operationsListMobileSx, operationsListPaginationSx } from "../components/OperationsUI";
import { formatAppDate, formatAppDateTime } from "../utils/dateTime";

type ManagerSortKey = "name" | "phone" | "status" | "lastLogin";
type ManagerSort = `${ManagerSortKey}_${"ascending" | "descending"}`;

const errorMessage = (error: unknown) => error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed";

export function CareManagersPage() {
  const client = useQueryClient();
  const isMobile = useMediaQuery((theme) => theme.breakpoints.down("md"));
  const query = useQuery({ queryKey: ["care-managers"], queryFn: fetchCareManagers, staleTime: refresh.directory });
  const [profileId, setProfileId] = useState<string | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<CareManager | null>(null);
  const [accountTarget, setAccountTarget] = useState<CareManager | null>(null);
  const [error, setError] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [sortBy, setSortBy] = useState<ManagerSort>("name_ascending");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  useEffect(() => { setRowsPerPage(isMobile ? 5 : 25); setPage(0); }, [isMobile]);
  const managers = query.data || [];
  const profile = managers.find((manager) => manager.id === profileId);
  const activeSortKey = sortBy.replace(/_(ascending|descending)$/, "") as ManagerSortKey;
  const sortDirection = sortBy.endsWith("ascending") ? "asc" : "desc";
  const changeSort = (key: ManagerSortKey) => setSortBy((current) => {
    const direction = current.startsWith(`${key}_`) && current.endsWith("ascending") ? "descending" : "ascending";
    return `${key}_${direction}` as ManagerSort;
  });
  const managerStatus = (manager: CareManager) => !manager.userId ? "Account not provisioned" : manager.active && manager.accountActive === true ? "Active" : "Inactive";
  const filteredManagers = managers.filter((manager) => {
    const queryText = `${manager.name || ""} ${manager.phone || ""} ${manager.athulyaCareManagerId}`.toLowerCase();
    const matchesSearch = !search.trim() || queryText.includes(search.trim().toLowerCase());
    const normalizedStatus = managerStatus(manager).toLowerCase();
    const matchesStatus = statusFilter === "all"
      || (statusFilter === "active" && normalizedStatus === "active")
      || (statusFilter === "inactive" && normalizedStatus === "inactive")
      || (statusFilter === "unprovisioned" && normalizedStatus === "account not provisioned");
    return matchesSearch && matchesStatus;
  });
  const managerName = (manager: CareManager) => manager.name || `Care Manager ${manager.athulyaCareManagerId}`;
  const sortedManagers = [...filteredManagers].sort((a, b) => {
    const valueFor = (manager: CareManager) => ({
      name: managerName(manager), phone: manager.phone || "",
      status: managerStatus(manager), lastLogin: manager.lastLogin || "",
    })[activeSortKey] || "";
    const comparison = valueFor(a).localeCompare(valueFor(b), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? comparison : -comparison;
  });
  useEffect(() => setPage(0), [managers.length, sortBy, search, statusFilter]);
  const pageManagers = sortedManagers.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);
  const notify = useToast();
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => setCareManagerActive(id, active),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["care-managers"] }); notify({ severity: "success", text: "Care Manager account updated." }); },
    onError: error => notify({ severity: "error", text: "Could not update account: " + errorMessage(error) }),
  });
  const reset = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) => resetCareManagerPassword(id, password),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["care-managers"] });
      notify({ severity: "success", text: "Password reset. The Care Manager must choose a new password at their next sign-in." });
      setPasswordTarget(null);
      setNewPassword("");
      setError("");
    },
  });
  const provision = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) => provisionCareManagerAccount(id, password),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["care-managers"] });
      notify({ severity: "success", text: "Account provided. The Care Manager can sign in with their registered phone number and must change the temporary password." });
      setAccountTarget(null);
      setAccountPassword("");
      setError("");
    },
  });
  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (passwordTarget) reset.mutate({ id: passwordTarget.id, password: newPassword }, { onError: (reason) => setError(errorMessage(reason)) });
  };
  const submitAccount = (event: FormEvent) => {
    event.preventDefault();
    if (accountTarget) provision.mutate({ id: accountTarget.id, password: accountPassword }, { onError: (reason) => setError(errorMessage(reason)) });
  };

  const actionsFor = (manager: CareManager) => {
    const active = manager.active && manager.accountActive === true;
    const provisioned = Boolean(manager.userId);
    return !provisioned ? [{ label: "Provide account", disabled: !manager.phone || provision.isPending, onClick: () => { setError(""); setAccountPassword(""); setAccountTarget(manager); } }] : [
        { label: "Reset password", onClick: () => { setError(""); setNewPassword(""); setPasswordTarget(manager); } },
        { label: active ? "Deactivate account" : "Activate account", danger: active, disabled: toggle.isPending, onClick: () => { if (window.confirm(active ? "Deactivate this account?" : "Activate this account?")) toggle.mutate({ id: manager.id, active: !active }); } },
      ];
  };

  return <Stack spacing={{xs:1,md:1.75}} sx={{ height:{xs:"auto",md:"calc(100dvh - 152px)"}, minHeight:{xs:0,md:320}, pb:0 }}>
    <PageHeader eyebrow="ORGANIZATION / CARE MANAGERS" title="Care Managers" description="Manage care manager accounts, integration identifiers, and access status." />
    {query.isError && <Alert severity="error">Could not load Care Managers: {errorMessage(query.error)}</Alert>}
    <Card sx={operationsListCardSx}>
      <SearchFilterBar stickyOnMobile
        search={search}
        onSearchChange={(value) => { setSearch(value); setPage(0); }}
        searchLabel="Search name, phone, or Athulya ID"
        activeFilters={Number(statusFilter !== "all")}
        resultCount={filteredManagers.length}
        resultLabel="care managers"
        onClearFilters={() => setStatusFilter("all")}
        filters={<FormControl size="small" fullWidth><InputLabel>Account status</InputLabel><Select label="Account status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><MenuItem value="all">All accounts</MenuItem><MenuItem value="active">Active</MenuItem><MenuItem value="inactive">Inactive</MenuItem><MenuItem value="unprovisioned">Not provisioned</MenuItem></Select></FormControl>}
      />
      {query.isLoading && <LinearProgress />}
      {isMobile ? <Stack spacing={1} sx={operationsListMobileSx}>
        {pageManagers.map((manager) => {
          const active = manager.active && manager.accountActive === true;
          return <DirectoryMobileCard key={manager.id}>
            <Stack spacing={0.75}>
              <DirectoryMobileHeader name={managerName(manager)} subtitle={`Athulya ID · ${manager.athulyaCareManagerId}`} avatar
                status={<Chip size="small" color={active ? "success" : "default"} label={managerStatus(manager)} />}
                onOpen={() => setProfileId(manager.id)} actions={<DirectoryActions name={managerName(manager)} actions={actionsFor(manager)} />} />
              <Grid container spacing={0.75} sx={{ borderTop: "1px solid", borderColor: "divider", pt: 0.75 }}>
                <Grid size={6}><DirectoryMobileField label="Phone"><DirectoryPhone phone={manager.phone} /></DirectoryMobileField></Grid>
                <Grid size={6}><DirectoryMobileField label="Last login">{manager.lastLogin ? formatAppDateTime(manager.lastLogin) : "Never"}</DirectoryMobileField></Grid>
              </Grid>
            </Stack>
          </DirectoryMobileCard>;
        })}
        {query.isSuccess && filteredManagers.length === 0 && <Typography align="center" color="text.secondary" sx={{ py: 5 }}>{managers.length === 0 ? "No Care Manager IDs have been imported yet. Sync Athulya schedules to load them." : "No Care Managers match your search or filters."}</Typography>}
      </Stack> : <OperationsTable sx={operationsListTableSx}><Table size="small" stickyHeader aria-label="Care manager accounts" sx={{ minWidth: 850 }}>
        <TableHead><TableRow>{([{ key: "name", label: "Care Manager" }, { key: "phone", label: "Mobile number" }, { key: "status", label: "Account status" }, { key: "lastLogin", label: "Last login" }] as const).map(({ key, label }) => <TableCell key={key} sortDirection={activeSortKey === key ? sortDirection : false}><TableSortLabel active={activeSortKey === key} direction={activeSortKey === key ? sortDirection : "asc"} onClick={() => changeSort(key)}>{label}</TableSortLabel></TableCell>)}<TableCell align="right">Actions</TableCell></TableRow></TableHead>
        <TableBody>{pageManagers.map((manager) => {
          const active = manager.active && manager.accountActive === true;
          return <TableRow key={manager.id} hover>
            <TableCell><DirectoryNameLink name={managerName(manager)} onOpen={() => setProfileId(manager.id)} /><Typography variant="caption" color="text.secondary" display="block">Athulya ID · {manager.athulyaCareManagerId || "—"}</Typography></TableCell><TableCell><DirectoryPhone phone={manager.phone} /></TableCell><TableCell><Chip size="small" color={active ? "success" : "default"} label={managerStatus(manager)} /></TableCell><TableCell>{manager.lastLogin ? formatAppDateTime(manager.lastLogin) : "Never"}</TableCell>
            <TableCell align="right"><DirectoryActions name={managerName(manager)} actions={actionsFor(manager)} /></TableCell>
          </TableRow>;
        })}{query.isSuccess && filteredManagers.length === 0 && <TableRow><TableCell colSpan={5} align="center" sx={{ py: 5, color: "text.secondary" }}>{managers.length === 0 ? "No Care Manager IDs have been imported yet. Sync Athulya schedules to load them." : "No Care Managers match your search or filters."}</TableCell></TableRow>}</TableBody>
      </Table></OperationsTable>}
      <TablePagination component="div" count={filteredManagers.length} page={page} onPageChange={(_, nextPage) => { setPage(nextPage); scrollAfterMobilePagination(isMobile); }} rowsPerPage={rowsPerPage} onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); scrollAfterMobilePagination(isMobile); }} rowsPerPageOptions={isMobile ? [5, 10, 25] : [10, 25, 50, 100]} labelRowsPerPage={isMobile ? "Rows" : "Care managers per page"} sx={operationsListPaginationSx} />
    </Card>

    <ResizableDetailsDialog open={Boolean(profile)} onClose={() => setProfileId(null)}>
      {profile && <><DirectoryProfileTitle bottomClose onClose={() => setProfileId(null)}><Typography variant="caption" display="block" color="text.secondary">Care manager profile</Typography><Typography variant="h6" fontWeight={750}>{managerName(profile)}</Typography><Typography variant="body2" color="text.secondary">{managerStatus(profile)}</Typography></DirectoryProfileTitle><DialogContent dividers>
        <Stack spacing={1.5}>
          <DetailsSection title="Contact information">
            <Grid container spacing={1.5}>
              <Grid size={6}><DetailsField label="Athulya ID">{profile.athulyaCareManagerId}</DetailsField></Grid>
              <Grid size={6}><DetailsField label="Mobile number"><DirectoryPhone phone={profile.phone}/></DetailsField></Grid>
              <Grid size={12}><DetailsField label="Email">{profile.email || "—"}</DetailsField></Grid>
            </Grid>
          </DetailsSection>
          <DetailsAdditional title="Account information"><Grid container spacing={1.5}>
            <Grid size={6}><DetailsField label="Account status">{managerStatus(profile)}</DetailsField></Grid>
            <Grid size={6}><DetailsField label="Account created">{profile.createdAt ? formatAppDate(profile.createdAt) : "—"}</DetailsField></Grid>
            <Grid size={6}><DetailsField label="Last login">{profile.lastLogin ? formatAppDateTime(profile.lastLogin) : "Never"}</DetailsField></Grid>
          </Grid></DetailsAdditional>
        </Stack>
      </DialogContent><DetailsFooter onClose={() => setProfileId(null)} /></>}
    </ResizableDetailsDialog>
    <Dialog open={Boolean(accountTarget)} onClose={() => setAccountTarget(null)} fullWidth maxWidth="xs"><DialogTitle>Provide Care Manager account</DialogTitle><Stack component="form" onSubmit={submitAccount}><DialogContent><Stack spacing={{xs:1,sm:2}}><Typography variant="body2" color="text.secondary">Sign-in will use {accountTarget?.phone || "the registered phone number"}. The account starts inactive until you activate it. The Care Manager must change this temporary password after signing in.</Typography><TextField required type="password" label="Temporary password" helperText="At least 12 characters" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} />{error && <Alert severity="error">{error}</Alert>}</Stack></DialogContent><DialogActions sx={{ px: 3, pb: 2 }}><Button onClick={() => setAccountTarget(null)}>Cancel</Button><Button type="submit" variant="contained" disabled={provision.isPending}>{provision.isPending ? "Providing…" : "Provide account"}</Button></DialogActions></Stack></Dialog>
    <Dialog open={Boolean(passwordTarget)} onClose={() => setPasswordTarget(null)} fullWidth maxWidth="xs"><DialogTitle>Reset password</DialogTitle><Stack component="form" onSubmit={submitPassword}><DialogContent><Stack spacing={{xs:1,sm:2}}><Typography variant="body2" color="text.secondary">Set a new temporary password for {passwordTarget?.name}. They must change it after signing in. Their current sessions will be signed out.</Typography><TextField required type="password" label="Temporary password" helperText="At least 12 characters" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />{error && <Alert severity="error">{error}</Alert>}</Stack></DialogContent><DialogActions sx={{ px: 3, pb: 2 }}><Button onClick={() => setPasswordTarget(null)}>Cancel</Button><Button type="submit" variant="contained" disabled={reset.isPending}>{reset.isPending ? "Saving…" : "Reset password"}</Button></DialogActions></Stack></Dialog>
  </Stack>;
}
