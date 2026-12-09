import { refresh } from "../utils/queryPolicy";
import { useToast } from "../components/ToastProvider";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Accordion, AccordionSummary, AccordionDetails, Alert, Box, Button, Card, CardContent, Chip, CircularProgress, FormControl, FormControlLabel, Grid, InputLabel, MenuItem, Select, Stack, Switch, Tab, Tabs, TextField, Typography } from "@mui/material";
import { useNavigate } from "react-router-dom";
import SaveRoundedIcon from "@mui/icons-material/SaveRounded";
import RestartAltRoundedIcon from "@mui/icons-material/RestartAltRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import { AxiosError } from "axios";
import { fetchAthulyaIntegration, fetchCallingSettings, fetchMockPlatformServerSettings, resetCallingSettings, saveAthulyaIntegration, saveCallingSettings, setMockPlatformServerEnabled, startAthulyaSync, testAthulyaIntegration, type CallingSettings, type AthulyaIntegrationSettings } from "../api/client";
import { PageHeader } from "../components/OperationsUI";
import { formatAppDateTime } from "../utils/dateTime";

type CallingForm = Omit<CallingSettings, "source" | "webhookSecretConfigured" | "webhookSecretEnvironmentConfigured" | "webhookSecretSource" | "chiefvoiceApiKeyConfigured" | "chiefvoiceApiKeyEnvironmentConfigured" | "chiefvoiceApiKeySource" | "sarvamApiKeyConfigured" | "sarvamApiKeyEnvironmentConfigured" | "sarvamApiKeySource" | "sarvamSource">
  & { chiefvoiceWebhookSecret: string; clearChiefVoiceWebhookSecret: boolean; chiefvoiceApiKey: string; clearChiefVoiceApiKey: boolean; sarvamApiKey: string; clearSarvamApiKey: boolean };
type SyncScope = "all" | "branch" | "care_manager";
type IntegrationForm = Pick<AthulyaIntegrationSettings, "integrationName" | "apiBaseUrl" | "enabled" | "autoSyncEnabled" | "autoSyncScope" | "autoSyncScopeId"> & { apiKey: string };
const emptySettings: CallingForm = {
  defaultFromNumber: "",
  unansweredCallEscalation: "call_care_manager",
  lateScheduleGraceMinutes: 2,
  retry: { maxConsecutiveNoAnswer: 3, initialMinutes: 3, multiplier: 1.2, maxMinutes: 30 },
  providerLimits: { maxConcurrentCalls: 3, maxCallsPerSecond: 0.25, maxConcurrentDispatches: 4, providerMaxConcurrentCalls: 4, infrastructureMaxConcurrentCalls: 3, providerMaxCallsPerSecond: 20 / 60, infrastructureMaxCallsPerSecond: 0.25, infrastructureMaxConcurrentDispatches: 4, activeCalls: 0, activeDispatches: 0, source: "environment" },
  chiefvoiceWebhookSecret: "",
  clearChiefVoiceWebhookSecret: false,
  chiefvoiceApiKey: "",
  clearChiefVoiceApiKey: false,
  sarvamApiKey: "",
  clearSarvamApiKey: false,
  sarvam: { orgId: "", workspaceId: "", appId: "", appVersion: "1", connectionId: "", agentPhoneNumber: "" },
};
const settingError = (error: unknown) => error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed";
const todayInIndia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export function SettingsPage({ section }: { section: "calling" | "athulya" }) {
  const navigate = useNavigate();
  const [form, setForm] = useState<CallingForm>(emptySettings);
  const [integrationForm, setIntegrationForm] = useState<IntegrationForm>({ integrationName: "Athulya Platform", apiBaseUrl: "https://homecare.athulyaliving.net/api", enabled: false, autoSyncEnabled: false, autoSyncScope: "all", autoSyncScopeId: "", apiKey: "" });
  const [manualSyncDate, setManualSyncDate] = useState(todayInIndia);
  const [manualSyncScope, setManualSyncScope] = useState<SyncScope>("all");
  const [manualSyncScopeId, setManualSyncScopeId] = useState("");
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["calling-settings"], queryFn: fetchCallingSettings, enabled: section === "calling", staleTime: refresh.settings, retry: false });
  const integration = useQuery({ queryKey: ["athulya-integration"], queryFn: fetchAthulyaIntegration, enabled: section === "athulya", staleTime: refresh.settings, retry: false });
  const mockPlatform = useQuery({ queryKey: ["mock-platform-server"], queryFn: fetchMockPlatformServerSettings, enabled: section === "athulya", staleTime: refresh.settings, retry: false });

  useEffect(() => {
    if (!settings.data) return;
    setForm({ defaultFromNumber: settings.data.defaultFromNumber, unansweredCallEscalation: settings.data.unansweredCallEscalation, lateScheduleGraceMinutes: settings.data.lateScheduleGraceMinutes, retry: settings.data.retry, providerLimits: settings.data.providerLimits, sarvam: settings.data.sarvam, chiefvoiceWebhookSecret: "", clearChiefVoiceWebhookSecret: false, chiefvoiceApiKey: "", clearChiefVoiceApiKey: false, sarvamApiKey: "", clearSarvamApiKey: false });
  }, [settings.data]);
  useEffect(() => {
    if (integration.data) setIntegrationForm({ integrationName: integration.data.integrationName, apiBaseUrl: integration.data.apiBaseUrl, enabled: integration.data.enabled, autoSyncEnabled: integration.data.autoSyncEnabled, autoSyncScope: integration.data.autoSyncScope, autoSyncScopeId: integration.data.autoSyncScopeId, apiKey: "" });
  }, [integration.data]);


  const notify = useToast();
  const save = useMutation({
    mutationFn: saveCallingSettings,
    onSuccess: (data) => {
      notify({ severity: "success", text: "Calling settings saved." });
      queryClient.setQueryData(["calling-settings"], data);
      setForm((current) => ({ ...current, chiefvoiceWebhookSecret: "", clearChiefVoiceWebhookSecret: false, chiefvoiceApiKey: "", clearChiefVoiceApiKey: false, sarvamApiKey: "", clearSarvamApiKey: false }));
    },
    onError: error => notify({ severity: "error", text: settingError(error) }),
  });
  const reset = useMutation({
    mutationFn: resetCallingSettings,
    onSuccess: (data) => { queryClient.setQueryData(["calling-settings"], data); notify({ severity: "success", text: "Workspace overrides cleared; environment defaults are active." }); },
    onError: error => notify({ severity: "error", text: settingError(error) }),
  });
  const saveIntegration = useMutation({ mutationFn: saveAthulyaIntegration, onSuccess: (data) => { queryClient.setQueryData(["athulya-integration"], data); setIntegrationForm((current) => ({ ...current, apiKey: "" })); notify({ severity: "success", text: "Athulya settings saved." }); }, onError: error => notify({ severity: "error", text: settingError(error) }) });
  const updateMockPlatform = useMutation({ mutationFn: setMockPlatformServerEnabled, onSuccess: (data) => { queryClient.setQueryData(["mock-platform-server"], data); notify({ severity: "success", text: "Test server settings updated." }); }, onError: error => notify({ severity: "error", text: "Could not update the test server: " + settingError(error) }) });
  const testIntegration = useMutation({ mutationFn: testAthulyaIntegration, onSuccess: data => notify({ severity: "success", text: `Connected. Athulya returned ${data.recordsReceived} schedule record(s) for ${data.scheduleDate}.` }), onError: error => notify({ severity: "error", text: "Connection test failed: " + settingError(error) }) });
  const manualSync = useMutation({
    mutationFn: () => startAthulyaSync({
      scheduleDate: manualSyncDate,
      careManagerId: manualSyncScope === "care_manager" ? manualSyncScopeId.trim() : undefined,
      branchId: manualSyncScope === "branch" ? manualSyncScopeId.trim() : undefined,
    }),
    onSuccess: async data => {
      notify({ severity: "success", text: `Schedule import queued for ${data.scheduleDate}. The schedule and sync history views will refresh.` });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["athulya-sync-runs"] }),
        queryClient.invalidateQueries({ queryKey: ["athulya-schedules"] }),
        queryClient.invalidateQueries({ queryKey: ["attendance"] }),
        queryClient.invalidateQueries({ queryKey: ["athulya-integration"] }),
      ]);
    },
    onError: error => notify({ severity: "error", text: "Schedule import could not be started: " + settingError(error) }),
  });
  const updateRetry = (key: keyof CallingForm["retry"], value: string) => {
    const number = Number(value);
    setForm((current) => ({ ...current, retry: { ...current.retry, [key]: Number.isFinite(number) ? number : 0 } }));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save.mutate(form);
  };

  return <Stack spacing={{xs:1,sm:1.5}} sx={{ height:{xs:"auto",md:"calc(100dvh - 152px)"}, minHeight:{xs:0,md:360}, minWidth: 0, overflow:{xs:"visible",md:"hidden"}, boxSizing:"border-box" }}>
    <PageHeader title="Settings" actions={<Tabs value={section} onChange={(_, value: "calling" | "athulya") => navigate(`/settings/${value}`)} aria-label="Settings sections" variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ width: { xs: "100%", md: "auto" }, minWidth: 0, minHeight: { xs: 42, md: 48 }, "& .MuiTab-root": { minWidth: { xs: 0, md: 90 }, minHeight: { xs: 42, md: 48 }, px: { xs: 1.25, md: 2 }, fontSize: { xs: 12, md: 14 }, whiteSpace: "nowrap" }, "& .MuiTabs-scrollButtons": { width: { xs: 28, md: 40 } } }}>
      <Tab value="calling" label="Call Settings" />
      <Tab value="athulya" label="Athulya Integration" />
    </Tabs>} />
    {section === "calling" ? <>
      <Stack spacing={{xs:1,sm:1.5}} sx={{ flex:{xs:"0 0 auto",md:"1 1 0"}, minHeight: 0, minWidth: 0, overflowY:{xs:"visible",md:"auto"}, overflowX:{xs:"visible",md:"hidden"}, overscrollBehaviorY: "contain", pr: 0.5, "& > *": { flexShrink: 0 }, "& > form > *": { flexShrink: 0 }, "& .MuiInputBase-root": { fontSize: 14 } }}>
        {settings.isLoading && <Box sx={{ display: "flex", justifyContent: "center", py: 5 }}><CircularProgress /></Box>}
        {settings.isError && <Alert severity="error">Could not load calling settings: {settingError(settings.error)}</Alert>}
        {settings.data && <Stack component="form" id="calling-settings-form" onSubmit={submit} spacing={{xs:1,sm:1.5}}>
          <Typography variant="caption" color="text.secondary">Workspace overrides replace environment defaults. Already queued retries keep their current scheduled times.</Typography>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Outbound calling</Typography><Grid container spacing={{xs:1,sm:2}}><Grid size={{ xs: 12, sm: 6 }}>          <TextField
            fullWidth label="Default Caller ID" placeholder="+91XXXXXXXXXX" value={form.defaultFromNumber}
            onChange={(event) => setForm((current) => ({ ...current, defaultFromNumber: event.target.value }))}
            helperText={settings.data.source.defaultFromNumber === "settings" ? "Workspace setting override · E.164 format" : "Using .env fallback · saving here overrides it"}
            inputProps={{ inputMode: "tel" }}
          />
</Grid><Grid size={{ xs: 12, sm: 6 }}>          <TextField
            fullWidth type="number" label="Late schedule grace window (minutes)" value={form.lateScheduleGraceMinutes}
            onChange={(event) => setForm((current) => ({ ...current, lateScheduleGraceMinutes: Number(event.target.value) }))}
            inputProps={{ min: 0, max: 30, step: 1 }}
            helperText={`${settings.data.source.lateScheduleGraceMinutes === "settings" ? "Saved workspace override" : "Using environment default"}. Example: with a 2-minute grace window, a 10:01 call synced at 10:02 starts immediately; older calls are skipped. Set 0 to disable late calls.`}
          />
</Grid></Grid></Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>ChiefVoice Provider Configuration</Typography>          <TextField fullWidth type="password" label="ChiefVoice API Key" autoComplete="new-password" value={form.sarvamApiKey}
            onChange={(event) => setForm((current) => ({ ...current, sarvamApiKey: event.target.value, clearSarvamApiKey: false }))}
            placeholder={settings.data.sarvamApiKeySource === "settings" ? "Workspace override saved" : settings.data.sarvamApiKeySource === "environment" ? "Using environment API key" : "Enter ChiefVoice API Key"}
            helperText={form.clearSarvamApiKey ? settings.data.sarvamApiKeyEnvironmentConfigured ? "Saving will remove the workspace override and use the environment key." : "No environment fallback is configured." : settings.data.sarvamApiKeySource === "settings" ? "Workspace override active. Leave blank to keep it, or enter a replacement." : settings.data.sarvamApiKeySource === "environment" ? "Using environment fallback. Enter a key to override it for this workspace." : "No ChiefVoice API Key configured."} />
          {settings.data.sarvamApiKeySource === "settings" && <Button variant="text" sx={{ alignSelf: "flex-start" }} onClick={() => setForm((current) => ({ ...current, sarvamApiKey: "", clearSarvamApiKey: !current.clearSarvamApiKey }))}>{form.clearSarvamApiKey ? "Keep workspace override" : "Use environment fallback"}</Button>}
          <Grid container spacing={{xs:1,sm:2}}>
            {([ ["orgId", "Organization ID"], ["workspaceId", "Workspace ID"], ["appId", "Voice Agent ID"], ["appVersion", "Agent Version"], ["connectionId", "Connection ID"], ["agentPhoneNumber", "Agent Phone Number"] ] as const).map(([key, label]) => <Grid key={key} size={{ xs: 12, sm: 6 }}><TextField fullWidth label={label} value={form.sarvam[key]} onChange={(event) => setForm((current) => ({ ...current, sarvam: { ...current.sarvam, [key]: event.target.value } }))} helperText={settings.data.sarvamSource[key] === "settings" ? "Workspace override · blank restores environment fallback" : settings.data.sarvamSource[key] === "environment" ? "Using environment fallback · edit to override" : "Not configured · enter a value here"} /></Grid>)}
          </Grid>
</Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Calling Capacity</Typography>          <Box><Typography variant="body2" color="text.secondary" sx={{ mt: .5 }}>Configured provider ceiling: {settings.data.providerLimits.providerMaxConcurrentCalls} concurrent calls and {settings.data.providerLimits.providerMaxCallsPerSecond.toFixed(3)} call starts per second. Active now: {settings.data.providerLimits.activeCalls} live calls and {settings.data.providerLimits.activeDispatches} call-start requests. {settings.data.providerLimits.source === "settings" ? "Workspace override is active." : "Using infrastructure defaults."}</Typography></Box>
          <Grid container spacing={{xs:1,sm:2}}>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Maximum concurrent calls" value={form.providerLimits.maxConcurrentCalls} onChange={(event) => setForm((current) => ({ ...current, providerLimits: { ...current.providerLimits, maxConcurrentCalls: Number(event.target.value) } }))} inputProps={{ min: 1, max: Math.min(settings.data.providerLimits.providerMaxConcurrentCalls, settings.data.providerLimits.infrastructureMaxConcurrentCalls), step: 1 }} helperText={`Allowed range: 1–${Math.min(settings.data.providerLimits.providerMaxConcurrentCalls, settings.data.providerLimits.infrastructureMaxConcurrentCalls)} globally`} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Maximum call starts per second" value={form.providerLimits.maxCallsPerSecond} onChange={(event) => setForm((current) => ({ ...current, providerLimits: { ...current.providerLimits, maxCallsPerSecond: Number(event.target.value) } }))} inputProps={{ min: 0.001, max: Math.min(settings.data.providerLimits.providerMaxCallsPerSecond, settings.data.providerLimits.infrastructureMaxCallsPerSecond), step: 0.001 }} helperText={`Allowed range: 0.001–${Math.min(settings.data.providerLimits.providerMaxCallsPerSecond, settings.data.providerLimits.infrastructureMaxCallsPerSecond).toFixed(3)} starts/second`} /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Maximum concurrent dispatch requests" value={form.providerLimits.maxConcurrentDispatches} onChange={(event) => setForm((current) => ({ ...current, providerLimits: { ...current.providerLimits, maxConcurrentDispatches: Number(event.target.value) } }))} inputProps={{ min: 1, max: settings.data.providerLimits.infrastructureMaxConcurrentDispatches, step: 1 }} helperText={`Workspace cap: 1–${settings.data.providerLimits.infrastructureMaxConcurrentDispatches}; the Terraform queue ceiling remains the upper bound.`} /></Grid>
          </Grid>
</Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Retry Policy</Typography>          <Grid container spacing={{xs:1,sm:2}}>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Maximum consecutive unanswered calls" value={form.retry.maxConsecutiveNoAnswer} onChange={(event) => updateRetry("maxConsecutiveNoAnswer", event.target.value)} inputProps={{ min: 1, max: 20, step: 1 }} helperText="Allowed range: 1–20 calls" /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="First retry delay (minutes)" value={form.retry.initialMinutes} onChange={(event) => updateRetry("initialMinutes", event.target.value)} inputProps={{ min: 1, max: 1440, step: 1 }} helperText="Allowed range: 1–1440 minutes" /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Exponential backoff multiplier" value={form.retry.multiplier} onChange={(event) => updateRetry("multiplier", event.target.value)} inputProps={{ min: 1, max: 5, step: 0.1 }} helperText="For example, 1.2 increases each delay by 20%" /></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth type="number" label="Maximum retry interval (minutes)" value={form.retry.maxMinutes} onChange={(event) => updateRetry("maxMinutes", event.target.value)} inputProps={{ min: form.retry.initialMinutes, max: 1440, step: 1 }} helperText="Must be at least the first retry delay" /></Grid>
          </Grid>
</Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Escalation Policy</Typography>          <Grid container spacing={{xs:1,sm:2}}>
            <Grid size={{ xs: 12, sm: 6 }}><FormControl fullWidth size="small"><InputLabel id="unanswered-escalation-label">After unanswered calls</InputLabel><Select labelId="unanswered-escalation-label" label="After unanswered calls" value={form.unansweredCallEscalation} onChange={(event) => setForm((current) => ({ ...current, unansweredCallEscalation: event.target.value as CallingForm["unansweredCallEscalation"] }))}><MenuItem value="platform_notification">Notify care manager in this app</MenuItem><MenuItem value="call_care_manager">Call the care manager</MenuItem></Select></FormControl></Grid>
            <Grid size={{ xs: 12, sm: 6 }}><Typography variant="body2" color="text.secondary" sx={{ pt: { sm: 1 } }}>Choose what happens after the configured unanswered-call limit.</Typography></Grid>
          </Grid>
</Stack></CardContent></Card>
          <Accordion disableGutters elevation={0} variant="outlined"><AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}><Typography fontWeight={750}>Advanced &amp; Legacy Provider Configuration</Typography></AccordionSummary><AccordionDetails><Stack spacing={{xs:1,sm:1.75}}>          <Box><Typography variant="h6">Legacy webhook signing secret</Typography><Typography variant="body2" color="text.secondary" sx={{ mt: .5 }}>Used only by the legacy calling integration; current call callbacks use per-call credentials.</Typography></Box>
          <TextField
            fullWidth type="password" label="Webhook signing secret" autoComplete="new-password"
            value={form.chiefvoiceWebhookSecret}
            onChange={(event) => setForm((current) => ({ ...current, chiefvoiceWebhookSecret: event.target.value, clearChiefVoiceWebhookSecret: false }))}
            placeholder={settings.data.webhookSecretSource === "settings" ? "Workspace override saved" : settings.data.webhookSecretSource === "environment" ? "Using .env secret" : "Enter a signing secret"}
            helperText={form.clearChiefVoiceWebhookSecret
              ? settings.data.webhookSecretEnvironmentConfigured
                ? "Saving will remove the workspace override and use the .env secret."
                : "No .env fallback is configured; saving will leave webhook verification without a secret."
              : settings.data.webhookSecretSource === "settings"
                ? "Workspace override active. Leave blank to keep it, or enter a new value to replace it."
                : settings.data.webhookSecretSource === "environment"
                  ? "Using .env fallback. Enter a value to override it for this workspace."
                  : "No secret is configured. Enter the signing secret or configure CHIEFVOICE_WEBHOOK_SECRET in .env."}
          />
          {settings.data.webhookSecretSource === "settings" && <Button
            variant="text" sx={{ alignSelf: "flex-start" }}
            onClick={() => setForm((current) => ({ ...current, chiefvoiceWebhookSecret: "", clearChiefVoiceWebhookSecret: !current.clearChiefVoiceWebhookSecret }))}
          >{form.clearChiefVoiceWebhookSecret ? "Keep workspace override" : "Use .env fallback"}</Button>}
          <Box><Typography variant="h6">Legacy API credentials</Typography><Typography variant="body2" color="text.secondary" sx={{ mt: .5 }}>Used only by the legacy calling integration.</Typography></Box>
          <TextField
            fullWidth type="password" label="Legacy Provider API Key" autoComplete="new-password"
            value={form.chiefvoiceApiKey}
            onChange={(event) => setForm((current) => ({ ...current, chiefvoiceApiKey: event.target.value, clearChiefVoiceApiKey: false }))}
            placeholder={settings.data.chiefvoiceApiKeySource === "settings" ? "Workspace override saved" : settings.data.chiefvoiceApiKeySource === "environment" ? "Using .env API key" : "Enter an API key"}
            helperText={form.clearChiefVoiceApiKey
              ? settings.data.chiefvoiceApiKeyEnvironmentConfigured ? "Saving will remove the workspace override and use the .env API key." : "No .env fallback is configured."
              : settings.data.chiefvoiceApiKeySource === "settings" ? "Workspace override active. Leave blank to keep it, or enter a replacement."
                : settings.data.chiefvoiceApiKeySource === "environment" ? "Using .env fallback. Enter a key to override it for this workspace."
                  : "No API key configured. Enter one or configure CHIEFVOICE_API_KEY in .env."}
          />
          {settings.data.chiefvoiceApiKeySource === "settings" && <Button
            variant="text" sx={{ alignSelf: "flex-start" }}
            onClick={() => setForm((current) => ({ ...current, chiefvoiceApiKey: "", clearChiefVoiceApiKey: !current.clearChiefVoiceApiKey }))}
          >{form.clearChiefVoiceApiKey ? "Keep workspace override" : "Use .env fallback"}</Button>}
</Stack></AccordionDetails></Accordion>
        </Stack>}
      </Stack>
      {settings.data && <Stack spacing={1} sx={{ flexShrink: 0, borderTop: "1px solid", borderColor: "divider", bgcolor: "background.paper", p:{xs:1,md:1.5}, borderRadius: 1.5 }}>          
          
          
          
<Stack direction={{ xs: "column", sm: "row" }} spacing={1} justifyContent="flex-end">            <Button variant="outlined" startIcon={reset.isPending ? <CircularProgress size={16} /> : <RestartAltRoundedIcon />} disabled={reset.isPending || save.isPending} onClick={() => { if (window.confirm("Reset all calling overrides to environment defaults?")) reset.mutate(); }}>Reset to .env defaults</Button>
            <Button type="submit" form="calling-settings-form" variant="contained" startIcon={save.isPending ? <CircularProgress size={16} color="inherit" /> : <SaveRoundedIcon />} disabled={save.isPending || reset.isPending}>Save settings</Button>
</Stack></Stack>}
    </> : <>
      <Stack spacing={{xs:1,sm:1.5}} sx={{ flex:{xs:"0 0 auto",md:"1 1 0"}, minHeight: 0, minWidth: 0, overflowY:{xs:"visible",md:"auto"}, overflowX:{xs:"visible",md:"hidden"}, overscrollBehaviorY: "contain", pr: 0.5, "& > *": { flexShrink: 0 }, "& > form > *": { flexShrink: 0 }, "& .MuiInputBase-root": { fontSize: 14 } }}>
              <Card><CardContent><Stack spacing={{xs:1,sm:2}}>
        <Typography variant="h6">Connection mode</Typography>
        <Typography variant="body2" color="text.secondary">Select the Athulya endpoint used for both schedule imports and attendance submissions. This does not change the Sarvam calling provider.</Typography>
        {mockPlatform.isError && <Alert severity="error">Could not load test server settings: {settingError(mockPlatform.error)}</Alert>}
        {updateMockPlatform.isError && <Alert severity="error">Could not update the test server: {settingError(updateMockPlatform.error)}</Alert>}
        {mockPlatform.isSuccess && !mockPlatform.data?.configured && <Alert severity="warning">The independent mock Athulya endpoint is not configured in this environment. It is available in Dev and QA, not Production.</Alert>}
        {mockPlatform.isSuccess && <Alert severity={mockPlatform.data?.enabled ? "warning" : "info"}>{mockPlatform.data?.enabled ? "Active endpoint: Mock Athulya. Sarvam still places real calls to permitted recipients." : mockPlatform.data?.liveAllowed === false ? "No active Athulya endpoint. Select Mock Athulya to begin QA testing." : "Active endpoint: Live Athulya. Imports and attendance posts use the saved live configuration."}</Alert>}
        <FormControl fullWidth>
          <InputLabel>Active Athulya endpoint</InputLabel>
          <Select label="Active Athulya endpoint" value={mockPlatform.data?.enabled ? "mock" : "default"} disabled={!mockPlatform.isSuccess || updateMockPlatform.isPending}
            onChange={(event) => {
              const enabled = event.target.value === "mock";
              if (enabled === mockPlatform.data?.enabled) return;
              if (window.confirm(enabled ? "Use the mock Athulya endpoint? Sarvam calls are still real. Switch only after reconciling pending imports, calls and attendance submissions." : "Leave mock mode? Reconcile pending mock imports, calls and attendance submissions first to avoid mixing data.")) updateMockPlatform.mutate(enabled);
            }}>
            <MenuItem value="default">{mockPlatform.data?.liveAllowed === false ? "Disconnected (QA)" : "Live Athulya API"}</MenuItem>
            <MenuItem value="mock" disabled={!mockPlatform.data?.configured}>Mock Athulya API</MenuItem>
          </Select>
        </FormControl>
        {mockPlatform.data?.configured && <TextField label="Configured mock API base URL" value={mockPlatform.data.mockApiBaseUrl || ""} slotProps={{ input: { readOnly: true } }} helperText="Provisioned for this environment; credentials are managed securely on the server." />}
        {mockPlatform.data?.enabled && <>
          <Typography variant="subtitle2">Mock API proxy URL</Typography>
          <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{window.location.origin}/api/call-service/test-platform</Typography>
          <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>GET /caremanager/clients · POST /check-in-out · GET /submissions</Typography>
          <Typography variant="caption" color="text.secondary">Send ATHULYA_MOCK_API_KEY in the x-api-key header. The app routes schedule syncs and attendance posts to the mock automatically while this switch is enabled.</Typography>
        </>}
      </Stack></CardContent></Card>

        {integration.isLoading && <CircularProgress size={24} />}
        {integration.isError && <Alert severity="error">Could not load Athulya settings: {settingError(integration.error)}</Alert>}
        {integration.data && <Stack component="form" id="athulya-settings-form" spacing={{xs:1,sm:1.5}} sx={{ flexShrink: 0, minWidth: 0 }} onSubmit={(event) => { event.preventDefault(); saveIntegration.mutate(integrationForm); }}>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Live connection</Typography>{mockPlatform.data?.liveAllowed === false && <Alert severity="info">Live Athulya is disabled in QA. Use the mock endpoint above.</Alert>}        <TextField label="Integration name" value={integrationForm.integrationName} onChange={(event) => setIntegrationForm({ ...integrationForm, integrationName: event.target.value })} />
        <TextField label="API Base URL" disabled={mockPlatform.data?.liveAllowed === false} value={integrationForm.apiBaseUrl} onChange={(event) => setIntegrationForm({ ...integrationForm, apiBaseUrl: event.target.value })} helperText="Saved live URL; ignored while mock testing is enabled. The schedule endpoint is appended automatically." />
        <TextField label="API key" disabled={mockPlatform.data?.liveAllowed === false} type="password" value={integrationForm.apiKey} onChange={(event) => setIntegrationForm({ ...integrationForm, apiKey: event.target.value })} placeholder={integration.data.keyConfigured ? integration.data.apiKeyMasked : "Enter Athulya API key"} helperText={integration.data.keyConfigured ? "A key is saved. Leave blank to keep it, or enter a new key to rotate it." : "Not configured"} />
        <FormControlLabel control={<Switch checked={integrationForm.enabled} disabled={mockPlatform.data?.liveAllowed === false} onChange={(_, enabled) => setIntegrationForm({ ...integrationForm, enabled, autoSyncEnabled: enabled && integrationForm.autoSyncEnabled })} />} label="Enable schedule integration" />
</Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Integration activity</Typography>        <Stack direction={{ xs: "column", sm: "row" }} spacing={{xs:1,sm:1.5}} alignItems={{ sm: "center" }}><Chip color={integration.data.enabled ? "success" : "default"} label={integration.data.enabled ? "Integration enabled" : "Integration disabled"} /><Typography variant="body2" color="text.secondary">Last successful schedule sync: {integration.data.lastSuccessfulScheduleSync ? formatAppDateTime(integration.data.lastSuccessfulScheduleSync) : "Never"}</Typography><Typography variant="body2" color="text.secondary">Last successful attendance submission: {integration.data.lastSuccessfulAttendanceSubmission ? formatAppDateTime(integration.data.lastSuccessfulAttendanceSubmission) : "No successful submission yet"}</Typography></Stack>
</Stack></CardContent></Card>
          <Card variant="outlined" sx={{ boxShadow: "none" }}><CardContent sx={{ p: { xs: 1, sm: 2 }, "&:last-child": { pb: { xs: 1, sm: 2 } } }}><Stack spacing={{xs:1,sm:1.75}}><Typography variant="subtitle1" fontWeight={750}>Automatic schedule sync</Typography>        <Typography fontWeight={650}>Automatic sync scope</Typography>
        <Grid container spacing={{xs:1,sm:1.5}}>
          <Grid size={{ xs: 12, sm: 6 }}><FormControl fullWidth><InputLabel>Sync schedules for</InputLabel><Select label="Sync schedules for" value={integrationForm.autoSyncScope} onChange={(event) => setIntegrationForm({ ...integrationForm, autoSyncScope: event.target.value as SyncScope, autoSyncScopeId: "" })}><MenuItem value="all">Everyone · all branches and care managers</MenuItem><MenuItem value="branch">One branch only</MenuItem><MenuItem value="care_manager">One care manager only</MenuItem></Select></FormControl></Grid>
          {integrationForm.autoSyncScope !== "all" && <Grid size={{ xs: 12, sm: 6 }}><TextField fullWidth label={integrationForm.autoSyncScope === "branch" ? "Branch ID" : "Care Manager ID"} value={integrationForm.autoSyncScopeId} onChange={(event) => setIntegrationForm({ ...integrationForm, autoSyncScopeId: event.target.value })} helperText="Only matching schedules will be requested; others are excluded." /></Grid>}
        </Grid>
        <FormControlLabel control={<Switch checked={integrationForm.autoSyncEnabled} disabled={(!integrationForm.enabled && !mockPlatform.data?.enabled) || (integrationForm.autoSyncScope !== "all" && !integrationForm.autoSyncScopeId.trim())} onChange={(_, autoSyncEnabled) => setIntegrationForm({ ...integrationForm, autoSyncEnabled })} />} label={<Box><Typography fontWeight={650}>Enable automatic sync</Typography><Typography variant="body2" color="text.secondary">Configured times: 12:00 AM and 12:00 PM ({integration.data.autoSyncTimeZone}). Infrastructure scheduler status is not verified here.</Typography></Box>} />
</Stack></CardContent></Card>
        </Stack>}
              <Card><CardContent><Stack spacing={{xs:1,sm:1.5}}>
        <Box><Typography variant="h6">Manually import schedules</Typography><Typography variant="body2" color="text.secondary">Choose a service date and import schedules now. The active route shown above determines whether this uses the mock server or live Athulya.</Typography></Box>
        <Stack direction={{ xs: "column", lg: "row" }} spacing={{xs:1,sm:1.5}} alignItems={{ lg: "center" }}>
          <TextField type="date" size="small" label="Service date" value={manualSyncDate} onChange={(event) => setManualSyncDate(event.target.value)} InputLabelProps={{ shrink: true }} inputProps={{ required: true }} sx={{ minWidth: { md: 190 } }} />
          <FormControl size="small" sx={{ minWidth: 190 }}><InputLabel id="manual-sync-scope-label">Import scope</InputLabel><Select labelId="manual-sync-scope-label" label="Import scope" value={manualSyncScope} onChange={(event) => { setManualSyncScope(event.target.value as SyncScope); setManualSyncScopeId(""); }}><MenuItem value="all">Everyone</MenuItem><MenuItem value="branch">One branch</MenuItem><MenuItem value="care_manager">One care manager</MenuItem></Select></FormControl>
          {manualSyncScope !== "all" && <TextField size="small" label={manualSyncScope === "branch" ? "Branch ID" : "Care Manager ID"} value={manualSyncScopeId} onChange={(event) => setManualSyncScopeId(event.target.value)} />}
          <Button variant="contained" startIcon={manualSync.isPending ? <CircularProgress size={16} color="inherit" /> : <SyncRoundedIcon />} disabled={manualSync.isPending || !manualSyncDate || (!integration.data?.enabled && !mockPlatform.data?.enabled) || (manualSyncScope !== "all" && !manualSyncScopeId.trim())} onClick={() => manualSync.mutate()}>{manualSync.isPending ? "Importing…" : "Sync schedules now"}</Button>
        </Stack>
        
        
        {!integration.data?.enabled && !mockPlatform.data?.enabled && <Typography variant="caption" color="text.secondary">Enable the live integration or test server before starting a manual import.</Typography>}
      </Stack></CardContent></Card>

      </Stack>
      {integration.data && <Stack spacing={1} sx={{ flexShrink: 0, borderTop: "1px solid", borderColor: "divider", bgcolor: "background.paper", p:{xs:1,md:1.5}, borderRadius: 1.5 }}>        
        
        
        
<Stack direction={{ xs: "column", sm: "row" }} spacing={1} justifyContent="flex-end">          <Button type="submit" form="athulya-settings-form" variant="contained" disabled={saveIntegration.isPending}>{saveIntegration.isPending ? "Saving…" : "Save configuration"}</Button>
          <Button variant="outlined" onClick={() => testIntegration.mutate({ apiBaseUrl: integrationForm.apiBaseUrl, apiKey: integrationForm.apiKey || undefined })} disabled={testIntegration.isPending || (!mockPlatform.data?.enabled && !integration.data.keyConfigured && !integrationForm.apiKey)}>{testIntegration.isPending ? "Testing…" : "Test connection"}</Button>
</Stack></Stack>}
    </>}
  </Stack>;
}
