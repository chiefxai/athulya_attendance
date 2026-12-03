"use strict";

// Implement these methods with the host platform's existing DB repository.
// Every lookup and write must include organizationId except provider webhook
// lookup, which must resolve providerCallId to exactly one tenant-owned call.
const repositoryMethods = Object.freeze([
  "findWebUserByLogin(identifier)",
  "getWebUserById(userId)",
  "updateWebUserPassword(userId, passwordSalt, passwordHash, currentTokenHash)",
  "provisionCareManagerAccounts(input)",
  "updateCallByProviderId(event)",
  "findEmployeeScheduleOverlap(query)",
  "assertEmployeeScheduleAvailable(assignment, client)",
  "createAttendanceSession(assignment)",
  "getAttendanceSession(sessionId)",
  "getAttendanceStageTask(taskId)",
  "inspectAttendanceTaskRetries(organizationId, taskIds, client)",
  "createAttendanceTaskRetry(input)",
  "listAttendanceSessions(organizationId, filters)",
  "countAttendanceSessions(organizationId, filters)",
  "getOperationsSummary(organizationId)",
  "createStaffDirectoryRecord(organizationId, staff)",
  "getActiveStaffDirectoryRecord(organizationId, externalId)",
  "createPatientDirectoryRecord(organizationId, patient)",
  "getActivePatientDirectoryRecord(organizationId, externalId)",
  "updateStaffDirectoryRecord(organizationId, staff)",
  "updatePatientDirectoryRecord(organizationId, patient)",
  "listStaffDirectory(organizationId, filters)",
  "listPatientDirectory(organizationId, filters)",
  "listSupervisionQueue(organizationId, filters)",
  "listAttendanceLedger(organizationId, filters)",
  "getCallCenterData(organizationId)",
  "getOrganizationCallSettings(organizationId)",
  "saveOrganizationCallSettings(organizationId, settings)",
  "notifyCareManagerForPatient(notification)",
  "listPendingCareManagerEscalations(limit)",
  "listCareManagerNotifications(organizationId, userId, limit)",
  "markCareManagerNotificationRead(organizationId, userId, notificationId)",
  "createCareManagerUser(input)",
  "listCareManagers(organizationId)",
  "updateCareManager(organizationId, id, details)",
  "setCareManagerActive(organizationId, id, active)",
  "resetCareManagerPassword(organizationId, id, passwordSalt, passwordHash)",
  "getMockPlatformServerSettings(organizationId)",
  "setMockPlatformServerEnabled(organizationId, enabled, updatedBy)",
  "getAthulyaIntegration(organizationId)",
  "saveAthulyaIntegration(organizationId, settings)",
  "listAutoSyncAthulyaIntegrations()",
  "enqueueScheduledAthulyaSync(input)",
  "createAthulyaSyncRun(organizationId, options)",
  "finishAthulyaSyncRun(runId, result)",
  "upsertAthulyaSchedules(organizationId, records)",
  "listAthulyaSchedules(organizationId, filters)",
  "listScheduledAthulyaCallItems(organizationId, filters)",
  "listAthulyaSyncRuns(organizationId, limit)",
  "listAthulyaAttendanceSubmissions(organizationId, filters)",
  "getAthulyaAttendanceSubmissionForEvent(sessionId, stage)",
  "startAthulyaAttendanceSubmission(submissionId)",
  "finishAthulyaAttendanceSubmission(submissionId, result)",
  "failAthulyaAttendanceSubmission(submissionId, result)",
  "isAttendanceSessionVisibleToCareManager(organizationId, sessionId, careManagerExternalId)",
  "createCallAttempt(attempt)",
  "getCallAttempt(callAttemptId)",
  "getCallAttemptByProviderCallId(provider, providerCallId)",
  "markCallPlacing(callAttemptId)",
  "attachProviderCallId(callAttemptId, providerCallId, response)",
  "markCallPlacementFailed(callAttemptId, reason)",
  "releaseRejectedCallPlacementReservations(options)",
  "claimCallStream(callAttemptId)",
  "endCallStream(callAttemptId)",
  "setStageStatus(sessionId, stage, status, context)",
  "cancelAttendanceSession(organizationId, sessionId, eventData)",
  "setRecordingObjectKey(callAttemptId, objectKey, contentType)",
  "saveTranscript(transcript)",
  "getTranscriptForCall(callAttemptId)",
  "saveCallOutcome(callAttemptId, outcome)",
  "nextAttemptNumber(sessionId, stage, callTargetRole)",
  "markSessionCompleted(sessionId)",
  "markSessionException(sessionId)",
  "buildBackendAttendancePayload(sessionId, stage, callAttemptId)",
  "markBackendDelivered(sessionId, stage, response)",
]);

function assertRepository(repository) {
  const missing = repositoryMethods.filter((signature) => {
    const method = signature.slice(0, signature.indexOf("("));
    return typeof repository?.[method] !== "function";
  });
  if (missing.length) throw new Error(`Call-service repository is missing: ${missing.join(", ")}`);
  return repository;
}

module.exports = { repositoryMethods, assertRepository };

