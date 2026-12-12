import axios from "axios";

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "/api/call-service",
  timeout: 20_000,
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

export interface ServerClock {
  serverTime: string;
  databaseTime: string;
  timeZone: string;
  offsetMs: number;
  measuredAtClientMs: number;
}

export async function fetchServerClock(): Promise<ServerClock> {
  const requestStartedAt = Date.now();
  const response = await api.get<{ serverTime: string; databaseTime: string; timeZone: string }>("/server-time", {
    headers: { "Cache-Control": "no-cache" },
  });
  const responseReceivedAt = Date.now();
  const serverMs = new Date(response.data.databaseTime || response.data.serverTime).getTime();
  if (!Number.isFinite(serverMs)) throw new Error("The server returned an invalid clock timestamp.");
  const measuredAtClientMs = requestStartedAt + (responseReceivedAt - requestStartedAt) / 2;
  return {
    ...response.data,
    offsetMs: serverMs - measuredAtClientMs,
    measuredAtClientMs,
  };
}

export function serverNow(clock: ServerClock) {
  return new Date(Date.now() + clock.offsetMs);
}


api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) window.dispatchEvent(new Event("attendance:unauthorized"));
    return Promise.reject(error);
  },
);

export interface WebUser {
  id: string;
  email: string | null;
  phone?: string | null;
  displayName: string;
  role: "admin" | "care_manager";
  mustChangePassword?: boolean;
}

export interface CareManager {
  id: string;
  athulyaCareManagerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  active: boolean;
  userId: string | null;
  accountActive: boolean | null;
  createdAt: string | null;
  lastLogin: string | null;
}

export interface AthulyaIntegrationSettings {
  integrationName: string;
  apiBaseUrl: string;
  enabled: boolean;
  autoSyncEnabled: boolean;
  autoSyncEnabledAt: string | null;
  lastAutoSyncSlot: string | null;
  autoSyncTimeZone: string;
  autoSyncScope: "all" | "branch" | "care_manager";
  autoSyncScopeId: string;
  keyConfigured: boolean;
  apiKeyMasked: string;
  updatedAt: string | null;
  lastSuccessfulScheduleSync: string | null;
  lastSuccessfulAttendanceSubmission: string | null;
  attendanceSubmissionStatus: "ready" | "not_configured";
}

export interface AthulyaSyncRun {
  id: string;
  syncSource: "manual" | "automatic" | null;
  syncScope: "all" | "branch" | "care_manager" | null;
  syncScopeId: string | null;
  status: "running" | "succeeded" | "failed";
  fromDate: string | null;
  toDate: string | null;
  recordsReceived: number;
  recordsUpserted: number;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface AthulyaSchedule {
  id: string;
  athulyaScheduleId: string;
  athulyaSchedulePk: string;
  patient: { id: string; uhid: string; name: string };
  careManager: { id: string; name: string; phone: string };
  date: string | null;
  startTime: string | null;
  endTime: string | null;
  status: string;
  service: string;
  carePlan: string;
  branch: string;
  vendorCompany: string;
  scheduleEndDateInferred?: boolean;
  caregivers: Array<{ id: string; caregiverScheduleId?: string | null; name: string; phone: string; status: string; timing?: { rawStartTime: string | null; rawEndTime: string | null; source: "caregiver_schedule" | "patient_schedule" | "mixed" | "unassigned"; startSource?: "caregiver_schedule" | "patient_schedule"; endSource?: "caregiver_schedule" | "patient_schedule"; reason: string | null; startReason?: string | null; endReason?: string | null; scheduledStartAt: string | null; scheduledEndAt: string | null } }>;
  lastSyncedAt: string;
}

export interface AthulyaAttendanceSubmission {
  id: string;
  eventType: "check_in" | "check_out";
  eventAt: string;
  status: "pending" | "processing" | "synced" | "failed" | "retry_scheduled" | "awaiting_api_specification";
  retryCount: number;
  responseCode: number | null;
  errorMessage: string | null;
  externalReference: string | null;
  createdAt: string;
  scheduleId: string | null;
  patientId: string | null;
  patientName: string | null;
  caregiverName: string | null;
}

export async function fetchCareManagers() {
  const response = await api.get<CareManager[]>("/care-managers");
  return response.data;
}

export async function createCareManager(payload: { name: string; email: string; phone: string; athulyaCareManagerId: string; password: string }) {
  const response = await api.post<CareManager>("/care-managers", payload);
  return response.data;
}

export async function updateCareManager(id: string, payload: { name: string; email: string; phone: string; athulyaCareManagerId: string }) {
  const response = await api.put<{ success: boolean }>(`/care-managers/${encodeURIComponent(id)}`, payload);
  return response.data;
}

export async function setCareManagerActive(id: string, active: boolean) {
  const response = await api.patch<{ success: boolean; active: boolean }>(`/care-managers/${encodeURIComponent(id)}`, { active });
  return response.data;
}

export async function resetCareManagerPassword(id: string, password: string) {
  const response = await api.post<{ success: boolean; sessionsRevoked: boolean }>(`/care-managers/${encodeURIComponent(id)}/reset-password`, { password });
  return response.data;
}

export async function provisionCareManagerAccount(id: string, password: string) {
  const response = await api.post<{ success: boolean; loginPhone: string; active: boolean; mustChangePassword: boolean }>(
    `/care-managers/${encodeURIComponent(id)}/provision`, { password },
  );
  return response.data;
}

export interface MockPlatformServerSettings { enabled: boolean; configured: boolean; liveAllowed?: boolean; mockApiBaseUrl?: string | null; activeMode?: "mock" | "live" | "disabled"; }

export async function fetchMockPlatformServerSettings() {
  const response = await api.get<MockPlatformServerSettings>("/settings/mock-platform-server");
  return response.data;
}

export async function setMockPlatformServerEnabled(enabled: boolean) {
  const response = await api.put<MockPlatformServerSettings>("/settings/mock-platform-server", { enabled });
  return response.data;
}

export interface MockAthulyaSchedule {
  schedule_id: string;
  schedule_pk: string;
  schedule_date: string;
  start_time: string;
  end_time: string;
  client_name: string;
  patient_id: string;
  patient_uhid: string;
  patient_address: string;
  care_manager_id: string;
  care_manager_name: string;
  care_manager_phone: string;
  service_name: string;
  branch: string;
  schedule_status: string;
  caregiver_schedule_status: string;
  caregiver_ids: string;
  caregiver_names: string;
  caregiver_phones: string;
  vendor_company: string;
}

export async function fetchMockAthulyaSchedules() {
  const response = await api.get<{ total: number; data: MockAthulyaSchedule[] }>("/mock-schedules");
  return response.data;
}

export async function createMockAthulyaSchedule(payload: Partial<MockAthulyaSchedule>) {
  const response = await api.post<{ status: string; data: MockAthulyaSchedule }>("/mock-schedules", payload);
  return response.data;
}

export async function updateMockAthulyaSchedule(id: string, payload: Partial<MockAthulyaSchedule>) {
  const response = await api.put<{ status: string; data: MockAthulyaSchedule }>(`/mock-schedules/${encodeURIComponent(id)}`, payload);
  return response.data;
}

export async function deleteMockAthulyaSchedule(id: string) {
  const response = await api.delete<{ status: string }>(`/mock-schedules/${encodeURIComponent(id)}`);
  return response.data;
}

export async function fetchAthulyaIntegration() {
  const response = await api.get<AthulyaIntegrationSettings>("/integrations/athulya");
  return response.data;
}

export async function saveAthulyaIntegration(payload: { integrationName: string; apiBaseUrl: string; apiKey?: string; enabled: boolean; autoSyncEnabled: boolean }) {
  const response = await api.put<AthulyaIntegrationSettings>("/integrations/athulya", payload);
  return response.data;
}

export async function testAthulyaIntegration(payload: { apiKey?: string; apiBaseUrl?: string } = {}) {
  const response = await api.post<{ connected: boolean; scheduleDate: string; recordsReceived: number }>("/integrations/athulya/test", payload);
  return response.data;
}

export async function startAthulyaSync(payload: { scheduleDate: string; careManagerId?: string; branchId?: string; clientId?: string }) {
  const response = await api.post<{ runId: string; status: string; scheduleDate: string }>("/integrations/athulya/sync", payload);
  return response.data;
}

export async function fetchAthulyaSyncRuns() {
  const response = await api.get<AthulyaSyncRun[]>("/integrations/athulya/sync-status");
  return response.data;
}


export interface AttendanceClosure {
  eventType: string;
  sourceStatus: string | null;
  closedAt: string;
  completionBeforeScheduledEnd?: boolean;
}

export interface ScheduledAthulyaCallItem {
  sessionStatus?: string;
  closure?: AttendanceClosure | null;
  sessionId: string;
  taskId: string;
  assignmentId: string;
  schedulePk: string;
  scheduleDate?: string;
  caregiverId: string;
  caregiverName: string;
  patientName: string;
  stage: "check_in" | "check_out";
  taskStatus: string;
  scheduledAt: string;
  deliveryStatus: string;
  nextCallAt: string | null;
  queueJobId: string | null;
  queueJobStatus: "queued" | "running" | null;
  queueRunAt: string | null;
  queuedAttemptNumber: number | null;
  activeCallStatus: string | null;
  activeAttemptNumber: number | null;
  activeStartedAt: string | null;
  attemptCount: number;
  latestAttemptNumber: number | null;
  latestAttemptStatus: string | null;
  latestAllowlistRejected?: boolean;
  recoveredCheckoutRetry?: boolean;
}

export async function fetchScheduledAthulyaCalls(date: string) {
  const response = await api.get<{ date: string; timeZone: string; items: ScheduledAthulyaCallItem[] }>("/scheduled-calls", { params: { date } });
  return response.data;
}

export async function retryAttendanceTasksNow(taskIds: string[]) {
  const uniqueTaskIds = [...new Set(taskIds)];
  if (!uniqueTaskIds.length) throw new Error("Select at least one call to retry.");
  const enqueued: Array<{ taskId: string; stage: string; attemptId: string; jobId: string | null }> = [];
  for (let offset = 0; offset < uniqueTaskIds.length; offset += 8) {
    const taskIdsBatch = uniqueTaskIds.slice(offset, offset + 8);
    try {
      const response = await api.post<{ enqueued: typeof enqueued }>("/attendance-tasks/retry", {
        taskIds: taskIdsBatch,
        confirmedTaskIds: taskIdsBatch,
      });
      enqueued.push(...response.data.enqueued);
    } catch (error) {
      const detail = axios.isAxiosError(error) ? error.response?.data?.error || error.message : error instanceof Error ? error.message : "Request failed";
      throw new Error(enqueued.length ? `Started ${enqueued.length} calls before the next batch failed: ${detail}` : detail);
    }
  }
  return { enqueued };
}

export async function retryClosedDutyVerification(taskId:string,scheduledAt:string) {
  try {
    const response=await api.post<{enqueued:Array<{taskId:string;stage:string;attemptId:string;jobId:string|null}>}>("/attendance-tasks/retry",{
      taskIds:[taskId],confirmedTaskIds:[taskId],manualVerification:{confirmed:true,scheduledAt}
    });
    return response.data;
  }catch(error){
    const data=axios.isAxiosError(error)?error.response?.data:null;
    throw new Error(data?.tasks?.[0]?.reason?.replaceAll("_"," ") || data?.error || (error instanceof Error?error.message:"Could not queue verification."));
  }
}

export async function retryUnqueuedAthulyaCall(source: {scheduleId:string;caregiverId:string;stage:"check_in"|"check_out";scheduledAt:string}) {
  try {
    const response=await api.post<{enqueued:Array<{taskId:string;stage:string;attemptId:string;jobId:string|null}>}>("/attendance-tasks/retry",{source,confirmedSource:true});
    return response.data;
  } catch(error) {
    throw new Error(axios.isAxiosError(error)?error.response?.data?.error||error.message:error instanceof Error?error.message:"Could not queue this call.");
  }
}

export async function fetchAthulyaSchedules(params: { fromDate?: string; toDate?: string; limit?: number; offset?: number } = {}) {
  const response = await api.get<AthulyaSchedule[]>("/integrations/athulya/schedules", { params });
  return response.data;
}

export async function fetchAthulyaAttendanceSubmissions(params: { eventType?: string; status?: string; fromDate?: string; toDate?: string; caregiverId?: string; patientId?: string; limit?: number } = {}) {
  const response = await api.get<AthulyaAttendanceSubmission[]>("/integrations/athulya/attendance-submissions", { params });
  return response.data;
}

const authApi = axios.create({
  baseURL: "/api/auth",
  timeout: 20_000,
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

export async function signIn(identifier: string, password: string) {
  const response = await authApi.post<{ user: WebUser }>("/login", { identifier, password });
  return response.data;
}

export async function changePassword(currentPassword: string, newPassword: string) {
  const response = await authApi.post<{ user: WebUser }>("/change-password", { currentPassword, newPassword });
  return response.data;
}

export async function fetchCurrentUser() {
  const response = await authApi.get<{ user: WebUser }>("/me");
  return response.data;
}

export async function signOut() {
  const response = await authApi.post<{ success: boolean }>("/logout");
  return response.data;
}

export interface ServiceApiKey {
  id: string;
  organizationId: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}


export interface AttendanceStageStatus {
  taskId?: string | null;
  deliveryStatus?: string;
  status: string;
  flag: "not_answered" | "unresolved" | null;
  reportedAt: string | null;
  scheduledAt?: string | null;
  nextCallAt?: string | null;
  nextCallReason?: string | null;
  nextAttemptNumber?: number;
  careManagerNextAttemptNumber?: number;
  careManagerAttemptNumber?: number;
  careManagerMaxAttempts?: number;
}

export interface AssignmentStatus {
  sessionId: string;
  assignmentId: string;
  sessionStatus: string;
  timeZone?: string;
  checkIn: AttendanceStageStatus;
  checkOut: AttendanceStageStatus;
  backendDeliveryStatus: string;
}

export interface SessionCallAttempt {
  manualVerification?: { scheduledAt: string; historicalScheduledAt: string | null };
  id: string;
  stage: "check_in" | "check_out";
  callTargetRole: "employee" | "patient" | "care_manager";
  attemptNumber: number;
  status: string;
  scheduledAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  outcome: Record<string, unknown> | null;
  failure: { stage: string; code: string; retryable: boolean; attempts: number | null } | null;
  recordingAvailable: boolean;
  recordingUrl: string | null;
}

export interface SessionTranscript {
  id: string;
  callAttemptId: string;
  language: string;
  text: string;
  extraction: Record<string, unknown> | null;
  createdAt: string;
}

export interface SessionAuditLog {
  eventType: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface SessionArtifacts {
  session: { id: string; assignmentId: string; sessionStatus: string };
  tasks: Array<{ id: string; stage: "check_in" | "check_out"; status: string; scheduledAt: string; deliveryStatus: string }>;
  callAttempts: SessionCallAttempt[];
  transcripts: SessionTranscript[];
  logs: SessionAuditLog[];
}

export interface AssignmentPayload {
  assignmentId: string;
  fromNumber?: string;
  language: string;
  scheduledStartAt: string;
  scheduledEndAt: string;
  metadata?: { timeZone?: string; [key: string]: unknown };
  employee: { id: string; name: string; companyName?: string; phoneNumber: string; address?: string };
  patient: { id: string; name: string; address: string; phoneNumber?: string };
}

export interface AttendanceRecord {
  athulyaSchedulePk?: string;
  athulyaScheduleDate?: string;
  sessionId: string;
  assignmentId: string;
  scheduleVersion: string;
  language: string;
  employee: { id: string | null; name: string; companyName?: string; phoneMasked: string | null };
  patient: { id: string | null; name: string };
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  checkIn: { status: string; reportedAt: string | null; nextCallAt: string | null; nextCallReason?: string | null; careManagerNextAttemptNumber?: number; careManagerAttemptNumber?: number; careManagerMaxAttempts?: number };
  checkOut: { status: string; reportedAt: string | null; nextCallAt: string | null; careManagerAttemptNumber?: number; careManagerMaxAttempts?: number };
  stageReasons: { checkIn: string | null; checkOut: string | null };
  stageReportedFutureTimes?: { checkIn: string | null; checkOut: string | null };
  sessionStatus: string;
  closure?: AttendanceClosure | null;
  backendDeliveryStatus: string;
  callAttemptCount: number;
  checkInAttemptCount: number;
  checkOutAttemptCount: number;
  checkInCareManagerAttemptCount: number;
  checkOutCareManagerAttemptCount: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CallingSettings {
  defaultFromNumber: string;
  unansweredCallEscalation: "platform_notification" | "call_care_manager";
  lateScheduleGraceMinutes: number;
  retry: {
    maxConsecutiveNoAnswer: number;
    initialMinutes: number;
    multiplier: number;
    maxMinutes: number;
  };
  providerLimits: {
    maxConcurrentCalls: number;
    maxCallsPerSecond: number;
    maxConcurrentDispatches: number;
    providerMaxConcurrentCalls: number;
    infrastructureMaxConcurrentCalls: number;
    providerMaxCallsPerSecond: number;
    infrastructureMaxCallsPerSecond: number;
    infrastructureMaxConcurrentDispatches: number;
    activeCalls: number;
    activeDispatches: number;
    source: "settings" | "environment";
  };
  webhookSecretConfigured: boolean;
  webhookSecretEnvironmentConfigured: boolean;
  webhookSecretSource: "settings" | "environment" | "missing";
  chiefvoiceApiKeyConfigured: boolean;
  chiefvoiceApiKeyEnvironmentConfigured: boolean;
  chiefvoiceApiKeySource: "settings" | "environment" | "missing";
  sarvamApiKeyConfigured: boolean;
  sarvamApiKeyEnvironmentConfigured: boolean;
  sarvamApiKeySource: "settings" | "environment" | "missing";
  sarvam: { orgId: string; workspaceId: string; appId: string; appVersion: string; connectionId: string; agentPhoneNumber: string };
  sarvamSource: Record<"orgId" | "workspaceId" | "appId" | "appVersion" | "connectionId" | "agentPhoneNumber", "settings" | "environment" | "missing">;
  source: { defaultFromNumber: "settings" | "environment"; lateScheduleGraceMinutes: "settings" | "environment"; retry: "settings" | "environment" };
}

export type CallingSettingsUpdate = Omit<CallingSettings, "source" | "webhookSecretConfigured" | "webhookSecretEnvironmentConfigured" | "webhookSecretSource" | "chiefvoiceApiKeyConfigured" | "chiefvoiceApiKeyEnvironmentConfigured" | "chiefvoiceApiKeySource" | "sarvamApiKeyConfigured" | "sarvamApiKeyEnvironmentConfigured" | "sarvamApiKeySource" | "sarvamSource">
  & { chiefvoiceWebhookSecret?: string; clearChiefVoiceWebhookSecret?: boolean; chiefvoiceApiKey?: string; clearChiefVoiceApiKey?: boolean; sarvamApiKey?: string; clearSarvamApiKey?: boolean };

export interface CareManagerNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  referenceType: string;
  referenceId: string;
  createdAt: string;
  readAt: string | null;
}

export async function fetchCareManagerNotifications() {
  const response = await api.get<CareManagerNotification[]>("/care-manager/notifications");
  return response.data;
}

export async function markCareManagerNotificationRead(id: string) {
  const response = await api.post(`/care-manager/notifications/${encodeURIComponent(id)}/read`);
  return response.data;
}

export interface OperationsSummary {
  scheduledToday: number;
  checkInsConfirmed: number;
  checkOutsConfirmed: number;
  checkInsPending: number;
  checkOutsPending: number;
  exceptions: number;
  completedSchedules: number;
  callsToday: number;
  activeCalls: number;
  completedCalls: number;
  averageDurationSeconds: number;
  callsWaiting: number;
  maxConcurrentCalls: number;
  careManagers: number;
  caregivers: number;
  patients: number;
}

export interface CreateStaffPayload {
  id: string;
  name: string;
  companyName?: string;
  phoneNumber: string;
  address: string;
  language: string;
}

export interface CreatePatientPayload {
  id: string;
  name: string;
  phoneNumber?: string;
  address: string;
  language: string;
  careCategory?: string;
  hub?: string;
}

export interface StaffRecord {
  id: string;
  name: string;
  companyName: string;
  branch?: string;
  phoneNumber: string | null;
  phoneMasked: string | null;
  address: string;
  language: string;
  patientName: string;
  patientId: string | null;
  dutyStatus: string;
  assignmentId: string;
  sessionId: string;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
}

export interface PatientRecord {
  id: string;
  name: string;
  patientUhid?: string;
  branch?: string;
  phoneNumber: string | null;
  address: string;
  language: string;
  assignedStaff: string;
  employeeId: string | null;
  careCategory: string;
  hub: string;
  locationVerification: string;
  status: string;
}

export interface SupervisionItem {
  id: string;
  sessionId: string;
  assignmentId: string;
  employee: { id: string | null; name: string; phoneMasked: string | null };
  patient: { id: string | null; name: string };
  stage: "check_in" | "check_out";
  status: string;
  severity: string;
  reason: string;
  reportedTime?: string | null;
  callAttemptCount: number;
  scheduledAt: string;
  updatedAt: string;
}

export interface CallCenterData {
  activeCalls: Array<{
    attemptId: string; callId: string | null; sessionId: string; assignmentId: string;
    stage: string; status: string; attemptNumber: number; callTargetRole: "employee" | "patient" | "care_manager";
    employee: { id: string | null; name: string }; patient: { id: string | null; name: string };
    language: string; startedAt: string;
  }>;
  retryQueue: Array<{
    jobId: string; sessionId: string; assignmentId: string; stage: string; callTargetRole: "employee" | "patient" | "care_manager";
    attemptNumber: number; runAt: string; language: string;
    employee: { id: string | null; name: string }; patient: { name: string };
  }>;
  maxConcurrentCalls: number;
}

export async function fetchAssignmentStatus(sessionId: string) {
  const response = await api.get<AssignmentStatus>(`/assignments/${sessionId}/status`);
  return response.data;
}

export async function fetchSessionArtifacts(sessionId: string) {
  const response = await api.get<SessionArtifacts>(`/assignments/${sessionId}/artifacts`);
  return response.data;
}

export async function submitAttendanceReviewDecision(sessionId: string, decision: {
  action: "approve" | "cancel";
  stage: "check_in" | "check_out";
  actualAt?: string;
}) {
  const response = await api.post(`/assignments/${encodeURIComponent(sessionId)}/review-decision`, decision);
  return response.data;
}

export async function fetchCallRecording(sessionId: string, attemptId: string) {
  const response = await api.get<Blob>(`/assignments/${sessionId}/recordings/${attemptId}`, { responseType: "blob" });
  return response.data;
}

export async function fetchCallingSettings() {
  const response = await api.get<CallingSettings>("/settings/calling");
  return response.data;
}

export async function saveCallingSettings(settings: CallingSettingsUpdate) {
  const response = await api.put<CallingSettings>("/settings/calling", settings);
  return response.data;
}

export async function resetCallingSettings() {
  const response = await api.post<CallingSettings>("/settings/calling/reset");
  return response.data;
}

export type IntegrationDeliveryStatus="pending"|"processing"|"synced"|"failed"|"retry_scheduled"|"awaiting_api_specification";
export type IntegrationDeliverySummary=Record<IntegrationDeliveryStatus|"total",number>;
export interface IntegrationMonitorLive {
  athulya:{enabled:boolean;keyConfigured:boolean;autoSyncEnabled:boolean;mockEnabled:boolean;lastSuccessfulSync:string|null};
  syncRuns:{id:string;status:"running"|"succeeded"|"failed";startedAt:string;completedAt:string|null;recordsReceived:number;recordsUpserted:number;syncSource:string|null;syncScope:string|null}[];
  provider:{configured:boolean;lastRecordedStatus:string|null;placementFailures24h:number;needsReconciliation:number};
  delivery:{lastSuccessfulDelivery:string|null;failedBacklog:number;retryBacklog:number};
}
export interface IntegrationDeliveryRecord {
  id:string;eventType:string;eventAt:string;status:IntegrationDeliveryStatus;attemptCount:number;responseCode:number|null;nextAttemptAt:string|null;updatedAt:string;scheduleId:string|null;patientName:string|null;caregiverId:string|null;
}
export async function fetchIntegrationMonitorLive() {
 return (await api.get<IntegrationMonitorLive>("/dashboard/integration-monitoring/live")).data;
}
export async function fetchIntegrationDelivery(date:string) {
 return (await api.get<IntegrationDeliverySummary>("/dashboard/integration-monitoring/delivery",{params:{date}})).data;
}
export async function fetchIntegrationDeliveryRecords(params:{date:string;status:IntegrationDeliveryStatus|"all";page:number;limit:number}) {
 return (await api.get<{items:IntegrationDeliveryRecord[];total:number}>("/dashboard/integration-monitoring/delivery/records",{params})).data;
}

export interface PerformanceAnalytics {
 languages:{language:string;total:number;answered:number;no_answer:number;failed:number}[];
 retries:{cohort:"first"|"retry"|"manager"|"other";total:number;answered:number;stages:number}[];
}
export async function fetchPerformanceAnalytics(date:string) {
 return (await api.get<PerformanceAnalytics>("/dashboard/performance-analytics",{params:{date}})).data;
}

export type CallAnalyticsOutcome = "all" | "answered" | "no_answer" | "failed" | "other" | "duration";
export interface CallAnalytics {
  summary: {total:number;answered:number;no_answer:number;failed:number;other:number;duration_samples:number;average_duration:number|null};
  hourly: {hour:number;total:number;answered:number;no_answer:number;failed:number;other:number}[];
  dispatch: {measured:number;on_time:number;average_delay:number|null};
}
export interface CallAnalyticsAttempt {
  id:string;created_at:string;scheduled_at:string;answered_at:string|null;duration_seconds:number|null;status:string;stage:string;attempt_number:number;provider:string;call_target_role:string;assignment_id:string;caregiver:string;patient:string;hour:number;outcome:Exclude<CallAnalyticsOutcome,"all"|"duration">;
}
export interface LiveCallQueue {
  queue:{upcoming:number;due:number;overdue:number;pending_dispatch:number;unverified:number;retries:number;active:number;reconciliation:number};
  capacity:{activeCalls:number;maxConcurrentCalls:number;activeDispatches:number;maxConcurrentDispatches:number};
}
export async function fetchCallAnalytics(date:string) {
  return (await api.get<CallAnalytics>("/dashboard/call-analytics",{params:{date}})).data;
}
export async function fetchCallAnalyticsAttempts(params:{date:string;outcome:CallAnalyticsOutcome;hour?:number;page:number;limit:number}) {
  return (await api.get<{items:CallAnalyticsAttempt[];total:number}>("/dashboard/call-analytics/attempts",{params})).data;
}
export async function fetchLiveCallQueue() {
  return (await api.get<LiveCallQueue>("/dashboard/live-call-queue")).data;
}

export async function fetchOperationsSummary() {
  const response = await api.get<OperationsSummary>("/dashboard/summary");
  return response.data;
}

export async function fetchAttendance(params: { search?: string; status?: string; limit?: number; offset?: number; fromDate?: string; toDate?: string; dateMode?: "stage" | "overlap" } = {}) {
  const response = await api.get<AttendanceRecord[]>("/assignments", { params });
  return response.data;
}

export async function fetchAttendanceCount(params: { fromDate?: string; toDate?: string } = {}) {
  const response = await api.get<{ total: number }>("/assignments/count", { params });
  return response.data.total;
}

export async function createStaff(payload: CreateStaffPayload) {
  const response = await api.post<StaffRecord>("/staff", payload);
  return response.data;
}

export async function updateStaff(id: string, payload: CreateStaffPayload) {
  const response = await api.put<StaffRecord>(`/staff/${encodeURIComponent(id)}`, payload);
  return response.data;
}

export async function fetchStaff(params: { search?: string; status?: string; limit?: number } = {}) {
  const response = await api.get<StaffRecord[]>("/staff", { params });
  return response.data;
}

export async function createPatient(payload: CreatePatientPayload) {
  const response = await api.post<PatientRecord>("/patients", payload);
  return response.data;
}

export async function updatePatient(id: string, payload: CreatePatientPayload) {
  const response = await api.put<PatientRecord>(`/patients/${encodeURIComponent(id)}`, payload);
  return response.data;
}

export async function fetchPatients(params: { search?: string; status?: string; limit?: number } = {}) {
  const response = await api.get<PatientRecord[]>("/patients", { params });
  return response.data;
}

export async function fetchSupervisionQueue(params: { search?: string; severity?: string; limit?: number } = {}) {
  const response = await api.get<SupervisionItem[]>("/supervision-queue", { params });
  return response.data;
}

export async function fetchAttendanceLedger(params: { search?: string; limit?: number } = {}) {
  const response = await api.get<AttendanceRecord[]>("/attendance/ledger", { params });
  return response.data;
}

export async function fetchCallCenterData() {
  const response = await api.get<CallCenterData>("/call-center");
  return response.data;
}

export interface EmployeeScheduleOverlap {
  overlap: boolean;
  conflict: { assignmentId: string; patientName: string; scheduledStartAt: string; scheduledEndAt: string } | null;
}

export async function fetchEmployeeScheduleOverlap(params: {
  employeeId: string;
  startAt: string;
  endAt: string;
  assignmentId?: string;
}) {
  const response = await api.get<EmployeeScheduleOverlap>("/assignments/overlap", { params });
  return response.data;
}

export async function createAssignment(payload: AssignmentPayload) {
  const response = await api.post<{
    sessionId: string;
    status: string;
    queued: string[];
    tasks: {
      checkIn: { taskId: string | null; scheduledAt: string };
      checkOut: { taskId: string | null; scheduledAt: string };
    };
  }>("/assignments", payload);
  return response.data;
}

export async function createServiceApiKey(label: string) {
  const response = await api.post<ServiceApiKey & { apiKey: string }>("/api-keys", { label });
  return response.data;
}

export async function fetchServiceApiKeys() {
  const response = await api.get<ServiceApiKey[]>("/api-keys");
  return response.data;
}

export async function revokeServiceApiKey(id: string) {
  const response = await api.delete<{ success: boolean }>(`/api-keys/${id}`);
  return response.data;
}

