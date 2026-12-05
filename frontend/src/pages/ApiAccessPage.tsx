import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Box, Button, Card, Chip, CircularProgress, Grid, IconButton, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from "@mui/material";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import ApiRoundedIcon from "@mui/icons-material/ApiRounded";
import ShieldRoundedIcon from "@mui/icons-material/ShieldRounded";
import SyncAltRoundedIcon from "@mui/icons-material/SyncAltRounded";
import { AxiosError } from "axios";
import { createServiceApiKey, fetchServiceApiKeys, revokeServiceApiKey, type ServiceApiKey } from "../api/client";
import { PageHeader, SectionCard, OperationsTable } from "../components/OperationsUI";
import { formatAppDateTime } from "../utils/dateTime";

const example = [
  "curl -X POST https://calls.elvoryx.in/api/call-service/assignments \\",
  "  -H \"X-API-Key: <YOUR_API_KEY>\" \\",
  "  -H \"Content-Type: application/json\" \\",
  "  -d '{",
  '    "assignmentId": "SHIFT-2026-001",',
  '    "language": "ta",',
  '    "scheduledStartAt": "2026-11-10T08:00:00+05:30",',
  '    "scheduledEndAt": "2026-11-10T20:00:00+05:30",',
  '    "employee": { "id": "STAFF-1001", "name": "Employee name", "companyName": "Care vendor", "phoneNumber": "+919876543210" },',
  '    "patient": { "id": "PATIENT-2001", "name": "Patient name", "address": "Client service address" }',
  "  }'",
].join("\n");
const sessionArtifactsExample = [
  "curl -X GET https://calls.elvoryx.in/api/call-service/assignments/<SESSION_ID>/artifacts \\",
  "  -H \"X-API-Key: <YOUR_API_KEY>\"",
].join("\n");
const recordingExample = [
  "curl -L https://calls.elvoryx.in/api/call-service/assignments/<SESSION_ID>/recordings/<ATTEMPT_ID> \\",
  "  -H \"X-API-Key: <YOUR_API_KEY>\" \\",
  "  --output call-recording.wav",
].join("\n");
const completionPayloadExample = [
  "{",
  '  "eventType": "check_in",',
  '  "task": { "id": "<TASK_ID>", "stage": "check_in", "status": "confirmed", "scheduledAt": "2026-11-10T08:00:00Z" },',
  '  "assignment": { "id": "<ASSIGNMENT_SESSION_ID>", "assignmentId": "SHIFT-2026-001" },',
  '  "callAttempt": { "id": "<ATTEMPT_ID>", "stage": "check_in", "status": "completed", "durationSeconds": 42 },',
  '  "transcript": { "callAttemptId": "<ATTEMPT_ID>", "language": "ta", "text": "...", "extraction": { "employeeIntent": "arrived" } }',
  "}",
].join("\n");
const callbackEnvironment = [
  "ATTENDANCE_BACKEND_URL=https://platform.example.com/api/attendance/call-completed",
  "ATTENDANCE_BACKEND_TOKEN=replace-with-platform-bearer-token",
  "ATTENDANCE_BACKEND_TIMEOUT_MS=15000",
].join("\n");
const date = (value: string) => formatAppDateTime(value);

function errorText(error: unknown) {
  return error instanceof AxiosError ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed";
}

export function ApiAccessPage({ section = "docs" }: { section?: "settings" | "docs" }) {
  const [label, setLabel] = useState("Athulya platform integration");
  const [revealedKey, setRevealedKey] = useState("");
  const keys = useQuery({
    queryKey: ["service-api-keys"],
    queryFn: () => fetchServiceApiKeys(),
    enabled: section === "settings",
    retry: false,
  });
  const createMutation = useMutation({
    mutationFn: (keyLabel: string) => createServiceApiKey(keyLabel),
    onSuccess: async (created) => {
      setRevealedKey(created.apiKey);
      await keys.refetch();
    },
  });
  const revokeMutation = useMutation({
    mutationFn: (id: string) => revokeServiceApiKey(id),
    onSuccess: () => keys.refetch(),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!label.trim()) return;
    createMutation.mutate(label.trim());
  };
  const copy = (value: string) => navigator.clipboard?.writeText(value);

  return <Stack spacing={2.5}>
    {section === "docs" && <PageHeader eyebrow="PLATFORM INTEGRATION" title="API documentation" description="Integrate assignment scheduling, session results, recordings, transcripts, and completion callbacks." />}
    {section === "docs" && <Card variant="outlined" sx={{ overflow: "hidden", borderColor: "#dce7e3", background: "linear-gradient(115deg, #102d35 0%, #174b4e 58%, #23645e 100%)", color: "#fff" }}>
      <Grid container alignItems="stretch">
        <Grid size={{ xs: 12, lg: 7 }} sx={{ p: { xs: 2.25, sm: 3.25 } }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.25 }}><ApiRoundedIcon sx={{ color: "#93d8bd" }} /><Typography variant="overline" sx={{ letterSpacing: ".12em", color: "#b8d8ce", fontWeight: 700 }}>Developer quick start</Typography></Stack>
          <Typography variant="h5" fontWeight={750}>Connect your platform to attendance operations</Typography>
          <Typography variant="body2" sx={{ color: "rgba(255,255,255,.76)", mt: .75, maxWidth: 610 }}>Create assignments from your backend, track check-in and check-out independently, then receive confirmed events through a retry-safe callback.</Typography>
          <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }} sx={{ mt: 2.25 }}>
            <Paper variant="outlined" sx={{ px: 1.5, py: .85, flex: 1, minWidth: 0, bgcolor: "rgba(7,25,30,.42)", color: "#e5fff3", borderColor: "rgba(255,255,255,.18)" }}><Typography variant="caption" sx={{ color: "#b8d8ce", display: "block" }}>BASE URL</Typography><Box component="code" sx={{ fontSize: 13, overflowWrap: "anywhere" }}>https://calls.elvoryx.in/api/call-service</Box></Paper>
            <Button variant="contained" onClick={() => copy("https://calls.elvoryx.in/api/call-service")} startIcon={<ContentCopyRoundedIcon />} sx={{ bgcolor: "#bcebd5", color: "#153b36", whiteSpace: "nowrap", "&:hover": { bgcolor: "#d0f4e2" } }}>Copy base URL</Button>
          </Stack>
        </Grid>
        <Grid size={{ xs: 12, lg: 5 }} sx={{ p: { xs: 2.25, sm: 3.25 }, bgcolor: "rgba(255,255,255,.055)", borderLeft: { lg: "1px solid rgba(255,255,255,.14)" } }}>
          <Stack spacing={1.35} sx={{ height: "100%", justifyContent: "center" }}>
            <Stack direction="row" spacing={1.25} alignItems="center"><ShieldRoundedIcon sx={{ color: "#93d8bd" }} /><Box><Typography variant="body2" fontWeight={700}>Server-side bearer key</Typography><Typography variant="caption" sx={{ color: "rgba(255,255,255,.72)" }}>Keep credentials out of browser and mobile code.</Typography></Box></Stack>
            <Stack direction="row" spacing={1.25} alignItems="center"><SyncAltRoundedIcon sx={{ color: "#93d8bd" }} /><Box><Typography variant="body2" fontWeight={700}>Independent attendance stages</Typography><Typography variant="caption" sx={{ color: "rgba(255,255,255,.72)" }}>Check-in and check-out each track their own status and retries.</Typography></Box></Stack>
            <Stack direction="row" spacing={1.25} alignItems="center"><KeyRoundedIcon sx={{ color: "#93d8bd" }} /><Box><Typography variant="body2" fontWeight={700}>Idempotent callbacks</Typography><Typography variant="caption" sx={{ color: "rgba(255,255,255,.72)" }}>Use the callback key to safely deduplicate delivery.</Typography></Box></Stack>
          </Stack>
        </Grid>
      </Grid>
    </Card>}
    {section === "settings" && <>
    <SectionCard title="API endpoint" subtitle="Production integration endpoint from the API documentation.">
      <Stack direction={{ xs: "column", sm: "row" }} spacing={1} alignItems={{ sm: "center" }}>
        <Box component="code" sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontSize: 13 }}>https://calls.elvoryx.in/api/call-service</Box>
        <Button size="small" variant="outlined" startIcon={<ContentCopyRoundedIcon />} onClick={() => copy("https://calls.elvoryx.in/api/call-service")}>Copy base URL</Button>
        <Button size="small" href="/api-access">API documentation</Button>
      </Stack>
    </SectionCard>
    <Typography variant="caption" color="text.secondary">Service API keys are for server-side integrations, not browser sign-in. New keys are shown once; store them securely.</Typography>

    <Grid container spacing={2}>
      <Grid size={{ xs: 12 }}>
        <SectionCard title="Create a service API key" subtitle="Use a generated key from your platform server to call the integration API.">
          <Stack component="form" onSubmit={submit} spacing={1.5}>
            <TextField fullWidth size="small" label="Key label" value={label} onChange={(event) => setLabel(event.target.value)} />
            <Button type="submit" variant="contained" startIcon={createMutation.isPending ? <CircularProgress size={16} color="inherit" /> : <KeyRoundedIcon />} disabled={!label.trim() || createMutation.isPending}>Create API key</Button>
            {createMutation.isError && <Alert severity="error">{errorText(createMutation.error)}</Alert>}
          </Stack>
          {revealedKey && <Alert severity="success" sx={{ mt: 2 }} action={<IconButton aria-label="Copy API key" onClick={() => copy(revealedKey)}><ContentCopyRoundedIcon /></IconButton>}>
            <Typography variant="body2" fontWeight={700}>New key (shown once)</Typography>
            <Box component="code" sx={{ display: "block", mt: .7, overflowWrap: "anywhere" }}>{revealedKey}</Box>
            <Button size="small" sx={{ mt: 1 }} onClick={() => setRevealedKey("")}>Hide key</Button>
          </Alert>}
        </SectionCard>
      </Grid>

      <Grid size={{ xs: 12 }}>
        <SectionCard title="Issued keys" subtitle="Only labels, prefixes, and use timestamps are retained after key creation.">
          {keys.isLoading ? <CircularProgress size={22} /> : keys.data?.length ? <OperationsTable sx={{ overflowX: "auto" }}><Table size="small" sx={{ minWidth: 640 }} aria-label="Issued service API keys">
            <TableHead><TableRow>{["Key label", "Prefix", "Created", "Last used", "Status", "Action"].map((label) => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
            <TableBody>{keys.data.map((key: ServiceApiKey) => <TableRow key={key.id} hover>
              <TableCell><Typography variant="body2" fontWeight={700}>{key.label}</Typography></TableCell>
              <TableCell>{key.prefix}…</TableCell>
              <TableCell>{date(key.createdAt)}</TableCell>
              <TableCell>{key.lastUsedAt ? date(key.lastUsedAt) : "Not used yet"}</TableCell>
              <TableCell><Chip size="small" variant="outlined" color={key.revokedAt ? "default" : "success"} label={key.revokedAt ? "Revoked" : "Active"} /></TableCell>
              <TableCell>{!key.revokedAt && <Button color="error" size="small" startIcon={<DeleteOutlineRoundedIcon />} onClick={() => { if (window.confirm("Revoke this API key? Applications using it will lose access.")) revokeMutation.mutate(key.id); }} disabled={revokeMutation.isPending}>Revoke</Button>}</TableCell>
            </TableRow>)}</TableBody>
          </Table></OperationsTable> : <Typography variant="body2" color="text.secondary">{keys.isError ? "Could not load API keys: " + errorText(keys.error) : "No API keys have been created yet."}</Typography>}
        </SectionCard>
      </Grid>
    </Grid>
    </>}

    {section === "docs" && <>
    <SectionCard title="Browse the guide" subtitle="Jump to a topic. Examples include request paths, authentication, and workflow notes.">
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        {[
          ["#auth", "Authentication"], ["#directory", "Staff & patients"],
          ["#assignments", "Assignments"], ["#session-data", "Session data"],
          ["#callbacks", "Completion callback"], ["#errors", "Errors & retries"],
        ].map(([href, label], index) => <Button key={href} size="small" variant="outlined" href={href} sx={{ borderRadius: 2, bgcolor: index === 0 ? "#f1f7f4" : "transparent", borderColor: "#dce7e3", color: "text.primary", "&:hover": { bgcolor: "#f1f7f4", borderColor: "#b9d4c8" } }}>{String(index + 1).padStart(2, "0")} · {label}</Button>)}
      </Stack>
    </SectionCard>

    <Box id="auth" sx={{ scrollMarginTop: 100 }}>
    <SectionCard title="1. Authentication and base URL" subtitle="Use the service API key from your server. Keep it out of browser and mobile application code.">
      <Stack spacing={1.25}>
        <Typography variant="body2">Base URL: <Box component="code">https://calls.elvoryx.in/api/call-service</Box></Typography>
        <Typography variant="body2">Send <Box component="code">X-API-Key: &lt;YOUR_API_KEY&gt;</Box> and <Box component="code">Content-Type: application/json</Box> on API requests. Create and revoke keys from the signed-in app under Settings → API configuration; the full key is shown once.</Typography>
        <Typography variant="caption" color="text.secondary">All records and recordings are scoped to the organization that owns the API key. Provider callbacks use their own request validation instead of this bearer key.</Typography>
      </Stack>
    </SectionCard>
    </Box>

    <Box id="directory" sx={{ scrollMarginTop: 100 }}>
    <SectionCard title="Save staff and patient profiles" subtitle="Create directory records before scheduling assignments. Newly saved people appear in the New assignment dropdowns.">
      <Stack spacing={1.5}>
        <Typography variant="body2">Both endpoints require <Box component="code">X-API-Key: &lt;API_KEY&gt;</Box> and <Box component="code">Content-Type: application/json</Box>.</Typography>
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, lg: 6 }}>
            <Typography variant="subtitle2" fontWeight={700}>Save staff</Typography>
            <Typography variant="body2" sx={{ mt: .5 }}>Endpoints: <Box component="code">POST /api/call-service/staff</Box> to create and <Box component="code">PUT /api/call-service/staff/&#123;STAFF_ID&#125;</Box> to update.</Typography>
            <Paper variant="outlined" sx={{ mt: 1, p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}><Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.6 }}>{'{ "id": "STAFF-1001", "name": "Employee name", "companyName": "Care vendor", "phoneNumber": "+919876543210", "address": "Employee address", "language": "ta" }'}</Box></Paper>
          </Grid>
          <Grid size={{ xs: 12, lg: 6 }}>
            <Typography variant="subtitle2" fontWeight={700}>Save patient</Typography>
            <Typography variant="body2" sx={{ mt: .5 }}>Endpoints: <Box component="code">POST /api/call-service/patients</Box> to create and <Box component="code">PUT /api/call-service/patients/&#123;PATIENT_ID&#125;</Box> to update.</Typography>
            <Paper variant="outlined" sx={{ mt: 1, p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}><Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.6 }}>{'{ "id": "PATIENT-2001", "name": "Patient name", "phoneNumber": "+919876543210", "address": "Client service address", "language": "en", "careCategory": "Home care", "hub": "Chennai" }'}</Box></Paper>
          </Grid>
        </Grid>
        <Typography variant="caption" color="text.secondary">Staff IDs and patient IDs must be unique within the organization. Indian phone numbers may be entered as 10 digits (9876543210), with the country code 91 (919876543210), or +91 (+919876543210); the service validates and normalizes them to +91 followed by 10 digits. Patient phone number is optional. Supported languages are English, Tamil, Malayalam, and Telugu.</Typography>
      </Stack>
    </SectionCard>
    </Box>

    <Box id="assignments" sx={{ scrollMarginTop: 100 }}>
    <SectionCard title="Create an assignment from your platform" subtitle="POST a duty assignment. The service creates separate check-in and check-out tasks and retries each asynchronously.">
      <Stack spacing={1.5}>
        <Typography variant="body2">Endpoint: <Box component="code">POST /api/call-service/assignments</Box></Typography>
        <Typography variant="body2">Headers: <Box component="code">X-API-Key: &lt;API_KEY&gt;</Box> and <Box component="code">Content-Type: application/json</Box>.</Typography>
        <Paper variant="outlined" sx={{ position: "relative", p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}>
          <IconButton size="small" aria-label="Copy API example" onClick={() => copy(example)} sx={{ position: "absolute", right: 8, top: 8, zIndex: 1 }}><ContentCopyRoundedIcon fontSize="small" /></IconButton>
          <Box component="pre" sx={{ m: 0, pr: 5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, lineHeight: 1.6 }}>{example}</Box>
        </Paper>
        <Typography variant="body2">Accepted response: <Box component="code">202</Box> with an assignment reference, separate <Box component="code">tasks.checkIn.taskId</Box> and <Box component="code">tasks.checkOut.taskId</Box>, and their scheduled times. Read each independently at <Box component="code">GET /api/call-service/attendance-tasks/&#123;TASK_ID&#125;</Box>. Staff and patient records are created from the assignment details.</Typography>
        <Typography variant="caption" color="text.secondary">Times must include a timezone. Replace example IDs and phone numbers with your platform data. Store API keys in your backend secret manager and never put them in mobile or browser code.</Typography>
      </Stack>
    </SectionCard>
    <SectionCard title="Check staff schedule overlap" subtitle="Check a staff member's existing duties before sending an assignment. Assignment creation performs this validation again atomically.">
      <Stack spacing={1.25}>
        <Typography variant="body2"><Box component="code">GET /api/call-service/assignments/overlap?employeeId=STAFF-1001&amp;startAt=2026-11-10T08:00:00%2B05:30&amp;endAt=2026-11-10T10:00:00%2B05:30</Box></Typography>
        <Typography variant="body2">Response: <Box component="code">&#123; "overlap": false, "conflict": null &#125;</Box>. Times are compared as timezone-aware instants; send ISO 8601 timestamps with <Box component="code">Z</Box> or an explicit offset.</Typography>
      </Stack>
    </SectionCard>
    </Box>

    <Box id="session-data" sx={{ scrollMarginTop: 100 }}>
    <Grid container spacing={2}>
      <Grid size={{ xs: 12 }}>
        <SectionCard title="Read assignment status" subtitle="Poll this endpoint for a combined overview of the independent attendance tasks.">
          <Stack spacing={1.25}>
            <Typography variant="body2">Endpoint: <Box component="code">GET /api/call-service/assignments/&#123;SESSION_ID&#125;/status</Box></Typography>
            <Paper variant="outlined" sx={{ p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}><Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.6 }}>{`{
  "sessionId": "<SESSION_ID>",
  "sessionStatus": "in_progress",
  "checkIn": { "taskId": "<CHECK_IN_TASK_ID>", "status": "confirmed", "reportedAt": "2026-11-10T02:35:00.000Z", "deliveryStatus": "delivered" },
  "checkOut": { "taskId": "<CHECK_OUT_TASK_ID>", "status": "scheduled", "reportedAt": null, "deliveryStatus": "pending" },
  "backendDeliveryStatus": "pending"
}`}</Box></Paper>
            <Typography variant="caption" color="text.secondary">Check-in and check-out are separate task records with independent retries, call history, assignment context, and delivery status. Each confirmed event is sent immediately; the assignment summary is complete when both stages are confirmed.</Typography>
          </Stack>
        </SectionCard>
      </Grid>
      <Grid size={{ xs: 12 }}>
        <SectionCard title="Read one attendance task" subtitle="Use a check-in or check-out task ID to retrieve only that task's state and call attempts.">
          <Stack spacing={1.25}>
            <Typography variant="body2">Endpoint: <Box component="code">GET /api/call-service/attendance-tasks/&#123;TASK_ID&#125;</Box></Typography>
            <Typography variant="body2">The response includes the task stage, its scheduled/reported time, retry attempts, and independent platform delivery status. Check-in and check-out can be tracked without waiting for the other task.</Typography>
          </Stack>
        </SectionCard>
      </Grid>
      <Grid size={{ xs: 12, lg: 6 }}>
        <SectionCard title="Retrieve a session transcript and logs" subtitle="Use the session ID returned when creating an assignment. The response includes both attendance stages, call attempts, transcripts, extracted outcomes, and audit events.">
          <Stack spacing={1.5}>
            <Typography variant="body2">Endpoint: <Box component="code">GET /api/call-service/assignments/&#123;SESSION_ID&#125;/artifacts</Box></Typography>
            <Typography variant="body2">Authentication: <Box component="code">X-API-Key: &lt;API_KEY&gt;</Box>. The service API key must belong to the session organization.</Typography>
            <Paper variant="outlined" sx={{ position: "relative", p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}>
              <IconButton size="small" aria-label="Copy session artifacts example" onClick={() => copy(sessionArtifactsExample)} sx={{ position: "absolute", right: 8, top: 8, zIndex: 1 }}><ContentCopyRoundedIcon fontSize="small" /></IconButton>
              <Box component="pre" sx={{ m: 0, pr: 5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, lineHeight: 1.6 }}>{sessionArtifactsExample}</Box>
            </Paper>
            <Typography variant="caption" color="text.secondary">The response contains <Box component="code">session</Box>, <Box component="code">callAttempts</Box>, <Box component="code">transcripts</Box>, and <Box component="code">logs</Box>. Recording URLs are returned only for recordings already stored in the private GCS bucket.</Typography>
          </Stack>
        </SectionCard>
      </Grid>
      <Grid size={{ xs: 12, lg: 6 }}>
        <SectionCard title="Download a call recording" subtitle="Recordings are streamed from private storage through the authenticated service API.">
          <Stack spacing={1.5}>
            <Typography variant="body2">Endpoint: <Box component="code">GET /api/call-service/assignments/&#123;SESSION_ID&#125;/recordings/&#123;ATTEMPT_ID&#125;</Box></Typography>
            <Typography variant="body2">Authentication: <Box component="code">X-API-Key: &lt;API_KEY&gt;</Box>. The attempt must belong to the requested session.</Typography>
            <Paper variant="outlined" sx={{ position: "relative", p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}>
              <IconButton size="small" aria-label="Copy recording download example" onClick={() => copy(recordingExample)} sx={{ position: "absolute", right: 8, top: 8, zIndex: 1 }}><ContentCopyRoundedIcon fontSize="small" /></IconButton>
              <Box component="pre" sx={{ m: 0, pr: 5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, lineHeight: 1.6 }}>{recordingExample}</Box>
            </Paper>
            <Typography variant="caption" color="text.secondary">Use the recording URL from the artifacts response. A 404 means the recording is not available yet or the attempt does not belong to that session.</Typography>
          </Stack>
        </SectionCard>
      </Grid>
    </Grid>
    </Box>

    <Box id="callbacks" sx={{ scrollMarginTop: 100 }}>
    <SectionCard title="Send confirmed attendance events to your platform" subtitle="Configure your platform's receiving POST endpoint in the service VM environment.">
      <Stack spacing={1.5}>
        <Typography variant="body2">The service sends a separate POST as soon as each check-in or check-out task is confirmed. It does not wait for the other task. Each event includes its task, assignment reference, confirming call attempt, and transcript.</Typography>
        <Paper variant="outlined" sx={{ p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}>
          <Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, lineHeight: 1.6 }}>{callbackEnvironment}</Box>
        </Paper>
        <Typography variant="body2">The request uses <Box component="code">Content-Type: application/json</Box>, <Box component="code">Authorization: Bearer &lt;ATTENDANCE_BACKEND_TOKEN&gt;</Box>, and a stage-specific <Box component="code">Idempotency-Key</Box> so a retry cannot duplicate the same check-in or check-out event. The token header is omitted if no token is configured; set it in production.</Typography>
        <Paper variant="outlined" sx={{ p: 1.5, bgcolor: "#f7f9fc", overflow: "auto" }}>
          <Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 12, lineHeight: 1.6 }}>{completionPayloadExample}</Box>
        </Paper>
        <Typography variant="body2">If the receiver returns a non-2xx response or times out, the durable worker retries that event. Check each stage's <Box component="code">deliveryStatus</Box> using <Box component="code">GET /api/call-service/assignments/&#123;SESSION_ID&#125;/status</Box>.</Typography>
        <Typography variant="caption" color="text.secondary">The receiver should persist the idempotency key and return a 2xx response for duplicate requests without applying attendance twice. Recordings are retrieved separately using the task artifacts and recording endpoints above.</Typography>
      </Stack>
    </SectionCard>
    </Box>

    <Box id="errors" sx={{ scrollMarginTop: 100 }}>
    <SectionCard title="Errors, retries and idempotency" subtitle="Use the HTTP response and durable session status to decide what your integration should do next.">
      <Stack spacing={1}>
        <Typography variant="body2"><Box component="code">202</Box> means an assignment was accepted and queued. <Box component="code">400</Box> means required fields or values are invalid; <Box component="code">401</Box> means the bearer key is missing, invalid or revoked; <Box component="code">404</Box> means the resource is unavailable in this organization; <Box component="code">409</Box> indicates a duplicate or schedule conflict; <Box component="code">5xx</Box> is a service failure.</Typography>
        <Typography variant="body2">Assignment IDs should be stable and unique per duty. When receiving completion callbacks, deduplicate on the <Box component="code">Idempotency-Key</Box>; callback delivery is retried after timeouts or non-2xx responses.</Typography>
        <Typography variant="caption" color="text.secondary">Call scheduling, retries, transcription and completion delivery run asynchronously. Use the status and artifacts endpoints to retrieve the latest outcome rather than treating the initial 202 response as completion.</Typography>
      </Stack>
    </SectionCard>
    </Box>
    </>}
  </Stack>;
}
