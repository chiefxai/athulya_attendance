"use strict";

const crypto = require("node:crypto");
const { PostgresJobQueue } = require("./postgres-queue");
const { normalizeIndianMobile } = require("../../domain/attendance/phone-number");
const callAnalytics = require("./call-analytics");
const integrationMonitoring = require("./integration-monitoring");
const { retryCountForStage } = require("../../domain/attendance/retry-policy");
const { sourceRecords, resolveCaregiverTiming, resolveNoCaregiverTiming, localDateInTimeZone, resolveAttendanceCallerId, resolveAthulyaConnection } = require("../integrations/athulya-platform");

function json(value) { return typeof value === "string" ? JSON.parse(value) : value; }
const isoOrNull = value => value == null ? null : new Date(value).toISOString();
const sameTimestamp = (a,b) => a == null || b == null ? a == null && b == null : new Date(a).getTime()===new Date(b).getTime();
// This exact legacy error was written before invoking the provider. A missing
// provider ID alone is NOT proof that placement did not happen.
const LEGACY_ALLOWLIST_ERROR = "Recipient is not allowlisted for Dev mock-call testing";
function confirmedLegacyAllowlistFailure(attempt) {
  return attempt?.status === "placement_failed" && !attempt.provider_call_id &&
    attempt.answered_at == null && attempt.ended_at == null &&
    json(attempt.raw_provider_event)?.error === LEGACY_ALLOWLIST_ERROR;
}
const SARVAM_CALL_CONTEXT_FIELDS = new Set([
  "language", "expected_staff_name", "scheduled_check_in_at", "scheduled_check_out_at",
  "attempt_number", "call_target_role", "consecutive_no_answer", "callback_requested_at",
  "call_purpose",
  "care_manager_name", "care_manager_callback", "message", "escalation_message",
  "attendance_stage", "current_local_time", "time_zone",
  "expected_patient_name", "expected_patient_address",
]);
function safeSarvamCallContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value).filter(([key]) => SARVAM_CALL_CONTEXT_FIELDS.has(key)));
}
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// A completed parent record is not proof of an individual overnight checkout.
// Match the existing caregiver duty and unambiguous overnight timings, not
// the outcome (or reported arrival time) of the independent check-in stage.
// Recovery separately requires a started duty, future untouched checkout,
// no ambiguous dispatch history, and no explicit cancellation.
function overnightCheckoutMatches(session, item, caregiver) {
  if (!caregiver ||
      !["completed","complete"].includes(String(item.source?.schedule_status || "").trim().toLowerCase()) ||
      ["cancelled","canceled"].includes(String(caregiver.status || "").trim().toLowerCase())) return false;
  const timing = resolveCaregiverTiming(item, caregiver);
  const start = Date.parse(timing.scheduledStartAt), end = Date.parse(timing.scheduledEndAt);
  const employee = json(session.employee) || {}, patient = json(session.patient) || {};
  const phone = normalizeIndianMobile(caregiver.phone);
  // Patient-level times are safe only when the resolver identifies one
  // unambiguous caregiver. Unlike a caregiver-specific revision, inherited
  // timing must match both stored stage times.
  const eligibleTiming = timing.source === "caregiver_schedule"
    ? Boolean(caregiver.caregiverScheduleId)
    : timing.source === "patient_schedule" && sameTimestamp(session.scheduled_end_at,timing.scheduledEndAt);
  return eligibleTiming && Number.isFinite(start) && Number.isFinite(end) &&
    end > start && localDateInTimeZone(new Date(start)) !== localDateInTimeZone(new Date(end)) &&
    sameTimestamp(session.scheduled_start_at, timing.scheduledStartAt) &&
    String(employee.id || "") === String(caregiver.id) && Boolean(phone) &&
    phone === normalizeIndianMobile(employee.phoneNumber) &&
    String(patient.id || "") !== "" && String(patient.id) === String(item.source?.patient_id || "").trim();
}

function authorizedOvernightCheckout(session, item, caregiver) {
  if (!overnightCheckoutMatches(session,item,caregiver)) return false;
  const marker = json(session.active_context)?.overnightCheckoutRecovery;
  const timing = resolveCaregiverTiming(item,caregiver);
  return marker?.source === "premature_completion" &&
    String(marker.caregiverScheduleId || "") === String(caregiver.caregiverScheduleId || "") &&
    sameTimestamp(marker.startAt,timing.scheduledStartAt) &&
    sameTimestamp(marker.endAt,timing.scheduledEndAt) &&
    sameTimestamp(session.scheduled_end_at,timing.scheduledEndAt);
}

class PostgresRepository {
  constructor(pool) {
    if (!pool?.query || !pool?.connect) throw new Error("A PostgreSQL pool is required");
    this.pool = pool;
  }

  async findWebUserByLogin(identifier) {
    const digits = String(identifier || "").replace(/\D/g, "");
    const phoneCandidates = digits.length === 12 && digits.startsWith("91")
      ? [digits, digits.slice(2)]
      : digits.length === 10 ? [`91${digits}`, digits] : [digits, ""];
    const { rows } = await this.pool.query(
      `SELECT DISTINCT u.id,u.organization_id,u.email,u.display_name,u.password_salt,u.password_hash,u.active,u.role,
         u.must_change_password,cm.phone
       FROM web_users u
       LEFT JOIN athulya_care_managers cm ON cm.app_user_id=u.id AND cm.organization_id=u.organization_id
       WHERE (lower(COALESCE(u.email,''))=lower($1)
          OR (u.role='care_manager' AND regexp_replace(COALESCE(cm.phone,''),'[^0-9]','','g') IN ($2,$3)))
         AND (u.role<>'care_manager' OR cm.active=TRUE)
       LIMIT 2`,
      [identifier, phoneCandidates[0], phoneCandidates[1]],
    );
    if (rows.length !== 1) return null;
    const row = rows[0];
    return row ? {
      id: row.id,
      organizationId: row.organization_id,
      email: row.email,
      displayName: row.display_name,
      passwordSalt: row.password_salt,
      passwordHash: row.password_hash,
      active: row.active,
      role: row.role || "admin",
      phone: row.phone || null,
      mustChangePassword: row.must_change_password === true,
    } : null;
  }

  async getWebUserById(id) {
    const { rows } = await this.pool.query(
      `SELECT u.id,u.organization_id,u.email,u.display_name,u.password_salt,u.password_hash,u.active,u.role,u.must_change_password,
         (SELECT cm.phone FROM athulya_care_managers cm WHERE cm.app_user_id=u.id AND cm.organization_id=u.organization_id LIMIT 1) AS phone
       FROM web_users u WHERE u.id=$1 LIMIT 1`, [id],
    );
    const row = rows[0];
    return row ? {
      id: row.id, organizationId: row.organization_id, email: row.email,
      displayName: row.display_name, passwordSalt: row.password_salt,
      passwordHash: row.password_hash, active: row.active, role: row.role || "admin",
      phone: row.phone || null,
      mustChangePassword: row.must_change_password === true,
    } : null;
  }

  async updateWebUserPassword(id, passwordSalt, passwordHash, currentTokenHash) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        `UPDATE web_users SET password_salt=$2,password_hash=$3,must_change_password=FALSE,updated_at=NOW()
         WHERE id=$1 AND active=TRUE`, [id, passwordSalt, passwordHash],
      );
      if (!rowCount) { await client.query("ROLLBACK"); return false; }
      await client.query(
        `UPDATE web_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL AND token_hash<>$2`,
        [id, currentTokenHash],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async createWebUser({ organizationId, email, displayName, passwordSalt, passwordHash }) {
    const { rows } = await this.pool.query(
      `INSERT INTO web_users (organization_id,email,display_name,password_salt,password_hash)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id,organization_id,email,display_name,active,created_at`,
      [organizationId, email, displayName, passwordSalt, passwordHash],
    );
    return rows[0];
  }

  async provisionCareManagerAccounts({ organizationId, managers }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const created = [];
      for (const manager of managers) {
        const existing = await client.query(
          `SELECT id,app_user_id FROM athulya_care_managers
           WHERE organization_id=$1 AND athulya_care_manager_id=$2 FOR UPDATE`,
          [organizationId, manager.athulyaId],
        );
        const normalizedPhone = manager.phone.replace(/\D/g, "");
        const localPhone = normalizedPhone.startsWith("91") ? normalizedPhone.slice(2) : normalizedPhone;
        const reusedPhone = await client.query(
          `SELECT athulya_care_manager_id FROM athulya_care_managers
           WHERE organization_id=$1 AND athulya_care_manager_id<>$2 AND app_user_id IS NOT NULL
             AND regexp_replace(COALESCE(phone,''),'[^0-9]','','g') IN ($3,$4)
           LIMIT 1`,
          [organizationId, manager.athulyaId, normalizedPhone, localPhone],
        );
        if (reusedPhone.rows[0]) throw new Error(`The phone number for Care Manager ID ${manager.athulyaId} is already used by another account.`);
        if (existing.rows[0]?.app_user_id) {
          throw new Error(`Care Manager ID ${manager.athulyaId} is already linked to an application account.`);
        }
        const user = await client.query(
          `INSERT INTO web_users (organization_id,email,display_name,password_salt,password_hash,role,must_change_password,active)
           VALUES ($1,NULL,$2,$3,$4,'care_manager',TRUE,FALSE)
           RETURNING id,display_name,role`,
          [organizationId, manager.name, manager.passwordSalt, manager.passwordHash],
        );
        if (existing.rows[0]) {
          await client.query(
            `UPDATE athulya_care_managers SET app_user_id=$3,name=$4,phone=$5,active=FALSE,updated_at=NOW()
             WHERE organization_id=$1 AND athulya_care_manager_id=$2`,
            [organizationId, manager.athulyaId, user.rows[0].id, manager.name, manager.phone],
          );
        } else {
          await client.query(
            `INSERT INTO athulya_care_managers (organization_id,athulya_care_manager_id,app_user_id,name,phone,active)
             VALUES ($1,$2,$3,$4,$5,FALSE)`,
            [organizationId, manager.athulyaId, user.rows[0].id, manager.name, manager.phone],
          );
        }
        created.push({ id: user.rows[0].id, name: manager.name, athulyaId: manager.athulyaId, phone: manager.phone });
      }
      await client.query("COMMIT");
      return created;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async createCareManagerUser({ organizationId, email, displayName, passwordSalt, passwordHash, athulyaId, phone = null }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO web_users (organization_id,email,display_name,password_salt,password_hash,role,must_change_password,active)
         VALUES ($1,$2,$3,$4,$5,'care_manager',TRUE,FALSE)
         RETURNING id,organization_id,email,display_name,active,role,created_at`,
        [organizationId, email, displayName, passwordSalt, passwordHash],
      );
      const user = rows[0];
      const linked = await client.query(
        `INSERT INTO athulya_care_managers (organization_id,athulya_care_manager_id,app_user_id,name,email,phone)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (organization_id,athulya_care_manager_id) DO UPDATE SET
           app_user_id=EXCLUDED.app_user_id,name=EXCLUDED.name,email=EXCLUDED.email,phone=EXCLUDED.phone,active=FALSE,updated_at=NOW()
         WHERE athulya_care_managers.app_user_id IS NULL
         RETURNING id`,
        [organizationId, athulyaId, user.id, displayName, email, phone],
      );
      if (!linked.rowCount) throw new Error("This Athulya Care Manager ID is already linked to an application account.");
      await client.query("COMMIT");
      return user;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async listCareManagers(organizationId) {
    const { rows } = await this.pool.query(
      `SELECT cm.id,cm.athulya_care_manager_id AS "athulyaCareManagerId",cm.name,cm.email,cm.phone,
        cm.active,u.id AS "userId",u.active AS "accountActive",u.created_at AS "createdAt",
        MAX(s.last_used_at) AS "lastLogin"
       FROM athulya_care_managers cm LEFT JOIN web_users u ON u.id=cm.app_user_id
       LEFT JOIN web_sessions s ON s.user_id=u.id AND s.revoked_at IS NULL
       WHERE cm.organization_id=$1 GROUP BY cm.id,u.id ORDER BY lower(cm.name)`, [organizationId],
    );
    return rows.map((row) => ({ ...row, lastLogin: row.lastLogin || null }));
  }

  async updateCareManager(organizationId, id, { name, email, phone, athulyaId }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `UPDATE athulya_care_managers cm SET athulya_care_manager_id=$3,name=$4,email=$5,phone=$6,updated_at=NOW()
         WHERE cm.organization_id=$1 AND cm.id=$2 RETURNING cm.app_user_id`,
        [organizationId,id,athulyaId,name,email,phone || null],
      );
      if (!rows[0]) { await client.query("ROLLBACK"); return false; }
      if (rows[0].app_user_id) await client.query(
        `UPDATE web_users SET email=$2,display_name=$3,updated_at=NOW() WHERE id=$1`, [rows[0].app_user_id,email,name],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async setCareManagerActive(organizationId, id, active) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT app_user_id FROM athulya_care_managers WHERE organization_id=$1 AND id=$2 FOR UPDATE`,
        [organizationId, id],
      );
      if (!rows.length) { await client.query("ROLLBACK"); return false; }
      if (active && !rows[0].app_user_id) {
        const error = new Error("This Care Manager has no server-provisioned login account yet.");
        error.status = 409;
        throw error;
      }
      await client.query(
        `UPDATE athulya_care_managers SET active=$3,updated_at=NOW() WHERE organization_id=$1 AND id=$2`,
        [organizationId, id, active],
      );
      if (rows[0].app_user_id) {
        await client.query("UPDATE web_users SET active=$2,updated_at=NOW() WHERE id=$1", [rows[0].app_user_id, active]);
        if (!active) await client.query("UPDATE web_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL", [rows[0].app_user_id]);
      }
      await client.query("COMMIT");
      return true;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async resetCareManagerPassword(organizationId, id, passwordSalt, passwordHash) {
    const { rows } = await this.pool.query(
      `UPDATE web_users u SET password_salt=$3,password_hash=$4,must_change_password=TRUE,updated_at=NOW()
       FROM athulya_care_managers cm WHERE cm.app_user_id=u.id AND cm.organization_id=$1 AND cm.id=$2
       RETURNING u.id`, [organizationId, id, passwordSalt, passwordHash],
    );
    if (rows[0]) await this.pool.query("UPDATE web_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL", [rows[0].id]);
    return Boolean(rows[0]);
  }

  async getMockPlatformServerSettings(organizationId) {
    const { rows } = await this.pool.query(
      'SELECT enabled,updated_at AS "updatedAt" FROM mock_platform_server_settings WHERE organization_id=$1',
      [organizationId],
    );
    return rows[0] || { enabled: false, updatedAt: null };
  }

  async setMockPlatformServerEnabled(organizationId, enabled, updatedBy = null) {
    const { rows } = await this.pool.query(
      `INSERT INTO mock_platform_server_settings (organization_id,enabled,updated_by)
       VALUES ($1,$2,$3) ON CONFLICT (organization_id) DO UPDATE
       SET enabled=EXCLUDED.enabled,updated_by=EXCLUDED.updated_by,updated_at=NOW()
       RETURNING enabled,updated_at AS "updatedAt"`,
      [organizationId, enabled, updatedBy],
    );
    return rows[0];
  }

  async getAthulyaIntegration(organizationId) {
    const { rows } = await this.pool.query(
      `SELECT integration_name AS "integrationName",api_base_url AS "apiBaseUrl",encrypted_api_key AS "encryptedApiKey",
        enabled,auto_sync_enabled AS "autoSyncEnabled",auto_sync_enabled_at AS "autoSyncEnabledAt",
        last_auto_sync_slot AS "lastAutoSyncSlot",auto_sync_scope AS "autoSyncScope",
        auto_sync_scope_id AS "autoSyncScopeId",updated_at AS "updatedAt",
        (SELECT MAX(completed_at) FROM athulya_sync_runs WHERE organization_id=$1 AND status='succeeded') AS "lastSuccessfulScheduleSync",
        (SELECT MAX(updated_at) FROM athulya_attendance_submissions WHERE organization_id=$1 AND status='synced') AS "lastSuccessfulAttendanceSubmission"
       FROM athulya_integration_settings WHERE organization_id=$1`, [organizationId],
    );
    return rows[0] || { integrationName: "Athulya Platform", apiBaseUrl: "https://homecare.athulyaliving.net/api", encryptedApiKey: null, enabled: false, autoSyncEnabled: false, autoSyncEnabledAt: null, lastAutoSyncSlot: null, autoSyncScope: "all", autoSyncScopeId: "", lastSuccessfulScheduleSync: null, lastSuccessfulAttendanceSubmission: null };
  }

  async saveAthulyaIntegration(organizationId, { integrationName, apiBaseUrl, encryptedApiKey, enabled, autoSyncEnabled = false, autoSyncScope = "all", autoSyncScopeId = "", updatedBy }) {
    const { rows } = await this.pool.query(
      `INSERT INTO athulya_integration_settings (organization_id,integration_name,api_base_url,encrypted_api_key,enabled,auto_sync_enabled,auto_sync_enabled_at,auto_sync_scope,auto_sync_scope_id,updated_by)
       VALUES ($1,$2,$3,$4,$5,$7,CASE WHEN $7 THEN NOW() ELSE NULL END,$8,$9,$6) ON CONFLICT (organization_id) DO UPDATE SET
       integration_name=EXCLUDED.integration_name,api_base_url=EXCLUDED.api_base_url,
       encrypted_api_key=COALESCE(EXCLUDED.encrypted_api_key,athulya_integration_settings.encrypted_api_key),
       enabled=EXCLUDED.enabled,
       auto_sync_enabled_at=CASE WHEN EXCLUDED.auto_sync_enabled AND NOT athulya_integration_settings.auto_sync_enabled THEN NOW() WHEN EXCLUDED.auto_sync_enabled THEN athulya_integration_settings.auto_sync_enabled_at ELSE NULL END,
       auto_sync_enabled=EXCLUDED.auto_sync_enabled,auto_sync_scope=EXCLUDED.auto_sync_scope,
       auto_sync_scope_id=EXCLUDED.auto_sync_scope_id,updated_by=EXCLUDED.updated_by,updated_at=NOW()
       RETURNING integration_name AS "integrationName",api_base_url AS "apiBaseUrl",encrypted_api_key AS "encryptedApiKey",enabled,
       auto_sync_enabled AS "autoSyncEnabled",auto_sync_enabled_at AS "autoSyncEnabledAt",last_auto_sync_slot AS "lastAutoSyncSlot",
       auto_sync_scope AS "autoSyncScope",auto_sync_scope_id AS "autoSyncScopeId",updated_at AS "updatedAt",
       (SELECT MAX(completed_at) FROM athulya_sync_runs WHERE organization_id=$1 AND status='succeeded') AS "lastSuccessfulScheduleSync",
       (SELECT MAX(updated_at) FROM athulya_attendance_submissions WHERE organization_id=$1 AND status='synced') AS "lastSuccessfulAttendanceSubmission"`,
      [organizationId, integrationName, apiBaseUrl, encryptedApiKey || null, enabled, updatedBy || null, autoSyncEnabled, autoSyncScope, autoSyncScopeId],
    );
    return rows[0];
  }

  async listAutoSyncAthulyaIntegrations() {
    const { rows } = await this.pool.query(
      `SELECT organization_id AS "organizationId",auto_sync_enabled_at AS "autoSyncEnabledAt",last_auto_sync_slot AS "lastAutoSyncSlot",
        auto_sync_scope AS "autoSyncScope",auto_sync_scope_id AS "autoSyncScopeId"
       FROM athulya_integration_settings settings WHERE auto_sync_enabled=TRUE
         AND ((enabled=TRUE AND encrypted_api_key IS NOT NULL) OR EXISTS (
           SELECT 1 FROM mock_platform_server_settings mock
           WHERE mock.organization_id=settings.organization_id AND mock.enabled=TRUE
         ))`,
    );
    return rows;
  }

  async hasRecoverableAthulyaSyncRun(organizationId, slotKey) {
    const { rows } = await this.pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM athulya_sync_runs WHERE organization_id=$1 AND filters->>'slot'=$2
           AND (status='failed' OR (status='running' AND started_at < NOW() - INTERVAL '15 minutes'))
       ) AS recoverable`, [organizationId, slotKey],
    );
    return rows[0]?.recoverable === true;
  }

  async enqueueScheduledAthulyaSync({ organizationId, slotKey, slotAt, filters = {}, scope = "all", scopeId = "", client }) {
    if (!client?.query) throw new Error("A database transaction client is required");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [organizationId, slotKey]);
    const claimed = await client.query(
      `UPDATE athulya_integration_settings SET last_auto_sync_slot=$2,updated_at=NOW()
       WHERE organization_id=$1 AND auto_sync_enabled=TRUE
         AND (enabled=TRUE OR EXISTS (
           SELECT 1 FROM mock_platform_server_settings mock
           WHERE mock.organization_id=athulya_integration_settings.organization_id AND mock.enabled=TRUE
         ))
         AND auto_sync_enabled_at <= $3 AND (
           last_auto_sync_slot IS NULL OR last_auto_sync_slot < $2
           OR EXISTS (
             SELECT 1 FROM athulya_sync_runs runs WHERE runs.organization_id=$1
               AND runs.filters->>'slot'=$2 AND runs.status='failed'
           )
           OR EXISTS (
             SELECT 1 FROM athulya_sync_runs runs WHERE runs.organization_id=$1
               AND runs.filters->>'slot'=$2 AND runs.status='running'
               AND runs.started_at < NOW() - INTERVAL '15 minutes'
           )
         )
       RETURNING organization_id`, [organizationId, slotKey, slotAt],
    );
    if (!claimed.rowCount) return null;
    const run = await client.query(
      `INSERT INTO athulya_sync_runs (organization_id,status,from_date,to_date,filters)
       VALUES ($1,'running',$2,$3,$4::jsonb) RETURNING id`,
      [organizationId, filters.from_date || null, filters.to_date || null,
        JSON.stringify({ sync_source: "automatic", slot: slotKey, sync_scope: scope, sync_scope_id: scopeId, ...filters })],
    );
    return run.rows[0].id;
  }

  async createAthulyaSyncRun(organizationId, { fromDate, toDate, filters }, client = this.pool) {
    const { rows } = await client.query(
      `INSERT INTO athulya_sync_runs (organization_id,status,from_date,to_date,filters) VALUES ($1,'running',$2,$3,$4::jsonb) RETURNING id`,
      [organizationId, fromDate || null, toDate || null, JSON.stringify({ ...(filters || {}), sync_source: "manual" })],
    );
    return rows[0].id;
  }

  async finishAthulyaSyncRun(id, { status, recordsReceived = 0, recordsUpserted = 0, errorMessage = null }) {
    const { rows } = await this.pool.query(
      `UPDATE athulya_sync_runs SET status=$2,records_received=$3,records_upserted=$4,error_message=$5,completed_at=NOW()
       WHERE id=$1 RETURNING organization_id,filters->>'slot' AS slot`,
      [id, status, recordsReceived, recordsUpserted, errorMessage],
    );
    if (status === "failed" && rows[0]?.slot) {
      await this.pool.query(
        `UPDATE athulya_integration_settings SET last_auto_sync_slot=NULL,updated_at=NOW()
         WHERE organization_id=$1 AND last_auto_sync_slot=$2`,
        [rows[0].organization_id, rows[0].slot],
      );
    }
  }

  async upsertAthulyaSchedules(organizationId, records, snapshot = null) {
    const client = await this.pool.connect();
    let upserted = 0;
    try {
      await client.query("BEGIN");
      if(process.env.NATIVE_TASKS_ENABLED==="true") await client.query("SET LOCAL attendance.native_tasks = 'on'");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 7341)",[organizationId]);
      if(snapshot){
        const watermark=await client.query(
          `INSERT INTO athulya_snapshot_watermarks(organization_id,observed_at) VALUES($1,$2)
           ON CONFLICT (organization_id) DO UPDATE SET observed_at=EXCLUDED.observed_at
           WHERE athulya_snapshot_watermarks.observed_at<=EXCLUDED.observed_at RETURNING observed_at`,
          [organizationId,snapshot.observedAt]);
        if(!watermark.rowCount) throw new Error("Athulya snapshot superseded by a newer import");
      }
      const seen=[];
      for (const item of records) {
        const source = item.source;
        const scheduleId = source.schedule_id == null ? null : String(source.schedule_id).trim();
        const schedulePk = source.schedule_pk == null ? "" : String(source.schedule_pk).trim();
        if (!scheduleId) continue;
        const patientId = source.patient_id == null ? "" : String(source.patient_id).trim();
        const patientUhid = source.patient_uhid == null ? "" : String(source.patient_uhid).trim();
        const patientAddress = source.patient_address == null ? "" : String(source.patient_address).trim();
        const careManagerId = source.care_manager_id == null ? "" : String(source.care_manager_id).trim();
        const careManagerName = source.care_manager_name == null ? "" : String(source.care_manager_name).trim();
        const careManagerPhone = source.care_manager_phone == null ? null : String(source.care_manager_phone).trim();
        if (patientId) await client.query(
          `INSERT INTO patient_directory (organization_id,external_id,name,phone_number,address,language,care_category,hub,athulya_patient_uhid,branch)
           VALUES ($1,$2,$3,NULL,$4,'ta',$5,$6,$7,$8) ON CONFLICT (organization_id,external_id) DO UPDATE SET
           name=CASE WHEN EXCLUDED.name<>'' THEN EXCLUDED.name ELSE patient_directory.name END,
           address=CASE WHEN EXCLUDED.address<>'' THEN EXCLUDED.address ELSE patient_directory.address END,
           care_category=CASE WHEN EXCLUDED.care_category<>'' THEN EXCLUDED.care_category ELSE patient_directory.care_category END,
           hub=CASE WHEN EXCLUDED.hub<>'' THEN EXCLUDED.hub ELSE patient_directory.hub END,
           athulya_patient_uhid=CASE WHEN EXCLUDED.athulya_patient_uhid<>'' THEN EXCLUDED.athulya_patient_uhid ELSE patient_directory.athulya_patient_uhid END,
           branch=CASE WHEN EXCLUDED.branch<>'' THEN EXCLUDED.branch ELSE patient_directory.branch END,updated_at=NOW()`,
          [organizationId,patientId,String(source.client_name ?? "").trim(),patientAddress,String(source.service_name ?? "").trim(),String(source.branch ?? "").trim(),patientUhid,String(source.branch ?? "").trim()],
        );
        if (careManagerId) await client.query(
          `INSERT INTO athulya_care_managers (organization_id,athulya_care_manager_id,name,phone)
           VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,athulya_care_manager_id) DO UPDATE SET
           name=CASE WHEN $5<>'' THEN EXCLUDED.name ELSE athulya_care_managers.name END,
           phone=COALESCE(NULLIF(EXCLUDED.phone,''),athulya_care_managers.phone),updated_at=NOW()`,
          [organizationId,careManagerId,careManagerName || `Care Manager ${careManagerId}`,careManagerPhone,careManagerName],
        );
        for (const caregiver of item.caregivers) {
          if (!caregiver.id) continue;
          await client.query(
            `INSERT INTO staff_directory (organization_id,external_id,name,company_name,phone_number,address,language,branch)
             VALUES ($1,$2,$3,$4,$5,'','ta',$6) ON CONFLICT (organization_id,external_id) DO UPDATE SET
             name=CASE WHEN EXCLUDED.name<>'' THEN EXCLUDED.name ELSE staff_directory.name END,
             company_name=CASE WHEN EXCLUDED.company_name<>'' THEN EXCLUDED.company_name ELSE staff_directory.company_name END,
             phone_number=CASE WHEN EXCLUDED.phone_number<>'' THEN EXCLUDED.phone_number ELSE staff_directory.phone_number END,
             branch=CASE WHEN EXCLUDED.branch<>'' THEN EXCLUDED.branch ELSE staff_directory.branch END,active=TRUE,updated_at=NOW()`,
            [organizationId,String(caregiver.id).trim(),caregiver.name?.trim() || "",String(source.vendor_company ?? "ATHULYA").trim() || "ATHULYA",caregiver.phone?.trim() || "",String(source.branch ?? "").trim()],
          );
        }
        const { rows } = await client.query(
          `INSERT INTO athulya_schedules (organization_id,athulya_schedule_id,athulya_schedule_pk,patient_external_id,patient_uhid,patient_name,
           care_manager_external_id,care_manager_name,care_manager_phone,schedule_date,start_time,end_time,schedule_status,service_name,
           service_from_date,service_to_date,active_service_status,care_plan,branch,vendor_company,raw_source_data,last_synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$15::date,$16::date,$17,$18,$19,$20,$21::jsonb,NOW())
           ON CONFLICT (organization_id,athulya_schedule_id,athulya_schedule_pk,schedule_date) DO UPDATE SET
           patient_external_id=EXCLUDED.patient_external_id,patient_uhid=EXCLUDED.patient_uhid,patient_name=EXCLUDED.patient_name,
           care_manager_external_id=EXCLUDED.care_manager_external_id,care_manager_name=EXCLUDED.care_manager_name,care_manager_phone=EXCLUDED.care_manager_phone,
           schedule_date=EXCLUDED.schedule_date,start_time=EXCLUDED.start_time,end_time=EXCLUDED.end_time,schedule_status=EXCLUDED.schedule_status,
           service_name=EXCLUDED.service_name,service_from_date=EXCLUDED.service_from_date,service_to_date=EXCLUDED.service_to_date,
           active_service_status=EXCLUDED.active_service_status,care_plan=EXCLUDED.care_plan,branch=EXCLUDED.branch,vendor_company=EXCLUDED.vendor_company,
           raw_source_data=EXCLUDED.raw_source_data,source_present=TRUE,last_synced_at=NOW(),updated_at=NOW() RETURNING id`,
          [organizationId,scheduleId,schedulePk,patientId,patientUhid,String(source.client_name ?? "").trim(),
            careManagerId,careManagerName,String(careManagerPhone ?? "").trim(),
            item.scheduleDate || null,
            (item.scheduleStartTime ?? source.start_time) == null ? null : String(item.scheduleStartTime ?? source.start_time),
            (item.scheduleEndTime ?? source.end_time) == null ? null : String(item.scheduleEndTime ?? source.end_time),
            String(source.schedule_status ?? ""),String(source.service_name ?? ""),item.serviceFromDate || null,item.serviceToDate || null,
            String(source.active_service_status ?? ""),String(source.care_plan ?? ""),String(source.branch ?? ""),String(source.vendor_company ?? ""),JSON.stringify(source)],
        );
        const id = rows[0].id;
        seen.push(id);
        await client.query("DELETE FROM athulya_schedule_caregivers WHERE schedule_id=$1", [id]);
        for (const caregiver of item.caregivers) {
          const timing=resolveCaregiverTiming(item,caregiver);
          await client.query(
            `INSERT INTO athulya_schedule_caregivers (organization_id,schedule_id,athulya_caregiver_id,caregiver_name,caregiver_phone,caregiver_schedule_status,caregiver_schedule_id,raw_start_time,raw_end_time,effective_start_at,effective_end_at,timing_source,timing_reason,start_reason,end_reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             ON CONFLICT (schedule_id,athulya_caregiver_id,caregiver_phone) DO UPDATE SET caregiver_name=EXCLUDED.caregiver_name,caregiver_schedule_status=EXCLUDED.caregiver_schedule_status,caregiver_schedule_id=EXCLUDED.caregiver_schedule_id,raw_start_time=EXCLUDED.raw_start_time,raw_end_time=EXCLUDED.raw_end_time,effective_start_at=EXCLUDED.effective_start_at,effective_end_at=EXCLUDED.effective_end_at,timing_source=EXCLUDED.timing_source,timing_reason=EXCLUDED.timing_reason,start_reason=EXCLUDED.start_reason,end_reason=EXCLUDED.end_reason`,
            [organizationId,id,caregiver.id,caregiver.name,caregiver.phone,caregiver.status,caregiver.caregiverScheduleId||null,timing.rawStartTime,timing.rawEndTime,timing.scheduledStartAt,timing.scheduledEndAt,timing.source,timing.reason,timing.startReason||null,timing.endReason||null],
          );
        }
        // Source completion never closes attendance. Re-open legacy untouched
        // overnight check-outs that the earlier completion rule had stopped.
        const sourceStatus = String(source.schedule_status || "").trim().toLowerCase();
        if (["completed","complete"].includes(sourceStatus)) {
          await this.recoverPrematureOvernightCheckouts(client,organizationId,scheduleId,schedulePk,item);
        }
        // Reconcile the source snapshot and blocked sessions atomically; retain
        // all previous attempts and confirmed outcomes for audit and review.
        const terminalSource = ["cancelled","canceled"].includes(sourceStatus);
        if (terminalSource) {
          const sourceStatus=String(source.schedule_status||"").trim().toLowerCase();
          await this.closeAthulyaSourceDuty(client,organizationId,scheduleId,schedulePk,item.scheduleDate,sourceStatus);
        } else {
          const eligibleIds = item.caregivers.filter(c => {
            const t=resolveCaregiverTiming(item,c);
            return (t.scheduledStartAt || t.scheduledEndAt) && !["cancelled","canceled"].includes(String(c.status||"").trim().toLowerCase());
          }).map(c => c.id);
          if(resolveNoCaregiverTiming(item)) eligibleIds.push("__no_caregiver_assigned__");
          const closed = await client.query(
            `WITH stopped AS (
              UPDATE attendance_sessions SET session_status='cancelled',updated_at=NOW()
              WHERE organization_id=$1 AND external_assignment_id=$2
                AND assignment_metadata->>'source'='athulya_schedule_sync'
                AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
                AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)=$4
                AND session_status IN ('active','exception')
                AND NOT (COALESCE(assignment_metadata->>'athulyaCaregiverId','')=ANY($5::text[]))
              RETURNING id,organization_id
            ), audited AS (
              INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
              SELECT organization_id,id,'attendance.athulya_timing_unassigned',jsonb_build_object('scheduleId',$2::text,'schedulePk',$3::text) FROM stopped
            ) SELECT id FROM stopped`, [organizationId,scheduleId,schedulePk,item.scheduleDate,eligibleIds,process.env.APP_TIMEZONE || "Asia/Kolkata"],
          );
          if (closed.rowCount) await this.stopAthulyaPendingJobs(closed.rows.map(row=>row.id),client);
          for(const caregiver of item.caregivers.filter(c=>eligibleIds.includes(c.id))){
            const timing=resolveCaregiverTiming(item,caregiver);
            if(timing.scheduledStartAt && timing.scheduledEndAt) continue;
            const sessions=await client.query(
              `SELECT id FROM attendance_sessions WHERE organization_id=$1 AND external_assignment_id=$2
                AND assignment_metadata->>'source'='athulya_schedule_sync'
                AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
                AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)=$4
                AND assignment_metadata->>'athulyaCaregiverId'=$5 AND session_status IN ('active','exception')`,
              [organizationId,scheduleId,schedulePk,item.scheduleDate,caregiver.id,process.env.APP_TIMEZONE||"Asia/Kolkata"]);
            const ids=sessions.rows.map(row=>row.id);
            if(!timing.scheduledStartAt) await this.stopAthulyaPendingJobs(ids,client,"check_in");
            if(!timing.scheduledEndAt) await this.stopAthulyaPendingJobs(ids,client,"check_out");
          }
        }
        upserted += 1;
      }
      if(snapshot?.reconcileMissing){
        const absent=await client.query(
          `UPDATE athulya_schedules SET source_present=FALSE,updated_at=NOW()
           WHERE organization_id=$1 AND source_present AND NOT(id=ANY($2::uuid[]))
             AND (schedule_date BETWEEN $3::date AND $4::date
               OR (schedule_date >= $5::date AND schedule_date < $3::date AND (
                 CASE WHEN end_time LIKE '____-__-__T%' THEN (end_time::timestamptz AT TIME ZONE $6)::date >= $3::date ELSE FALSE END
                 OR EXISTS(SELECT 1 FROM athulya_schedule_caregivers c WHERE c.schedule_id=athulya_schedules.id AND
                   (COALESCE(c.effective_end_at,c.effective_start_at) AT TIME ZONE $6)::date >= $3::date))))
           RETURNING athulya_schedule_id,athulya_schedule_pk,schedule_date::text AS duty_date`,
          [organizationId,seen,snapshot.fromDate,snapshot.toDate,snapshot.coverageFrom||snapshot.fromDate,process.env.APP_TIMEZONE||"Asia/Kolkata"]);
        for(const duty of absent.rows)
          await this.closeAthulyaSourceDuty(client,organizationId,duty.athulya_schedule_id,duty.athulya_schedule_pk||"",duty.duty_date,"removed");
      }
      await client.query("COMMIT");
      return upserted;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async recoverPrematureOvernightCheckouts(client,organizationId,scheduleId,schedulePk,item) {
    const protectedIds = [];
    const queue = new PostgresJobQueue(this.pool);
    for (const caregiver of item.caregivers) {
      if (!caregiver.id) continue;
      const matches = await client.query(
        `SELECT s.* FROM attendance_sessions s WHERE organization_id=$1 AND external_assignment_id=$2
          AND assignment_metadata->>'source'='athulya_schedule_sync'
          AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
          AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)=$4
          AND assignment_metadata->>'athulyaCaregiverId'=$5 FOR UPDATE`,
        [organizationId,scheduleId,schedulePk,item.scheduleDate,caregiver.id,process.env.APP_TIMEZONE||"Asia/Kolkata"]);
      // Ambiguous history must not produce a new call.
      if (matches.rowCount !== 1) continue;
      const row=matches.rows[0];
      if (!overnightCheckoutMatches(row,item,caregiver) || !row.from_number) continue;
      if (["active","exception"].includes(row.session_status) && authorizedOvernightCheckout(row,item,caregiver)) {
        // Subsequent identical ingestion must not cancel an authorized checkout,
        // even when the call is being processed or retried.
        protectedIds.push(row.id);
        continue;
      }
      // New active sessions already have their own scheduled dispatch. Only
      // restore sessions that the legacy completion rule actually cancelled.
      if (row.session_status !== "cancelled" ||
          !["scheduled","review"].includes(row.check_out_status) ||
          json(row.active_context)?.checkOut?.reportedAt) continue;
      if (row.check_out_status === "review" &&
          json(row.active_context)?.checkOut?.reason !== "athulya_timing_requires_review") continue;
      if (row.session_status === "cancelled") {
        const closure=await client.query(
          `SELECT event_type,event_data->>'sourceStatus' AS source_status FROM attendance_audit_events WHERE session_id=$1
            AND event_type IN ('attendance.athulya_schedule_completed','attendance.athulya_schedule_cancelled',
              'attendance.athulya_schedule_removed','attendance.athulya_schedule_replaced','attendance.athulya_timing_unassigned','attendance.care_manager_cancelled')
            ORDER BY created_at DESC LIMIT 1`,[row.id]);
        const closureEvent=closure.rows[0];
        const legacyCompletionClosure=closureEvent?.event_type==="attendance.athulya_schedule_completed" ||
          (closureEvent?.event_type==="attendance.athulya_schedule_cancelled" && !closureEvent.source_status);
        if (!legacyCompletionClosure) continue;
      }
      const timing=resolveCaregiverTiming(item,caregiver);
      const dispatchWindow=await client.query(
        "SELECT $1::timestamptz>NOW()+INTERVAL '60 seconds' OR (($1::timestamptz AT TIME ZONE $3)::date=(NOW() AT TIME ZONE $3)::date AND $1::timestamptz<=NOW()) AS end_dispatchable, $2::timestamptz<=NOW() AS started",
        [timing.scheduledEndAt,timing.scheduledStartAt,process.env.APP_TIMEZONE||"Asia/Kolkata"]);
      if (!dispatchWindow.rows[0]?.end_dispatchable || !dispatchWindow.rows[0]?.started) continue;
      const tasks=await client.query(
        "SELECT * FROM attendance_stage_tasks WHERE assignment_session_id=$1 AND stage='check_out' FOR UPDATE",[row.id]);
      const task=tasks.rows[0];
      if (!task || !["review","scheduled"].includes(task.status) || json(task.active_context)?.reportedAt) continue;
      const attempts=await client.query("SELECT 1 FROM attendance_call_attempts WHERE session_id=$1 AND stage='check_out' LIMIT 1",[row.id]);
      if (attempts.rowCount) continue;
      const jobs=await client.query(
        `SELECT * FROM attendance_jobs WHERE job_type='place_call' AND payload->>'sessionId'=$1
          AND payload->>'stage'='check_out' FOR UPDATE`,[row.id]);
      // Never replace claimed or uncertain dispatches. Consumed/cancelled
      // jobs remain historical; only untouched queued jobs can be stopped.
      if (jobs.rows.some(j=>!(
        (["done","dead"].includes(j.status) && ["consumed","cancelled"].includes(j.dispatch_state)) ||
        (j.status==="queued" && j.dispatch_state==null && Number(j.attempts)===0)
      ))) continue;
      await this.stopAthulyaPendingJobs([row.id],client);
      const generation=Number(task.dispatch_generation || 0)+1;
      const marker={source:"premature_completion",caregiverScheduleId:String(caregiver.caregiverScheduleId || ""),
        startAt:timing.scheduledStartAt,endAt:timing.scheduledEndAt};
      const context={status:"scheduled",reason:"overnight_checkout_recovered",nextCallAt:null};
      await client.query(
        `UPDATE attendance_sessions SET session_status='active',scheduled_end_at=$2,check_out_status='scheduled',
          active_context=jsonb_set(jsonb_set(COALESCE(active_context,'{}'::jsonb),'{checkOut}',$3::jsonb,true),
            '{overnightCheckoutRecovery}',$4::jsonb,true),updated_at=NOW() WHERE id=$1`,
        [row.id,timing.scheduledEndAt,JSON.stringify(context),JSON.stringify(marker)]);
      await client.query(
        `UPDATE attendance_stage_tasks SET status='scheduled',scheduled_at=$2,active_context=$3::jsonb,
          dispatch_generation=$4,updated_at=NOW() WHERE id=$1`,
        [task.id,timing.scheduledEndAt,JSON.stringify(context),generation]);
      const scheduledEnd=new Date(timing.scheduledEndAt);
      const dispatchAt=scheduledEnd.getTime()>Date.now()+60_000?scheduledEnd:new Date();
      const job=await queue.enqueue("place_call",{sessionId:row.id,taskId:task.id,stage:"check_out",attemptNumber:1,
        callTargetRole:"employee",stageGeneration:generation},{
        idempotencyKey:`call:${row.id}:check_out:employee:1:g${generation}`,
        runAt:dispatchAt,skipIfPast:false,client});
      if (!job || job.status!=="queued") throw new Error("Overnight checkout recovery could not queue future dispatch");
      await client.query(
        `INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
          VALUES($1,$2,'attendance.overnight_checkout_recovered',$3::jsonb)`,
        [organizationId,row.id,JSON.stringify({previousSessionStatus:row.session_status,previousCheckoutStatus:row.check_out_status,
          previousEndAt:row.scheduled_end_at,previousCheckoutContext:json(row.active_context)?.checkOut || {},
          previousTaskContext:json(task.active_context)||{},scheduledEndAt:timing.scheduledEndAt,
          jobId:job.id,dispatchGeneration:generation})]);
      protectedIds.push(row.id);
    }
    return protectedIds;
  }

  async closeAthulyaSourceDuty(client,organizationId,scheduleId,schedulePk,scheduleDate,status,protectedIds=[]){
    const eventType=status==="removed"?"attendance.athulya_schedule_removed":
      ["completed","complete"].includes(status)?"attendance.athulya_schedule_completed":"attendance.athulya_schedule_cancelled";
    const closed=await client.query(
      `WITH stopped AS (
        UPDATE attendance_sessions SET session_status='cancelled',updated_at=NOW()
        WHERE organization_id=$1 AND external_assignment_id=$2
          AND assignment_metadata->>'source'='athulya_schedule_sync'
          AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
          AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)=$4
          AND session_status IN ('active','exception') AND NOT(id=ANY($8::uuid[])) RETURNING id,organization_id,scheduled_end_at
      ), audited AS (
        INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
        SELECT organization_id,id,$5::text,jsonb_build_object('scheduleId',$2::text,'schedulePk',$3::text,'scheduleDate',$4::text,
          'sourceStatus',$7::text,'scheduledEndAt',scheduled_end_at,'completionBeforeScheduledEnd',$5='attendance.athulya_schedule_completed' AND scheduled_end_at>NOW()) FROM stopped
      ) SELECT id FROM stopped`,[organizationId,scheduleId,schedulePk,scheduleDate,eventType,process.env.APP_TIMEZONE||"Asia/Kolkata",status,protectedIds]);
    await this.stopAthulyaPendingJobs(closed.rows.map(row=>row.id),client);
  }

  async listAthulyaSchedules(organizationId, { fromDate, toDate, limit = 500, offset = 0, careManagerExternalId = null } = {}) {
    const timezone = process.env.APP_TIMEZONE || "Asia/Kolkata";
    const { rows } = await this.pool.query(`
      SELECT s.*,COALESCE(jsonb_agg(jsonb_build_object('id',c.athulya_caregiver_id,'name',c.caregiver_name,'phone',c.caregiver_phone,'status',c.caregiver_schedule_status)) FILTER (WHERE c.id IS NOT NULL),'[]'::jsonb) AS caregivers
      FROM athulya_schedules s LEFT JOIN athulya_schedule_caregivers c ON c.schedule_id=s.id
      WHERE s.organization_id=$1 AND s.source_present
        AND ($2::date IS NULL OR s.schedule_date >= $2::date OR LOWER(TRIM(COALESCE(s.schedule_status,''))) NOT IN ('cancelled','canceled')
          OR EXISTS(SELECT 1 FROM athulya_schedule_caregivers overnight WHERE overnight.schedule_id=s.id
            AND GREATEST(overnight.effective_start_at,overnight.effective_end_at)>=($2::date::timestamp AT TIME ZONE $6))
          OR (CASE WHEN s.end_time LIKE '____-__-__T%' THEN (s.end_time::timestamptz AT TIME ZONE $6)::date ELSE s.schedule_date END >= $2::date))
        AND ($2::date IS NULL OR
          CASE WHEN s.end_time LIKE '____-__-__T%'
            THEN (s.end_time::timestamptz AT TIME ZONE $6)::date
            ELSE s.schedule_date
          END >= $2::date OR EXISTS(SELECT 1 FROM athulya_schedule_caregivers overnight WHERE overnight.schedule_id=s.id
            AND GREATEST(overnight.effective_start_at,overnight.effective_end_at)>=($2::date::timestamp AT TIME ZONE $6)))
        AND ($3::date IS NULL OR s.schedule_date <= $3::date)
        AND ($5::text IS NULL OR s.care_manager_external_id=$5)
      GROUP BY s.id ORDER BY s.schedule_date,s.start_time,s.id LIMIT $4 OFFSET $7
    `,
      [organizationId, fromDate || null, toDate || null, Math.min(Math.max(Number(limit) || 500,1),5000), careManagerExternalId || null, timezone, Math.max(0, Math.trunc(Number(offset) || 0))],
    );
    return rows.map((row) => ({ id: row.id, athulyaScheduleId: row.athulya_schedule_id, athulyaSchedulePk: row.athulya_schedule_pk,
      patient: { id: row.patient_external_id, uhid: row.patient_uhid, name: row.patient_name }, careManager: { id: row.care_manager_external_id, name: row.care_manager_name, phone: row.care_manager_phone },
      date: row.schedule_date, startTime: row.start_time, endTime: row.end_time, status: row.schedule_status, service: row.service_name, carePlan: row.care_plan,
       scheduleEndDateInferred: sourceRecords([json(row.raw_source_data)||{}])[0].scheduleEndDateInferred,
      branch: row.branch, vendorCompany: row.vendor_company,
       caregivers: (() => {
         const raw = json(row.raw_source_data);
         if (!raw) return json(row.caregivers) || [];
         const [item] = sourceRecords([raw]);
         return item.caregivers.map(c => ({id:c.id,caregiverScheduleId:c.caregiverScheduleId || null,name:c.name,phone:c.phone,status:c.status,timing:resolveCaregiverTiming(item,c)}));
       })(), lastSyncedAt: row.last_synced_at }));
  }
  async listAthulyaSyncRuns(organizationId, limit = 100, careManagerExternalId = null) {
    const { rows } = await this.pool.query(
      `SELECT id,status,from_date AS "fromDate",to_date AS "toDate",filters,filters->>'sync_source' AS "syncSource",
        filters->>'sync_scope' AS "syncScope",filters->>'sync_scope_id' AS "syncScopeId",
        records_received AS "recordsReceived",records_upserted AS "recordsUpserted",error_message AS "errorMessage",started_at AS "startedAt",completed_at AS "completedAt"
       FROM athulya_sync_runs
       WHERE organization_id=$1
         AND ($3::text IS NULL OR (filters->>'sync_scope'='care_manager' AND filters->>'sync_scope_id'=$3))
       ORDER BY started_at DESC LIMIT $2`, [organizationId, Math.min(Number(limit) || 100,500), careManagerExternalId],
    );
    return rows;
  }

  async listAthulyaAttendanceSubmissions(organizationId, { eventType = "all", status = "all", fromDate = null, toDate = null, caregiverId = "", patientId = "", limit = 200 } = {}) {
    const { rows } = await this.pool.query(
      `SELECT e.id,e.event_type AS "eventType",e.event_at AS "eventAt",e.status,e.attempt_count AS "retryCount",
       e.response_code AS "responseCode",e.error_message AS "errorMessage",e.external_reference AS "externalReference",e.created_at AS "createdAt",
       s.athulya_schedule_id AS "scheduleId",s.patient_external_id AS "patientId",s.patient_name AS "patientName",c.caregiver_name AS "caregiverName"
       FROM athulya_attendance_submissions e LEFT JOIN athulya_schedules s ON s.id=e.schedule_id
       LEFT JOIN athulya_schedule_caregivers c ON c.schedule_id=s.id AND c.athulya_caregiver_id=e.caregiver_id
       WHERE e.organization_id=$1 AND ($2='all' OR e.event_type=$2) AND ($3='all' OR e.status=$3)
         AND ($4::timestamptz IS NULL OR e.event_at >= $4::timestamptz) AND ($5::timestamptz IS NULL OR e.event_at <= $5::timestamptz)
         AND ($6='' OR e.caregiver_id=$6) AND ($7='' OR s.patient_external_id=$7)
       ORDER BY e.created_at DESC LIMIT $8`, [organizationId,eventType,status,fromDate,toDate,caregiverId,patientId,Math.min(Number(limit) || 200,500)],
    );
    return rows;
  }

  async getAthulyaAttendanceSubmissionForEvent(sessionId, stage) {
    const { rows } = await this.pool.query(
      `SELECT e.id,e.organization_id AS "organizationId",e.event_type AS "eventType",e.event_at AS "eventAt",
         e.status,e.attempt_count AS "attemptCount",e.idempotency_key AS "idempotencyKey",
         COALESCE(NULLIF(s.athulya_schedule_pk,''),s.athulya_schedule_id) AS "scheduleId"
       FROM attendance_sessions a
       JOIN athulya_attendance_submissions e ON e.organization_id=a.organization_id
         AND e.idempotency_key='attendance:'||a.id::text||':'||$2
       JOIN athulya_schedules s ON s.id=e.schedule_id AND s.organization_id=e.organization_id
       WHERE a.id=$1 AND $2 IN ('check_in','check_out')
       LIMIT 1`, [sessionId, stage],
    );
    return rows[0] || null;
  }

  async startAthulyaAttendanceSubmission(id) {
    const { rows } = await this.pool.query(
      `UPDATE athulya_attendance_submissions SET status='processing',attempt_count=attempt_count+1,
         next_attempt_at=NULL,error_message=NULL,updated_at=NOW()
       WHERE id=$1 AND (status IN ('pending','retry_scheduled','failed','awaiting_api_specification')
         OR (status='processing' AND updated_at<NOW()-INTERVAL '10 minutes'))
       RETURNING id,attempt_count AS "attemptCount"`, [id],
    );
    return rows[0] || null;
  }

  async finishAthulyaAttendanceSubmission(id, { statusCode, responseBody, externalReference } = {}) {
    await this.pool.query(
      `UPDATE athulya_attendance_submissions SET status='synced',response_code=$2,response_body=$3::jsonb,
         external_reference=$4,error_message=NULL,next_attempt_at=NULL,updated_at=NOW() WHERE id=$1`,
      [id, statusCode || null, JSON.stringify(responseBody || {}), externalReference || null],
    );
  }

  async failAthulyaAttendanceSubmission(id, { statusCode, errorMessage, terminal = false } = {}) {
    await this.pool.query(
      `UPDATE athulya_attendance_submissions SET status=$2,response_code=$3,
         error_message=$4,next_attempt_at=CASE WHEN $2='retry_scheduled'
           THEN NOW() + (LEAST(1800, 30 * POWER(2, GREATEST(0, attempt_count - 1))) * INTERVAL '1 second')
           ELSE NULL END,
         updated_at=NOW() WHERE id=$1 AND status<>'synced'`,
      [id, terminal ? 'failed' : 'retry_scheduled', statusCode || null, String(errorMessage || 'Athulya attendance submission failed').slice(0, 2000)],
    );
  }

  async createWebSession(userId, tokenHash, expiresAt) {
    await this.pool.query(
      `INSERT INTO web_sessions (user_id,token_hash,expires_at) VALUES ($1,$2,$3)`,
      [userId, tokenHash, expiresAt],
    );
  }

  async resolveWebSession(tokenHash) {
    const { rows } = await this.pool.query(
      `UPDATE web_sessions s SET last_used_at=NOW()
       FROM web_users u
       WHERE s.token_hash=$1 AND s.user_id=u.id AND s.revoked_at IS NULL
         AND s.expires_at>NOW() AND u.active=TRUE
      RETURNING u.id,u.organization_id,u.email,u.display_name,u.role,u.must_change_password,
        (SELECT cm.phone FROM athulya_care_managers cm WHERE cm.app_user_id=u.id AND cm.organization_id=u.organization_id LIMIT 1) AS phone,
        (SELECT cm.athulya_care_manager_id FROM athulya_care_managers cm WHERE cm.app_user_id=u.id AND cm.organization_id=u.organization_id LIMIT 1) AS care_manager_external_id`,
      [tokenHash],
    );
    const row = rows[0];
    return row ? { id: row.id, organizationId: row.organization_id, email: row.email, displayName: row.display_name, role: row.role || "admin", phone: row.phone || null, careManagerExternalId: row.care_manager_external_id || null, mustChangePassword: row.must_change_password === true } : null;
  }

  async revokeWebSession(tokenHash) {
    const { rowCount } = await this.pool.query(
      `UPDATE web_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL`,
      [tokenHash],
    );
    return rowCount > 0;
  }

  async getOrganizationCallSettings(organizationId) {
    const { rows } = await this.pool.query(
      "SELECT settings FROM organization_call_settings WHERE organization_id=$1",
      [organizationId],
    );
    return rows[0] ? json(rows[0].settings) || {} : {};
  }

  async saveOrganizationCallSettings(organizationId, settings) {
    const { rows } = await this.pool.query(
      `INSERT INTO organization_call_settings (organization_id, settings)
       VALUES ($1,$2::jsonb)
       ON CONFLICT (organization_id) DO UPDATE SET settings=EXCLUDED.settings, updated_at=NOW()
       RETURNING settings`,
      [organizationId, JSON.stringify(settings || {})],
    );
    return json(rows[0].settings) || {};
  }

  async notifyCareManagerForPatient({ organizationId, assignmentId, patientId, patientUhid, careManagerExternalId, title, message, referenceType, referenceId, type = "unanswered_call" }) {
    if (!organizationId || (!assignmentId && !patientId && !patientUhid && !careManagerExternalId) || !referenceType || !referenceId) return [];
    const { rows } = await this.pool.query(
      `WITH managers AS (
        SELECT DISTINCT ON (COALESCE(cm.id::text,NULLIF(s.care_manager_external_id,''),'schedule:'||s.athulya_schedule_id))
          COALESCE(cm.id::text,NULLIF(s.care_manager_external_id,''),'schedule:'||s.athulya_schedule_id) AS id,
          cm.id AS care_manager_id,cm.app_user_id,
          COALESCE(NULLIF(cm.name,''),NULLIF(s.care_manager_name,'')) AS "careManagerName",
          COALESCE(NULLIF(s.care_manager_phone,''),NULLIF(cm.phone,'')) AS "careManagerPhone",cm.active
        FROM athulya_schedules s
        LEFT JOIN athulya_care_managers cm ON cm.organization_id=s.organization_id
          AND cm.athulya_care_manager_id=s.care_manager_external_id
        WHERE s.organization_id=$1 AND (
          (NULLIF($2,'') IS NOT NULL AND s.patient_external_id=$2)
          OR (NULLIF($3,'') IS NOT NULL AND s.patient_uhid=$3)
          OR (NULLIF($4,'') IS NOT NULL AND s.care_manager_external_id=$4)
          OR (NULLIF($5,'') IS NOT NULL AND s.athulya_schedule_id=$5)
        ) AND (
          NULLIF(COALESCE(NULLIF(s.care_manager_phone,''),NULLIF(cm.phone,'')),'') IS NOT NULL
          OR (cm.active=TRUE AND cm.app_user_id IS NOT NULL)
        )
        ORDER BY COALESCE(cm.id::text,NULLIF(s.care_manager_external_id,''),'schedule:'||s.athulya_schedule_id),
          s.schedule_date DESC NULLS LAST,s.updated_at DESC
      ), inserted AS (
      INSERT INTO care_manager_notifications
        (organization_id,user_id,care_manager_id,notification_type,title,message,reference_type,reference_id)
      SELECT $1,app_user_id,care_manager_id,$10,$6,$7,$8,$9 FROM managers
      WHERE active=TRUE AND app_user_id IS NOT NULL AND care_manager_id IS NOT NULL
      ON CONFLICT (user_id,reference_type,reference_id) DO NOTHING
      RETURNING id,user_id,care_manager_id,created_at
      )
      SELECT m.id,COALESCE(ins.id,existing.id) AS "notificationId",m.app_user_id AS user_id,m.care_manager_id,
        COALESCE(ins.created_at,existing.created_at,NOW()) AS created_at,
        m."careManagerName",m."careManagerPhone",
        COALESCE(ins.id,existing.id) IS NOT NULL AS "notificationCreated"
      FROM managers m
      LEFT JOIN inserted ins ON ins.care_manager_id=m.care_manager_id
      LEFT JOIN care_manager_notifications existing ON existing.user_id=m.app_user_id
        AND existing.reference_type=$8 AND existing.reference_id=$9`,
      [organizationId,String(patientId || ""),String(patientUhid || ""),String(careManagerExternalId || ""),String(assignmentId || ""),
        String(title).slice(0,160),String(message).slice(0,2000),referenceType,referenceId,type],
    );
    return rows;
  }
  async listCareManagerNotifications(organizationId, userId, limit = 100) {
    const { rows } = await this.pool.query(
      `SELECT id,notification_type AS "type",title,message,reference_type AS "referenceType",
        reference_id AS "referenceId",created_at AS "createdAt",read_at AS "readAt"
       FROM care_manager_notifications WHERE organization_id=$1 AND user_id=$2 AND notification_type IN ('unanswered_call','care_manager_call_log')
       ORDER BY created_at DESC LIMIT $3`, [organizationId,userId,Math.min(Math.max(Number(limit) || 100,1),200)],
    );
    return rows;
  }

  async markCareManagerNotificationRead(organizationId, userId, notificationId) {
    const { rowCount } = await this.pool.query(
      `UPDATE care_manager_notifications SET read_at=COALESCE(read_at,NOW())
       WHERE organization_id=$1 AND user_id=$2 AND id=$3`, [organizationId,userId,notificationId],
    );
    return rowCount > 0;
  }

  async createApiKey(orgId, { label, prefix, hash }) {
    const { rows } = await this.pool.query(
      `INSERT INTO service_api_keys (organization_id,label,key_prefix,key_hash)
       VALUES ($1,$2,$3,$4) RETURNING id,organization_id,label,key_prefix,created_at,last_used_at,revoked_at`,
      [orgId, label, prefix, hash],
    );
    return this.mapApiKey(rows[0]);
  }

  async listApiKeys(orgId) {
    const { rows } = await this.pool.query(
      `SELECT id,organization_id,label,key_prefix,created_at,last_used_at,revoked_at
       FROM service_api_keys WHERE organization_id=$1 ORDER BY created_at DESC`,
      [orgId],
    );
    return rows.map((row) => this.mapApiKey(row));
  }

  async resolveApiKey(hash) {
    const { rows } = await this.pool.query(
      `UPDATE service_api_keys SET last_used_at=NOW()
       WHERE key_hash=$1 AND revoked_at IS NULL
       RETURNING organization_id`,
      [hash],
    );
    return rows[0]?.organization_id || null;
  }

  async revokeApiKey(orgId, id) {
    const { rowCount } = await this.pool.query(
      `UPDATE service_api_keys SET revoked_at=NOW()
       WHERE organization_id=$1 AND id=$2 AND revoked_at IS NULL`,
      [orgId, id],
    );
    return rowCount > 0;
  }

  mapApiKey(row) {
    return {
      id: row.id,
      organizationId: row.organization_id,
      label: row.label,
      prefix: row.key_prefix,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
    };
  }

  async findEmployeeScheduleOverlap({ organizationId, employeeId, startAt, endAt, assignmentId }, client = this.pool) {
    const { rows } = await client.query(
      `SELECT external_assignment_id, patient->>'name' AS patient_name,
              scheduled_start_at, scheduled_end_at
       FROM attendance_sessions
       WHERE organization_id=$1
         AND employee->>'id'=$2
         AND ($5::text IS NULL OR external_assignment_id<>$5)
         AND scheduled_start_at IS NOT NULL AND scheduled_end_at IS NOT NULL
          AND tstzrange(scheduled_start_at, scheduled_end_at, '[)')
             && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       ORDER BY scheduled_start_at
       LIMIT 1`,
      [organizationId, String(employeeId), startAt, endAt, assignmentId ? String(assignmentId) : null],
    );
    const row = rows[0];
    return row ? {
      assignmentId: row.external_assignment_id,
      patientName: row.patient_name || "Unknown patient",
      scheduledStartAt: row.scheduled_start_at,
      scheduledEndAt: row.scheduled_end_at,
    } : null;
  }

  async assertEmployeeScheduleAvailable(assignment, client = this.pool) {
    const lockKey = `${assignment.organizationId}:employee:${assignment.employee.id}`;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
    const conflict = await this.findEmployeeScheduleOverlap({
      organizationId: assignment.organizationId,
      employeeId: assignment.employee.id,
      startAt: assignment.scheduledStartAt,
      endAt: assignment.scheduledEndAt,
      assignmentId: assignment.assignmentId,
    }, client);
    if (conflict) {
      const error = new Error(
        `This employee already has assignment ${conflict.assignmentId} for ${conflict.patientName} during the selected duty window.`,
      );
      error.status = 409;
      error.code = "EMPLOYEE_SCHEDULE_OVERLAP";
      error.conflict = conflict;
      throw error;
    }
  }

  async isAttendanceSessionVisibleToCareManager(organizationId, sessionId, careManagerExternalId) {
    const { rows } = await this.pool.query(
      `SELECT EXISTS(SELECT 1 FROM attendance_sessions s JOIN athulya_schedules a
         ON a.organization_id=s.organization_id AND a.athulya_schedule_id=s.external_assignment_id
       WHERE s.id=$1 AND s.organization_id=$2 AND a.care_manager_external_id=$3) AS visible`,
      [sessionId, organizationId, careManagerExternalId],
    );
    return rows[0]?.visible === true;
  }

  async stopAthulyaPendingJobs(sessionIds, client = this.pool, stage = null) {
    if (!sessionIds.length) return;
    if(process.env.NATIVE_TASKS_ENABLED==="true"){
      const stopped=await client.query(`UPDATE attendance_jobs SET status='done',completed_at=COALESCE(completed_at,NOW()),
          dispatch_state='cancelled',dispatch_finished_at=NOW(),dispatch_owner=NULL,dispatch_lease_until=NULL,
          native_wait_provider=NULL,updated_at=NOW()
        WHERE job_type='place_call' AND payload->>'sessionId'=ANY($1::text[])
          AND ($2::text IS NULL OR payload->>'stage'=$2)
          AND (status='queued' OR (status='done' AND dispatch_state IN ('pending','legacy_unverified')))
        RETURNING id`,[sessionIds,stage]);
      if(stopped.rowCount) await client.query("DELETE FROM attendance_native_task_outbox WHERE job_id=ANY($1::uuid[])",[stopped.rows.map(row=>row.id)]);
      return;
    }
    await client.query(
      `WITH stopped_jobs AS (
        UPDATE attendance_jobs SET status='done',completed_at=COALESCE(completed_at,NOW()),
          dispatch_state='cancelled',dispatch_finished_at=NOW(),dispatch_owner=NULL,dispatch_lease_until=NULL,updated_at=NOW()
        WHERE job_type='place_call' AND payload->>'sessionId'=ANY($1::text[])
          AND ($2::text IS NULL OR payload->>'stage'=$2)
          AND (status='queued' OR (status='done' AND dispatch_state IN ('pending','legacy_unverified')))
        RETURNING id
      ) UPDATE attendance_schedule_outbox SET action='delete',run_at=NULL,status='pending',attempts=0,
        available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()
        WHERE job_id IN (SELECT id FROM stopped_jobs)`,[sessionIds,stage],
    );
  }

  async cancelActiveAthulyaAttendanceSessions({ organizationId, scheduleId, schedulePk = "", scheduleDate = null, sourceStatus = "cancelled" }) {
    const normalizedStatus = String(sourceStatus).trim().toLowerCase();
    if (!["cancelled", "canceled"].includes(normalizedStatus)) return 0;
    const eventType = "attendance.athulya_schedule_cancelled";
    // Keep the existing terminal state and call-blocking semantics. The audit
    // event distinguishes external completion from cancellation without claiming attendance.
    const result = await this.pool.query(
      `WITH closed AS (
        UPDATE attendance_sessions
        SET session_status='cancelled',updated_at=NOW()
        WHERE organization_id=$1 AND external_assignment_id=$2 AND session_status IN ('active','exception')
          AND assignment_metadata->>'source'='athulya_schedule_sync'
          AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
          AND ($6::text IS NULL OR COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $7)::date::text)=$6)
        RETURNING id,organization_id,scheduled_end_at
      ), audit AS (
        INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
        SELECT organization_id,id,$4,$5::jsonb || jsonb_build_object(
          'scheduledEndAt',scheduled_end_at,
          'completionBeforeScheduledEnd',$4='attendance.athulya_schedule_completed' AND scheduled_end_at>NOW()
        ) FROM closed
      )
      SELECT id,scheduled_end_at,$4='attendance.athulya_schedule_completed' AND scheduled_end_at>NOW() AS early_completion FROM closed`,
      [organizationId, scheduleId, schedulePk, eventType, JSON.stringify({ scheduleId, schedulePk, sourceStatus: normalizedStatus }),scheduleDate,process.env.APP_TIMEZONE || 'Asia/Kolkata'],
    );
    await this.stopAthulyaPendingJobs((result.rows || []).map(row=>row.id));
    for (const row of result.rows || []) {
      if (row.early_completion) console.warn("[athulya-sync] external completion before scheduled checkout; verification held for reconciliation", {
        scheduleId, sessionId: row.id, scheduledEndAt: row.scheduled_end_at,
      });
    }
    return result.rowCount;
  }

  // Reconcile each untouched stage independently. Attempted or confirmed
  // stages are historical evidence and never reset automatically.
  async reconcileAthulyaPartialStages(row, assignment, client) {
    for (const [stage,timeColumn,statusColumn,contextKey,newTime] of [
      ["check_in","scheduled_start_at","check_in_status","checkIn",assignment.scheduledStartAt],
      ["check_out","scheduled_end_at","check_out_status","checkOut",assignment.scheduledEndAt],
    ]) {
      if(sameTimestamp(row[timeColumn],newTime)) continue;
      const attempts=await client.query("SELECT 1 FROM attendance_call_attempts WHERE session_id=$1 AND stage=$2 LIMIT 1",[row.id,stage]);
      await this.stopAthulyaPendingJobs([row.id],client,stage);
      const protectedStage=attempts.rowCount>0 || row[statusColumn]==="confirmed";
      const event=JSON.stringify({stage,previousScheduledAt:isoOrNull(row[timeColumn]),scheduledAt:newTime,manualReviewRequired:protectedStage});
      await client.query(
        `INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
          SELECT $1,$2,'attendance.athulya_stage_timing_reconciled',$3::jsonb
          WHERE NOT EXISTS(SELECT 1 FROM attendance_audit_events WHERE session_id=$2 AND event_type='attendance.athulya_stage_timing_reconciled' AND event_data=$3::jsonb)`,
        [row.organization_id,row.id,event]);
      if(protectedStage) continue;
      const status=newTime?"scheduled":"not_assigned";
      await client.query(
        `UPDATE attendance_sessions SET ${timeColumn}=$2,${statusColumn}=$3,
          active_context=COALESCE(active_context,'{}'::jsonb)-$4::text,updated_at=NOW() WHERE id=$1`,
        [row.id,newTime,status,contextKey]);
      await client.query(
        `UPDATE attendance_stage_tasks SET scheduled_at=$3,status=$4,active_context='{}'::jsonb,
          dispatch_generation=dispatch_generation+1,updated_at=NOW() WHERE assignment_session_id=$1 AND stage=$2`,
        [row.id,stage,newTime,status]);
    }
    const sourceDate=assignment.metadata.athulyaScheduleDate;
    if(sourceDate) await client.query(
      "UPDATE attendance_sessions SET assignment_metadata=jsonb_set(assignment_metadata,'{athulyaScheduleDate}',to_jsonb($2::text)),updated_at=NOW() WHERE id=$1",
      [row.id,sourceDate]);
    return this.getAttendanceSession(row.id,client);
  }

  async createAthulyaAttendanceSession({ organizationId, scheduleId, schedulePk = "", caregiverId, staff, patient,
    fromNumber, scheduledStartAt, scheduledEndAt, language, sourceStatus = "", metadata = {}, requireCurrentSource = false, onlyIfNoHistory = false }) {
    if (!scheduledStartAt && !scheduledEndAt) throw new Error("Athulya attendance requires at least one configured stage");
    const operationalIdentity = {
      scheduleId, schedulePk, caregiverId, staff, patient, callProvider: process.env.CALL_PROVIDER || "sarvam", fromNumber,
      scheduledStartAt: isoOrNull(scheduledStartAt),
      scheduledEndAt: isoOrNull(scheduledEndAt),
      language, sourceStatus,
      metadata: metadata || {},
    };
    const scheduleVersion = `athulya-${crypto.createHash("sha256").update(stableJson(operationalIdentity)).digest("hex").slice(0, 24)}`;
    const assignmentMetadata = {
      source: "athulya_schedule_sync",
      athulyaScheduleId: scheduleId,
      athulyaSchedulePk: schedulePk,
      athulyaCaregiverId: caregiverId,
      ...metadata,
    };
    const assignment = {
      organizationId, assignmentId: scheduleId, scheduleVersion, callProvider: process.env.CALL_PROVIDER || "sarvam",
      language, fromNumber, employee: staff, patient,
      scheduledStartAt: operationalIdentity.scheduledStartAt,
      scheduledEndAt: operationalIdentity.scheduledEndAt,
      metadata: assignmentMetadata,
    };
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if(process.env.NATIVE_TASKS_ENABLED==="true") await client.query("SET LOCAL attendance.native_tasks = 'on'");
      // Serialize imports even when the caller does not require a current source.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 7341)",[organizationId]);
      if(requireCurrentSource){
        const current=await this.athulyaSessionTimingCurrent({organization_id:organizationId,external_assignment_id:scheduleId,assignment_metadata:assignmentMetadata,scheduled_start_at:scheduledStartAt,scheduled_end_at:scheduledEndAt},client);
        if(!current){await client.query("COMMIT");return {session:null,skippedReason:"source_snapshot_changed"};}
      }
      // Athulya can issue distinct schedule IDs for the same operational duty.
      // Preserve source rows, but do not generate another attendance session
      // or another set of calls for an already represented, exact duty.
      if (staff?.id && patient?.id && assignment.scheduledStartAt && assignment.scheduledEndAt) {
        const duplicate = await client.query(
          `SELECT id FROM attendance_sessions
           WHERE organization_id=$1 AND external_assignment_id<>$2
             AND assignment_metadata->>'source'='athulya_schedule_sync'
             AND session_status IN ('active','exception','completed')
             AND employee->>'id'=$3 AND patient->>'id'=$4
             AND scheduled_start_at=$5::timestamptz AND scheduled_end_at=$6::timestamptz
           LIMIT 1`,
          [organizationId,scheduleId,String(staff.id),String(patient.id),assignment.scheduledStartAt,assignment.scheduledEndAt],
        );
        if (duplicate.rowCount) {
          await client.query("COMMIT");
          return {session:null,skippedReason:"duplicate_operational_duty"};
        }
      }
      if(onlyIfNoHistory){
        const history=await client.query(`SELECT 1 FROM attendance_sessions WHERE organization_id=$1 AND external_assignment_id=$2
          AND assignment_metadata->>'source'='athulya_schedule_sync'
          AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
          AND COALESCE(assignment_metadata->>'athulyaCaregiverId','')=$4
          AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)=$5 LIMIT 1`,
          [organizationId,scheduleId,schedulePk,caregiverId,metadata.athulyaScheduleDate,process.env.APP_TIMEZONE||"Asia/Kolkata"]);
        if(history.rowCount){await client.query("COMMIT");return {session:null,skippedReason:"existing_attendance_history"};}
      }
      const active = await client.query(
        `SELECT * FROM attendance_sessions
         WHERE organization_id=$1 AND external_assignment_id=$2 AND session_status IN ('active','exception')
           AND assignment_metadata->>'source'='athulya_schedule_sync'
           AND COALESCE(assignment_metadata->>'athulyaSchedulePk','')=$3
           AND COALESCE(assignment_metadata->>'athulyaCaregiverId','')=$4
           AND COALESCE(assignment_metadata->>'athulyaScheduleDate',(COALESCE(scheduled_start_at,scheduled_end_at) AT TIME ZONE $6)::date::text)
             =COALESCE($7::text,($5::timestamptz AT TIME ZONE $6)::date::text)
         FOR UPDATE`,
        [organizationId,scheduleId,schedulePk,caregiverId,scheduledStartAt||scheduledEndAt,process.env.APP_TIMEZONE || "Asia/Kolkata",metadata.athulyaScheduleDate || null],
      );
      // Source status transitions alone (e.g. Scheduled -> In Progress) must
      // not replace a duty or discard previously confirmed attendance.
      const metadataWithoutSourceDate = value => {
        const copy={...(json(value)||{})}; delete copy.athulyaScheduleDate; return copy;
      };
      const sameDetails = row =>
        row.call_provider === assignment.callProvider && row.language === assignment.language
        && row.from_number === assignment.fromNumber
        && stableJson(json(row.employee)) === stableJson(assignment.employee)
        && stableJson(json(row.patient)) === stableJson(assignment.patient)
        && stableJson(metadataWithoutSourceDate(row.assignment_metadata)) === stableJson(metadataWithoutSourceDate(assignment.metadata));
      const sameIdentity = row => sameDetails(row) && sameTimestamp(row.scheduled_start_at,assignment.scheduledStartAt);
      if(active.rows.length===1 && sameDetails(active.rows[0])){
        const row=active.rows[0];
        if(!row.scheduled_start_at || !row.scheduled_end_at || !assignment.scheduledStartAt || !assignment.scheduledEndAt){
          const session=await this.reconcileAthulyaPartialStages(row,assignment,client);
          await client.query("COMMIT");
          return {session,skippedReason:null};
        }
      }
      if (active.rows.length === 1 && sameIdentity(active.rows[0])) {
        const row = active.rows[0];
        if (sameTimestamp(row.scheduled_end_at,assignment.scheduledEndAt)) {
          const session = await this.getAttendanceSession(row.id, client);
          await client.query("COMMIT");
          return { session, skippedReason: null };
        }
        // Move an untouched future checkout independently of check-in outcome.
        // Lock the queue job before changing the timestamp; an already claimed
        // or dispatched call must remain a manual review case.
        const eligible = row.check_out_status === "scheduled" && assignment.scheduledEndAt != null;
        if (eligible) {
          const future = await client.query("SELECT $1::timestamptz>NOW()+INTERVAL '60 seconds' AND $2::timestamptz>NOW()+INTERVAL '60 seconds' AS safe", [row.scheduled_end_at, assignment.scheduledEndAt]);
          const attempts = await client.query("SELECT 1 FROM attendance_call_attempts WHERE session_id=$1 AND stage='check_out' LIMIT 1", [row.id]);
          const jobs = await client.query(
            `SELECT id,status,attempts,dispatch_state,run_at FROM attendance_jobs
             WHERE job_type='place_call' AND payload->>'sessionId'=$1 AND payload->>'stage'='check_out'
             FOR UPDATE`, [row.id],
          );
          const job = jobs.rows[0];
          if (future.rows[0]?.safe && !attempts.rowCount && jobs.rowCount === 1 && job.status === "queued"
              && Number(job.attempts) === 0 && job.dispatch_state == null
              && new Date(job.run_at).getTime() === new Date(row.scheduled_end_at).getTime()) {
            await client.query("UPDATE attendance_sessions SET scheduled_end_at=$2,schedule_version=$3,updated_at=NOW() WHERE id=$1", [row.id,assignment.scheduledEndAt,scheduleVersion]);
            await client.query("UPDATE attendance_stage_tasks SET scheduled_at=$2,updated_at=NOW() WHERE assignment_session_id=$1 AND stage='check_out'", [row.id,assignment.scheduledEndAt]);
            await client.query("UPDATE attendance_jobs SET run_at=$2,updated_at=NOW() WHERE id=$1", [job.id,assignment.scheduledEndAt]);
            if(process.env.NATIVE_TASKS_ENABLED!=="true") await client.query(
              `INSERT INTO attendance_schedule_outbox(job_id,action,run_at,status,available_at)
               VALUES($1,'upsert',$2,'pending',NOW())
               ON CONFLICT(job_id) DO UPDATE SET action='upsert',run_at=EXCLUDED.run_at,status='pending',attempts=0,
                 available_at=NOW(),lease_until=NULL,last_error=NULL,updated_at=NOW()`, [job.id,assignment.scheduledEndAt],
            );
            await client.query(
              `INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
               VALUES($1,$2,'attendance.athulya_checkout_rescheduled',$3::jsonb)`,
              [organizationId,row.id,JSON.stringify({scheduleId,schedulePk,previousEndAt:row.scheduled_end_at,scheduledEndAt:assignment.scheduledEndAt})],
            );
            const session = await this.getAttendanceSession(row.id, client);
            await client.query("COMMIT");
            return {session,skippedReason:null};
          }
          // Do not fall through to creating a new session when an existing
          // checkout is claimed, attempted, or otherwise unsafe to move.
          // A check-in that is not confirmed must not weaken this safeguard.
          if (attempts.rowCount || jobs.rows.some(j => j.status === "running" || j.dispatch_state != null || Number(j.attempts) > 0)) {
            await client.query("COMMIT");
            return {session:null,skippedReason:"schedule_changed_after_call_attempt"};
          }
        }
      }
      const stale = active.rows.filter((row) => row.schedule_version !== scheduleVersion);
      for (const row of stale) {
        const attempts = await client.query("SELECT COUNT(*)::int AS count FROM attendance_call_attempts WHERE session_id=$1", [row.id]);
        if (Number(attempts.rows[0]?.count) > 0 || row.check_in_status === "confirmed" || row.check_out_status === "confirmed") {
          await client.query("COMMIT");
          return { session: null, skippedReason: "schedule_changed_after_call_attempt" };
        }
      }
      for (const row of stale) {
        await client.query(
          "UPDATE attendance_sessions SET session_status='cancelled',updated_at=NOW() WHERE id=$1 AND session_status IN ('active','exception')",
          [row.id],
        );
        await client.query(
          `INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
           VALUES ($1,$2,'attendance.athulya_schedule_replaced',$3::jsonb)`,
          [organizationId, row.id, JSON.stringify({ scheduleId, schedulePk, replacementVersion: scheduleVersion })],
        );
      }
      await this.stopAthulyaPendingJobs(stale.map(row=>row.id),client);
      // If timings are restored, only recreate untouched held duties; attempted
      // or confirmed duties stay historical and require explicit review.
      const held = await client.query(
        `SELECT s.id,s.check_in_status,s.check_out_status,
          EXISTS(SELECT 1 FROM attendance_call_attempts a WHERE a.session_id=s.id) AS attempted
          FROM attendance_sessions s WHERE s.organization_id=$1 AND s.external_assignment_id=$2
          AND s.assignment_metadata->>'athulyaSchedulePk'=$3 AND s.assignment_metadata->>'athulyaCaregiverId'=$4
          AND s.session_status='cancelled'
          AND COALESCE(s.assignment_metadata->>'athulyaScheduleDate',(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE $6)::date::text)
            =COALESCE($7::text,($5::timestamptz AT TIME ZONE $6)::date::text)
          AND EXISTS(SELECT 1 FROM attendance_audit_events e WHERE e.session_id=s.id AND e.event_type IN ('attendance.athulya_timing_unassigned','attendance.athulya_schedule_removed'))
          ORDER BY s.updated_at DESC FOR UPDATE`,[organizationId,scheduleId,schedulePk,caregiverId,scheduledStartAt||scheduledEndAt,process.env.APP_TIMEZONE || "Asia/Kolkata",metadata.athulyaScheduleDate || null],
      );
      if (held.rows.some(row=>row.attempted || row.check_in_status==="confirmed" || row.check_out_status==="confirmed")) {
        await client.query("COMMIT"); return {session:null,skippedReason:"timing_restored_after_attendance_activity"};
      }
      if (held.rows.length) assignment.scheduleVersion = `${scheduleVersion}-${held.rows[0].id}`;
      const session = await this.createAttendanceSession(assignment, client);
      await client.query("COMMIT");
      return { session, skippedReason: null };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createAttendanceSession(assignment, client = this.pool) {
    const r = await client.query(
      `INSERT INTO attendance_sessions
       (organization_id,external_assignment_id,schedule_version,call_provider,language,employee,patient,assignment_metadata,from_number,scheduled_start_at,scheduled_end_at,active_context,check_in_status,check_out_status)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12::jsonb,CASE WHEN $10::timestamptz IS NULL THEN 'not_assigned' ELSE 'scheduled' END,CASE WHEN $11::timestamptz IS NULL THEN 'not_assigned' ELSE 'scheduled' END)
       ON CONFLICT (organization_id,external_assignment_id,schedule_version) DO NOTHING
       RETURNING *`,
      [assignment.organizationId, assignment.assignmentId, String(assignment.scheduleVersion || "1"), assignment.callProvider,
        assignment.language, JSON.stringify(assignment.employee), JSON.stringify(assignment.patient), JSON.stringify(assignment.metadata || {}),
        assignment.fromNumber, assignment.scheduledStartAt, assignment.scheduledEndAt,
        JSON.stringify({ assignmentId: assignment.assignmentId, language: assignment.language, stage: "check_in", factsConfirmed: {}, priorCallStatus: [] })],
    );
    let row = r.rows[0];
    if (!row) {
      const existing = await client.query(
        `SELECT * FROM attendance_sessions
         WHERE organization_id=$1 AND external_assignment_id=$2 AND schedule_version=$3
         FOR UPDATE`,
        [assignment.organizationId, assignment.assignmentId, String(assignment.scheduleVersion || "1")],
      );
      row = existing.rows[0];
      if (!row) throw new Error("Assignment session conflicted but could not be loaded");
      const same = row.call_provider === assignment.callProvider
        && row.language === assignment.language
        && row.from_number === assignment.fromNumber
        && sameTimestamp(row.scheduled_start_at,assignment.scheduledStartAt)
        && sameTimestamp(row.scheduled_end_at,assignment.scheduledEndAt)
        && stableJson(json(row.employee)) === stableJson(assignment.employee)
        && stableJson(json(row.patient)) === stableJson(assignment.patient)
        && stableJson(json(row.assignment_metadata)) === stableJson(assignment.metadata || {});
      if (!same) {
        const error = new Error("This assignment already exists with different details. Increment scheduleVersion to create a revised session.");
        error.status = 409;
        throw error;
      }
    }
    await this.ensureAttendanceStageTasks(row, client);
    const tasks = await client.query(
      `SELECT id,stage,status,scheduled_at AS "scheduledAt",delivery_status AS "deliveryStatus",dispatch_generation AS "dispatchGeneration"
       FROM attendance_stage_tasks WHERE assignment_session_id=$1`, [row.id],
    );
    return this.attachStageTasks(this.mapSession(row), tasks.rows);
  }

  async ensureAttendanceStageTasks(row, client = this.pool) {
    const context = json(row.active_context) || {};
    const retentionDays = Math.min(Math.max(Number(process.env.DATA_RETENTION_DAYS) || 90, 1), 3650);
    await client.query(
      `INSERT INTO attendance_stage_tasks
       (organization_id,assignment_session_id,stage,status,scheduled_at,active_context,retention_expires_at)
       VALUES ($1,$2,'check_in',$3,$4,$5::jsonb,NOW()+($6 * INTERVAL '1 day')),
              ($1,$2,'check_out',$7,$8,$9::jsonb,NOW()+($6 * INTERVAL '1 day'))
       ON CONFLICT (assignment_session_id,stage) DO NOTHING`,
      [row.organization_id, row.id, row.check_in_status, row.scheduled_start_at,
        JSON.stringify(context.checkIn || {}), retentionDays, row.check_out_status,
        row.scheduled_end_at, JSON.stringify(context.checkOut || {})],
    );
  }

  attachStageTasks(session, tasks = []) {
    if (!session) return null;
    const byStage = new Map(tasks.map((task) => [task.stage, task]));
    const mapTask = (stage) => {
      const task = byStage.get(stage);
      return task ? { id: task.id, stage: task.stage, status: task.status,
        scheduledAt: task.scheduledAt, deliveryStatus: task.deliveryStatus || "pending", ...(Number(task.dispatchGeneration)>0?{dispatchGeneration:Number(task.dispatchGeneration)}:{}) } : null;
    };
    return { ...session, checkInTask: mapTask("check_in"), checkOutTask: mapTask("check_out") };
  }

  mapSession(row) {
    if (!row) return null;
    return {
      id: row.id, organizationId: row.organization_id, assignmentId: row.external_assignment_id,
      scheduleVersion: row.schedule_version, callProvider: row.call_provider, language: row.language,
      employee: json(row.employee), patient: json(row.patient), metadata: json(row.assignment_metadata),
      fromNumber: row.from_number, scheduledStartAt: row.scheduled_start_at, scheduledEndAt: row.scheduled_end_at,
      checkInStatus: row.check_in_status, checkOutStatus: row.check_out_status, sessionStatus: row.session_status,
      activeContext: json(row.active_context), backendDeliveryStatus: row.backend_delivery_status,
    };
  }
  async getAttendanceSession(id, client = this.pool) {
    const r = await client.query("SELECT * FROM attendance_sessions WHERE id=$1", [id]);
    if (!r.rows[0]) return null;
    const tasks = await client.query(
      `SELECT id,stage,status,scheduled_at AS "scheduledAt",delivery_status AS "deliveryStatus",dispatch_generation AS "dispatchGeneration"
       FROM attendance_stage_tasks WHERE assignment_session_id=$1`, [id],
    );
    return this.attachStageTasks(this.mapSession(r.rows[0]), tasks.rows);
  }
  async getAttendanceStageTask(id) {
    const result = await this.pool.query(
      `SELECT t.id,t.assignment_session_id,t.organization_id,t.stage,t.status,t.scheduled_at,
              t.active_context,t.delivery_status,t.delivery_response,t.delivered_at,
              s.external_assignment_id,s.session_status,s.language,s.metadata
       FROM attendance_stage_tasks t JOIN attendance_sessions s ON s.id=t.assignment_session_id
       WHERE t.id=$1`, [id],
    );
    const row = result.rows[0];
    if (!row) return null;
    const attempts = await this.pool.query(
      `SELECT id,status,attempt_number,scheduled_at,answered_at,ended_at,recording_object_key
       FROM attendance_call_attempts WHERE session_id=$1 AND stage=$2 ORDER BY attempt_number`,
      [row.assignment_session_id, row.stage],
    );
    const context = json(row.active_context) || {};
    return {
      id: row.id,
      assignmentSessionId: row.assignment_session_id,
      organizationId: row.organization_id,
      assignmentId: row.external_assignment_id,
      stage: row.stage,
      status: row.status,
      scheduledAt: row.scheduled_at,
      nextCallAt: row.status === "follow_up" ? context.nextCallAt || null : null,
      reportedAt: context.reportedAt || null,
      deliveryStatus: row.delivery_status,
      deliveryResponse: json(row.delivery_response),
      deliveredAt: row.delivered_at,
      sessionStatus: row.session_status,
      language: row.language,
      timeZone: json(row.metadata)?.timeZone || process.env.APP_TIMEZONE || "Asia/Kolkata",
      callAttempts: attempts.rows.map((attempt) => ({
        id: attempt.id, status: attempt.status, attemptNumber: attempt.attempt_number,
        scheduledAt: attempt.scheduled_at, answeredAt: attempt.answered_at,
        endedAt: attempt.ended_at, recordingAvailable: Boolean(attempt.recording_object_key),
      })),
    };
  }

  // A source-only row has no task UUID. Resolve it from the current snapshot,
  // never from client-supplied phone numbers or fabricated attendance timings.
  async prepareUnqueuedAthulyaRetry(organizationId,{scheduleId,caregiverId,stage,scheduledAt}){
    const conflict=message=>Object.assign(new Error(message),{status:409});
    const {rows}=await this.pool.query("SELECT raw_source_data FROM athulya_schedules WHERE id=$1 AND organization_id=$2 AND source_present",[scheduleId,organizationId]);
    if(!rows[0]) throw conflict("Schedule is no longer present in Athulya. Refresh the list.");
    const raw=json(rows[0].raw_source_data),[item]=sourceRecords([raw]);
    const status=String(raw.schedule_status||"").trim().toLowerCase().replace(/[\s-]+/g,"_");
    if(["cancelled","canceled"].includes(status)) throw conflict("The source schedule is closed because it is cancelled.");
    const caregiver=item.caregivers.find(c=>c.id===caregiverId);
    if(!caregiver || ["cancelled","canceled"].includes(String(caregiver.status||"").trim().toLowerCase())) throw conflict("Caregiver assignment is cancelled.");
    const timing=resolveCaregiverTiming(item,caregiver);
    const at=stage==="check_in"?timing.scheduledStartAt:timing.scheduledEndAt;
    const now=new Date();
    if(!at || !sameTimestamp(at,scheduledAt) || Date.parse(at)>now.getTime() || localDateInTimeZone(new Date(at))!==localDateInTimeZone(now)) throw conflict("Only a due, current-day source duty can be recovered. Refresh the list.");
    const [staff,patientRecord,settings]=await Promise.all([this.getActiveStaffDirectoryRecord(organizationId,caregiverId),this.getActivePatientDirectoryRecord(organizationId,String(raw.patient_id||"").trim()),this.getOrganizationCallSettings(organizationId)]);
    // Resolve the same route used by regular ingestion before making a source-only session.
    const connection=process.env.NATIVE_TASKS_ENABLED==="true" || process.env.ENVIRONMENT==="qa"
      ? await resolveAthulyaConnection(this,organizationId) : null;
    const {normalizeIndianMobile}=require("../../domain/attendance/phone-number");
    const phone=normalizeIndianMobile(caregiver.phone);
    if(!staff || !phone || phone!==normalizeIndianMobile(staff.phoneNumber)) throw conflict("Current caregiver phone is missing or inconsistent. Sync schedules first.");
    const fromNumber=resolveAttendanceCallerId(settings);
    if(!fromNumber) throw conflict("Configure a caller ID before retrying.");
    const patient=patientRecord||{id:String(raw.patient_id||"").trim(),name:String(raw.client_name||"").trim(),phoneNumber:"",address:String(raw.patient_address||"").trim(),language:"ta",patientUhid:String(raw.patient_uhid||"").trim(),branch:String(raw.branch||"").trim()};
    const result=await this.createAthulyaAttendanceSession({organizationId,scheduleId:String(raw.schedule_id||"").trim(),schedulePk:String(raw.schedule_pk||"").trim(),caregiverId,staff,patient,fromNumber,
      scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,language:String(staff.language||patient.language||"ta").trim().toLowerCase(),sourceStatus:status,requireCurrentSource:true,onlyIfNoHistory:true,
      metadata:{careManagerId:String(raw.care_manager_id||"").trim(),careManagerName:String(raw.care_manager_name||"").trim(),careManagerPhone:String(raw.care_manager_phone||"").trim(),noCaregiverAssigned:false,athulyaScheduleDate:item.scheduleDate,...(connection?{athulyaConnectionMode:connection.mode}:{}),branch:String(raw.branch||"").trim(),serviceName:String(raw.service_name||"").trim(),vendorCompany:String(raw.vendor_company||"ATHULYA").trim()||"ATHULYA"}});
    const task=stage==="check_in"?result.session?.checkInTask:result.session?.checkOutTask;
    if(!task?.id) throw conflict("An attendance session already exists or the source changed. Refresh or review attendance history before retrying.");
    return task.id;
  }

  // Explicit, review-only verification of a completed Athulya duty. The
  // original attendance task and recorded outcome are never reopened or edited.
  // A current snapshot, exact occurrence, recipient and stage time are required.
  async inspectClosedDutyVerification(organizationId, taskId, scheduledAt, client, ignoreAttemptId = null) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 7341)",[organizationId]);
    const {rows}=await client.query(
      `SELECT t.id AS task_id,t.stage,t.status AS task_status,t.scheduled_at,t.dispatch_generation,s.*,
        source.raw_source_data,
        (SELECT e.event_type FROM attendance_audit_events e WHERE e.session_id=s.id
          AND e.event_type IN ('attendance.athulya_schedule_completed','attendance.athulya_schedule_cancelled',
            'attendance.care_manager_cancelled','attendance.athulya_schedule_replaced','attendance.athulya_timing_unassigned','attendance.athulya_schedule_removed')
          ORDER BY e.created_at DESC,e.id DESC LIMIT 1) AS closure_event
       FROM attendance_stage_tasks t JOIN attendance_sessions s ON s.id=t.assignment_session_id
       JOIN athulya_schedules source ON source.organization_id=s.organization_id AND source.source_present
         AND source.athulya_schedule_id=s.external_assignment_id
         AND source.athulya_schedule_pk=COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')
         AND source.schedule_date=COALESCE((s.assignment_metadata->>'athulyaScheduleDate')::date,
           (COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE 'Asia/Kolkata')::date)
       WHERE t.id=$1 AND t.organization_id=$2 AND s.organization_id=$2 FOR UPDATE OF s,t`,
      [taskId,organizationId]);
    const row=rows[0];
    const blocked=reason=>({taskId,sessionId:row?.id||null,stage:row?.stage||null,eligible:false,reason});
    if(!row || row.session_status!=="cancelled" || row.closure_event!=="attendance.athulya_schedule_completed"
      || row.call_provider!=="sarvam" || (process.env.CALL_PROVIDER||"sarvam")!=="sarvam") return blocked("manual_verification_requires_source_completion");
    const metadata=json(row.assignment_metadata)||{}, raw=json(row.raw_source_data)||{};
    if(metadata.source!=="athulya_schedule_sync" || metadata.noCaregiverAssigned===true
      || !["completed","complete"].includes(String(raw.schedule_status||"").trim().toLowerCase())) return blocked("source_not_retryable");
    const [item]=sourceRecords([raw]);
    const caregiver=item.caregivers.find(c=>c.id===metadata.athulyaCaregiverId);
    const {normalizeIndianMobile}=require("../../domain/attendance/phone-number");
    const phone=normalizeIndianMobile(caregiver?.phone);
    const employee=json(row.employee)||{}, patient=json(row.patient)||{};
    if(!caregiver || !phone || phone!==normalizeIndianMobile(employee.phoneNumber)
      || String(employee.id||"")!==String(caregiver.id)
      || String(patient.id||"")!==String(raw.patient_id||"").trim()
      || ["cancelled","canceled"].includes(String(caregiver.status||"").trim().toLowerCase())) return blocked("manual_verification_identity_changed");
    const timing=resolveCaregiverTiming(item,caregiver);
    const currentAt=row.stage==="check_in"?timing.scheduledStartAt:timing.scheduledEndAt;
    if(!currentAt || !sameTimestamp(currentAt,scheduledAt)) return blocked("manual_verification_timing_changed");
    if(Date.parse(currentAt)>Date.now()) return blocked("task_not_due");
    // Restrict manual re-verification of completed source duties, including
    // the placement-time recheck. Use effective caregiver checkout, not the
    // selected date or check-in, so overnight and multi-day duties are safe.
    const checkoutAt=Date.parse(timing.scheduledEndAt || "");
    if(!Number.isFinite(checkoutAt) || Date.now()>checkoutAt+86_400_000) return blocked("manual_verification_window_expired");
    const historicalTimingChanged=!sameTimestamp(row.scheduled_at,currentAt);
    if(["confirmed","completed"].includes(row.task_status) && !historicalTimingChanged) return blocked("attendance_already_confirmed");
    if(!["review","scheduled","unresolved","missed","not_answered","failed","confirmed","completed"].includes(row.task_status)) return blocked("task_not_retryable");
    const other=await client.query(`SELECT 1 FROM attendance_sessions s WHERE s.organization_id=$1 AND s.id<>$2
       AND s.external_assignment_id=$3 AND s.assignment_metadata->>'source'='athulya_schedule_sync'
       AND COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')=$4
       AND s.assignment_metadata->>'athulyaCaregiverId'=$5
       AND COALESCE(s.assignment_metadata->>'athulyaScheduleDate',(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE 'Asia/Kolkata')::date::text)=$6 LIMIT 1`,
      [organizationId,row.id,row.external_assignment_id,metadata.athulyaSchedulePk||"",caregiver.id,item.scheduleDate]);
    if(other.rowCount) return blocked("manual_verification_multiple_sessions");
    const attempts=await client.query(
      `SELECT a.id,a.stage,a.call_target_role,a.attempt_number,a.status,a.provider_call_id,a.raw_provider_event,a.answered_at,a.ended_at,
         EXISTS(SELECT 1 FROM outbound_call_slots slot WHERE slot.call_attempt_id=a.id AND ($2::boolean OR slot.expires_at>NOW())) AS reserved
       FROM attendance_call_attempts a WHERE a.session_id=$1 ORDER BY a.attempt_number DESC`,[row.id,process.env.NATIVE_TASKS_ENABLED==="true"]);
    const pending=attempts.rows.some(a=>a.id!==ignoreAttemptId && (a.reserved ||
      ["scheduled","placing","starting","calling","ringing","answered","inprogress","timeoutunknown"].includes(String(a.status).toLowerCase().replace(/[ _-]/g,""))
      || (a.status==="placement_failed" && !confirmedLegacyAllowlistFailure(a))));
    if(pending) return blocked("retry_already_pending");
    if(!ignoreAttemptId){
      const jobs=await client.query(`SELECT 1 FROM attendance_jobs WHERE job_type='place_call'
        AND payload->>'sessionId'=$1 AND (status IN ('queued','running') OR dispatch_state IN ('pending','legacy_unverified')) LIMIT 1`,[row.id]);
      if(jobs.rowCount) return blocked("retry_already_pending");
    }
    const context={scheduledStartAt:timing.scheduledStartAt,scheduledEndAt:timing.scheduledEndAt,
      historicalScheduledAt:isoOrNull(row.scheduled_at),scheduledAt:currentAt,historicalTimingChanged,
      sourceDate:item.scheduleDate,sourceScheduleId:row.external_assignment_id,caregiverId:caregiver.id};
    return {taskId,sessionId:row.id,stage:row.stage,eligible:true,reason:null,context,
      nextAttemptNumber:attempts.rows.filter(a=>a.stage===row.stage && (!a.call_target_role||a.call_target_role==="employee"))
        .reduce((max,a)=>Math.max(max,Number(a.attempt_number)||0),0)+1,dispatchGeneration:Number(row.dispatch_generation||0)};
  }

  // Record the request as review evidence, not as a queued call. Never
  // reopen a closed duty or overwrite confirmed attendance or a newer attempt.
  async recordManualVerificationCallback(attempt, callbackAt, client) {
    const row = await client.query(
      `SELECT s.id FROM attendance_sessions s
       JOIN attendance_stage_tasks t ON t.assignment_session_id=s.id
       WHERE s.id=$1 AND s.organization_id=$2 AND t.id=$3 AND t.stage=$4
         AND s.session_status='cancelled' AND t.status IN ('review','follow_up')
         AND NOT EXISTS (SELECT 1 FROM attendance_call_attempts a
           WHERE a.session_id=s.id AND a.stage=t.stage AND a.call_target_role='employee'
             AND a.attempt_number>$5)
       FOR UPDATE OF s,t`,
      [attempt.sessionId,attempt.organizationId,attempt.manualVerification.taskId,attempt.stage,attempt.attemptNumber],
    );
    if (!row.rowCount) return false;
    await this.setStageStatus(attempt.sessionId,attempt.stage,"review",{
      reason:"manual_verification_requires_review",callAttemptId:attempt.id,
      lastCallbackAt:callbackAt,requestedCallbackAt:callbackAt,
      nextCallAt:null,callbackSchedulingStatus:"requires_review",
    },client);
    return true;
  }

  async createClosedDutyVerification({organizationId,task,actorId,client}) {
    const r=await client.query(`INSERT INTO attendance_call_attempts
      (organization_id,session_id,stage,attempt_number,call_target_role,scheduled_at,status,consecutive_no_answer_before)
      VALUES($1,$2,$3,$4,'employee',NOW(),'scheduled',0) RETURNING id`,
      [organizationId,task.sessionId,task.stage,task.nextAttemptNumber]);
    const attemptId=r.rows[0]?.id;
    if(!attemptId) throw new Error("Could not create manual verification attempt");
    await client.query(`INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
      VALUES($1,$2,'attendance.manual_verification_requested',$3::jsonb)`,
      [organizationId,task.sessionId,JSON.stringify({...task.context,taskId:task.taskId,stage:task.stage,callAttemptId:attemptId,
        requestedBy:actorId,expiresAt:new Date(Date.now()+30*60_000).toISOString()})]);
    return {attemptId,attemptNumber:task.nextAttemptNumber};
  }

  async markClosedDutyVerificationPlacing(id) {
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const attempt=await this.getCallAttempt(id,client), authorization=attempt?.manualVerification;
      if(!authorization || attempt.status!=="scheduled" || attempt.providerCallId){await client.query("COMMIT");return false;}
      const task=await this.inspectClosedDutyVerification(attempt.organizationId,authorization.taskId,authorization.scheduledAt,client,id);
      const valid=task.eligible && task.sessionId===attempt.sessionId && task.stage===attempt.stage
        && Date.parse(authorization.expiresAt)>Date.now()
        && sameTimestamp(task.context.scheduledStartAt,authorization.scheduledStartAt)
        && sameTimestamp(task.context.scheduledEndAt,authorization.scheduledEndAt)
        && task.context.sourceDate===authorization.sourceDate && task.context.caregiverId===authorization.caregiverId;
      const r=await client.query("UPDATE attendance_call_attempts SET status=$2,updated_at=NOW() WHERE id=$1 AND status='scheduled' AND provider_call_id IS NULL RETURNING id",[id,valid?"placing":"cancelled"]);
      if(!valid && r.rowCount){
        await client.query("DELETE FROM outbound_call_slots WHERE call_attempt_id=$1",[id]);
        await client.query("DELETE FROM provider_dispatch_leases WHERE call_attempt_id=$1",[id]);
      }
      await client.query("COMMIT");
      return valid && r.rowCount===1;
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }

  async inspectAttendanceTaskRetries(organizationId, taskIds, client = this.pool) {
    const results = [];
    for (const taskId of taskIds) {
      const taskResult = await client.query(
        `SELECT t.id,t.assignment_session_id,t.stage,t.status,t.scheduled_at,
                NULLIF(t.active_context->>'nextCallAt','')::timestamptz AS next_call_at,
                s.session_status,s.organization_id,s.external_assignment_id,s.assignment_metadata,s.scheduled_start_at,s.scheduled_end_at,s.employee,s.patient,s.check_in_status,s.active_context,t.dispatch_generation
         FROM attendance_stage_tasks t
         JOIN attendance_sessions s ON s.id=t.assignment_session_id
         WHERE t.id=$1 AND t.organization_id=$2 AND s.organization_id=$2
         FOR UPDATE OF t,s`,
        [taskId, organizationId],
      );
      const task = taskResult.rows[0];
      if (!task) {
        results.push({ taskId, eligible: false, reason: "task_not_found" });
        continue;
      }

      const [attemptsResult, pendingJobsResult] = await Promise.all([
        client.query(
          `SELECT a.id,a.attempt_number,a.status,a.provider_call_id,a.call_target_role,a.raw_provider_event,a.answered_at,a.ended_at,
             EXISTS(SELECT 1 FROM outbound_call_slots slot WHERE slot.call_attempt_id=a.id
               AND ($4::boolean OR slot.expires_at>NOW())) AS reserved
           FROM attendance_call_attempts a
           WHERE a.organization_id=$1 AND a.session_id=$2 AND a.stage=$3
           ORDER BY a.attempt_number DESC,a.created_at DESC,a.id DESC`,
          [organizationId, task.assignment_session_id, task.stage, process.env.NATIVE_TASKS_ENABLED === "true"],
        ),
        client.query(
          `SELECT 1 FROM attendance_jobs
           WHERE job_type='place_call' AND (status IN ('queued','running') OR dispatch_state IN ('pending','legacy_unverified'))
             AND payload->>'sessionId'=$1 AND payload->>'stage'=$2
           LIMIT 1`,
          [task.assignment_session_id, task.stage],
        ),
      ]);
      const attempts = attemptsResult.rows;
      const employeeAttempts=attempts.filter(a=>!a.call_target_role||a.call_target_role==="employee");
      const latest = employeeAttempts[0] || null;
      const latestStatus = String(latest?.status || "").toLowerCase().replaceAll(/[_-]/g, " ");
      const taskStatus = String(task.status || "").toLowerCase().replaceAll(/[_-]/g, " ");
      const scheduledAt = new Date(task.scheduled_at).getTime();
      const nextCallAt = task.next_call_at ? new Date(task.next_call_at).getTime() : null;
      const pendingAttempt = attempts.find((attempt) =>
        ["scheduled", "placing", "starting", "calling", "ringing", "answered", "in progress", "inprogress", "timeout unknown"].includes(
          String(attempt.status).toLowerCase().replaceAll(/[_-]/g, " "),
        )) || null;
      const ambiguousPlacementWithProviderId = latestStatus === "placement failed" && Boolean(latest?.provider_call_id);
      const retryableTask = task.scheduled_at != null && task.status !== 'not_assigned' && Number.isFinite(scheduledAt) && scheduledAt < Date.now()
        && !["confirmed", "completed", "cancelled", "canceled", "processing", "calling", "in progress"].includes(taskStatus);
      const sourceCurrent = await this.athulyaSessionTimingCurrent(task,client,task.stage);
      const recoveredCheckout = task.stage === "check_out" &&
        json(task.active_context)?.overnightCheckoutRecovery?.source === "premature_completion";
      // Recovered checkouts may belong to a Completed source duty. Only
      // known pre-provider rejections may bypass its normal retry restriction;
      // never use absence of a provider ID as evidence of non-placement.
      const recoveredPlacementFailed = recoveredCheckout && latestStatus === "placement failed";
      const checkoutContext = json(task.active_context)?.checkOut || {};
      const safeRecoveredRetry = recoveredPlacementFailed &&
        confirmedLegacyAllowlistFailure(latest) &&
        checkoutContext.reason === "dev_recipient_not_allowlisted" &&
        checkoutContext.callAttemptId === latest.id &&
        !checkoutContext.reportedAt && Date.now() <= scheduledAt + 86_400_000 &&
        !attempts.some(a => a.reserved || (a.status === "placement_failed" && !confirmedLegacyAllowlistFailure(a)));
      const managerOnly=json(task.assignment_metadata)?.noCaregiverAssigned===true;
      const reason = !sourceCurrent || managerOnly ? "source_not_retryable" : !["active", "exception"].includes(String(task.session_status || "").toLowerCase())
        ? "session_not_retryable"
        : nextCallAt != null && Number.isFinite(nextCallAt) && nextCallAt > Date.now() ? "retry_scheduled_in_future"
          : !retryableTask ? "task_not_retryable"
            : ambiguousPlacementWithProviderId ? "provider_call_already_exists"
              : pendingAttempt || pendingJobsResult.rowCount ? "retry_already_pending"
                : recoveredPlacementFailed && !safeRecoveredRetry ? "placement_reconciliation_required"
                  : null;
      results.push({
        taskId: task.id,
        sessionId: task.assignment_session_id,
        stage: task.stage,
        status: task.status,
        latestAttemptId: latest?.id || null,
        latestAttemptStatus: latest?.status || null,
        latestProviderCallId: latest?.provider_call_id || null,
        hasPendingAttempt: Boolean(pendingAttempt),
        hasPendingJob: pendingJobsResult.rowCount > 0,
        nextAttemptNumber: employeeAttempts.reduce((max, attempt) => Math.max(max, Number(attempt.attempt_number) || 0), 0) + 1,
        dispatchGeneration:Number(task.dispatch_generation||0),
        eligible: !reason,
        reason,
      });
    }
    return results;
  }
  async createAttendanceTaskRetry({ organizationId, taskId, sessionId, stage, attemptNumber, actorId, client }) {
    const attemptResult = await client.query(
      `INSERT INTO attendance_call_attempts
         (organization_id,session_id,stage,attempt_number,call_target_role,scheduled_at,status,consecutive_no_answer_before)
       VALUES ($1,$2,$3,$4,'employee',NOW(),'scheduled',0)
       RETURNING id`,
      [organizationId, sessionId, stage, attemptNumber],
    );
    const attemptId = attemptResult.rows[0]?.id;
    if (!attemptId) throw new Error("Could not create the attendance retry attempt");
    const stageColumn = stage === "check_in" ? "check_in_status" : "check_out_status";
    const stageKey = stage === "check_in" ? "checkIn" : "checkOut";
    await client.query(
      `UPDATE attendance_sessions SET ${stageColumn}='retry',
         active_context=jsonb_set(active_context,ARRAY[$2],COALESCE(active_context-> $2,'{}'::jsonb) || $3::jsonb,true),
         updated_at=NOW()
       WHERE id=$1 AND organization_id=$4`,
      [sessionId, stageKey, JSON.stringify({ status: "retry", reason: "admin_task_retry", nextCallAt: null }), organizationId],
    );
    await client.query(
      `UPDATE attendance_stage_tasks SET status='retry',active_context=active_context || $2::jsonb,updated_at=NOW()
       WHERE id=$1 AND organization_id=$3`,
      [taskId, JSON.stringify({ status: "retry", reason: "admin_task_retry", nextCallAt: null }), organizationId],
    );
    await client.query(
      `INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
       VALUES ($1,$2,'attendance.task_retry_requested',$3::jsonb)`,
      [organizationId, sessionId, JSON.stringify({ taskId, stage, attemptNumber, callAttemptId: attemptId, requestedBy: actorId, reason: "admin_task_retry" })],
    );
    return { attemptId, attemptNumber };
  }
  maskPhone(value) {
    const phone = String(value || "");
    if (!phone) return null;
    const last = phone.replace(/\D/g, "").slice(-4);
    return last ? `•••• ${last}` : "••••";
  }
  mapAttendanceSummary(row) {
    const session = this.mapSession(row);
    const context = session.activeContext || {};
    const employee = session.employee || {};
    const patient = session.patient || {};
    return {
      sessionId: session.id,
      assignmentId: session.assignmentId,
      scheduleVersion: session.scheduleVersion,
      athulyaSchedulePk: session.metadata?.source === 'athulya_schedule_sync' ? session.metadata.athulyaSchedulePk || '' : undefined,
      athulyaScheduleDate: session.metadata?.source === 'athulya_schedule_sync' ? session.metadata.athulyaScheduleDate || localDateInTimeZone(new Date(session.scheduledStartAt||session.scheduledEndAt)) : undefined,
      language: session.language,
      employee: { id: employee.id || null, name: employee.name || "Unknown staff", companyName: employee.companyName || "ATHULYA", phoneMasked: this.maskPhone(employee.phoneNumber) },
      patient: { id: patient.id || null, name: patient.name || "Unknown patient" },
      scheduledStartAt: session.scheduledStartAt,
      scheduledEndAt: session.scheduledEndAt,
      checkIn: {
        status: session.checkInStatus,
        reportedAt: context.checkIn?.reportedAt || null,
        nextCallAt: ["follow_up", "retry", "escalated"].includes(session.checkInStatus) ? context.checkIn?.nextCallAt || null : null,
        careManagerAttemptNumber: Number(context.checkIn?.careManagerAttemptNumber || 0),
        careManagerMaxAttempts: Number(context.checkIn?.careManagerMaxAttempts || 0),
      },
      checkOut: {
        status: session.checkOutStatus,
        reportedAt: context.checkOut?.reportedAt || null,
        nextCallAt: ["follow_up", "retry", "escalated"].includes(session.checkOutStatus) ? context.checkOut?.nextCallAt || null : null,
        careManagerAttemptNumber: Number(context.checkOut?.careManagerAttemptNumber || 0),
        careManagerMaxAttempts: Number(context.checkOut?.careManagerMaxAttempts || 0),
      },
      stageReasons: { checkIn: context.checkIn?.reason || null, checkOut: context.checkOut?.reason || null },
      stageReportedFutureTimes: {
        checkIn: context.checkIn?.reportedFutureTime || null,
        checkOut: context.checkOut?.reportedFutureTime || null,
      },
      sessionStatus: session.sessionStatus,
      closure: session.sessionStatus === "cancelled" ? json(row.session_closure) || null : null,
      backendDeliveryStatus: session.backendDeliveryStatus,
      callAttemptCount: Number(row.call_attempt_count || 0),
      checkInAttemptCount: Number(row.check_in_attempt_count || 0),
      checkOutAttemptCount: Number(row.check_out_attempt_count || 0),
      checkInCareManagerAttemptCount: Number(row.check_in_care_manager_attempt_count || 0),
      checkOutCareManagerAttemptCount: Number(row.check_out_care_manager_attempt_count || 0),
      metadata: session.metadata || {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  async listAttendanceSessions(organizationId, { search = "", status = "all", limit = 100, offset = 0, fromDate = null, toDate = null, careManagerExternalId = null, dateMode = "stage" } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const safeOffset = Math.max(Number(offset) || 0, 0);
    const timezone = process.env.APP_TIMEZONE || "Asia/Kolkata";
    const r = await this.pool.query(
      `SELECT s.*, CASE WHEN s.session_status='cancelled' THEN (SELECT jsonb_build_object('eventType', e.event_type, 'sourceStatus', e.event_data->>'sourceStatus', 'closedAt', e.created_at, 'completionBeforeScheduledEnd', COALESCE((e.event_data->>'completionBeforeScheduledEnd')::boolean, e.event_type='attendance.athulya_schedule_completed' AND e.created_at<s.scheduled_end_at))
          FROM attendance_audit_events e
          WHERE e.session_id=s.id AND e.organization_id=s.organization_id
            AND e.event_type IN ('attendance.athulya_schedule_completed','attendance.athulya_schedule_cancelled','attendance.care_manager_cancelled','attendance.athulya_schedule_replaced','attendance.athulya_timing_unassigned')
          ORDER BY e.created_at DESC LIMIT 1) END AS session_closure, COUNT(a.id)::int AS call_attempt_count,
         COUNT(a.id) FILTER (WHERE a.stage='check_in' AND a.call_target_role='employee')::int AS check_in_attempt_count,
         COUNT(a.id) FILTER (WHERE a.stage='check_out' AND a.call_target_role='employee')::int AS check_out_attempt_count,
         COUNT(a.id) FILTER (WHERE a.stage='check_in' AND a.call_target_role='care_manager')::int AS check_in_care_manager_attempt_count,
         COUNT(a.id) FILTER (WHERE a.stage='check_out' AND a.call_target_role='care_manager')::int AS check_out_care_manager_attempt_count
       FROM attendance_sessions s
       LEFT JOIN attendance_call_attempts a ON a.session_id=s.id
       WHERE s.organization_id=$1
         AND ($2='' OR s.id::text ILIKE '%'||$2||'%' OR s.external_assignment_id ILIKE '%'||$2||'%'
              OR COALESCE(s.employee->>'name','') ILIKE '%'||$2||'%' OR COALESCE(s.employee->>'id','') ILIKE '%'||$2||'%'
              OR COALESCE(s.patient->>'name','') ILIKE '%'||$2||'%' OR COALESCE(s.patient->>'id','') ILIKE '%'||$2||'%')
         AND ($3='all' OR s.check_in_status=$3 OR s.check_out_status=$3 OR s.session_status=$3)
         AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$6))
         AND (CASE WHEN $10::boolean THEN
           (
             (($7::date IS NULL OR COALESCE(s.scheduled_end_at,s.scheduled_start_at) >= ($7::date::timestamp AT TIME ZONE $9))
             AND ($8::date IS NULL OR COALESCE(s.scheduled_start_at,s.scheduled_end_at) < (($8::date + 1)::timestamp AT TIME ZONE $9)))
             OR EXISTS (
               SELECT 1 FROM athulya_schedules src
               JOIN athulya_schedule_caregivers cg ON cg.schedule_id=src.id
               WHERE s.assignment_metadata->>'source'='athulya_schedule_sync'
                 AND src.organization_id=s.organization_id AND src.source_present
                 AND src.athulya_schedule_id=s.external_assignment_id
                 AND src.athulya_schedule_pk=COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')
                 AND src.schedule_date::text=COALESCE(s.assignment_metadata->>'athulyaScheduleDate',(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE $9)::date::text)
                 AND cg.athulya_caregiver_id=s.assignment_metadata->>'athulyaCaregiverId'
                 AND src.patient_external_id=s.patient->>'id'
                 -- A visible source duty is a group, not a collection of
                 -- independently date-filtered caregiver rows. Retain every
                 -- assigned caregiver's history for this exact occurrence.
                 AND ($8::date IS NULL OR src.schedule_date <= $8::date)
                 AND ($7::date IS NULL OR
                   CASE WHEN src.end_time LIKE '____-__-__T%'
                     THEN (src.end_time::timestamptz AT TIME ZONE $9)::date
                     ELSE src.schedule_date END >= $7::date
                   OR EXISTS (
                     SELECT 1 FROM athulya_schedule_caregivers overlapping
                     WHERE overlapping.schedule_id=src.id
                       AND GREATEST(overlapping.effective_start_at,overlapping.effective_end_at)
                         >= ($7::date::timestamp AT TIME ZONE $9)
                   ))
             )
           )
         ELSE (($7::date IS NULL AND $8::date IS NULL) OR EXISTS (
           SELECT 1 FROM attendance_stage_tasks stage_date
           WHERE stage_date.assignment_session_id=s.id
             AND ($7::date IS NULL OR stage_date.scheduled_at >= ($7::date::timestamp AT TIME ZONE $9))
             AND ($8::date IS NULL OR stage_date.scheduled_at < (($8::date + 1)::timestamp AT TIME ZONE $9))
         )) END)
       GROUP BY s.id ORDER BY GREATEST(s.scheduled_start_at,s.scheduled_end_at) DESC,s.id LIMIT $4 OFFSET $5`,
      [organizationId, String(search || "").trim(), status, safeLimit, safeOffset, careManagerExternalId || null, fromDate, toDate, timezone, dateMode === "overlap"],
    );
    return r.rows.map((row) => this.mapAttendanceSummary(row));
  }

  async countAttendanceSessions(organizationId, { fromDate = null, toDate = null, careManagerExternalId = null } = {}) {
    const timezone = process.env.APP_TIMEZONE || "Asia/Kolkata";
    const { rows } = await this.pool.query(
      `SELECT COUNT(*)::int AS total FROM attendance_sessions s
       WHERE s.organization_id=$1
         AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$2))
         AND (($3::date IS NULL AND $4::date IS NULL) OR EXISTS (
           SELECT 1 FROM attendance_stage_tasks stage_date
           WHERE stage_date.assignment_session_id=s.id
             AND ($3::date IS NULL OR stage_date.scheduled_at >= ($3::date::timestamp AT TIME ZONE $5))
             AND ($4::date IS NULL OR stage_date.scheduled_at < (($4::date + 1)::timestamp AT TIME ZONE $5))
         ))`,
      [organizationId, careManagerExternalId || null, fromDate, toDate, timezone],
    );
    return Number(rows[0]?.total || 0);
  }
  async getIntegrationDelivery(organizationId, options) { return integrationMonitoring.getIntegrationDelivery(this.pool, organizationId, options); }
  async listIntegrationDelivery(organizationId, options) { return integrationMonitoring.listIntegrationDelivery(this.pool, organizationId, options); }
  async getIntegrationActivity(organizationId) { return integrationMonitoring.getIntegrationActivity(this.pool, organizationId); }
  async getPerformanceAnalytics(organizationId, options) { return callAnalytics.getPerformanceAnalytics(this.pool, organizationId, options); }
  async getCallAnalytics(organizationId, options) { return callAnalytics.getCallAnalytics(this.pool, organizationId, options); }
  async listCallAnalytics(organizationId, options) { return callAnalytics.listCallAnalytics(this.pool, organizationId, options); }
  async getLiveCallQueue(organizationId) { return callAnalytics.getLiveCallQueue(this.pool, organizationId); }
  async getOperationsSummary(organizationId, { careManagerExternalId = null } = {}) {
    const timezone = process.env.APP_TIMEZONE || "Asia/Kolkata";
    const [sessions, calls, jobs, workforce] = await Promise.all([
      this.pool.query(
        `WITH bounds AS (SELECT date_trunc('day', NOW() AT TIME ZONE $2) AT TIME ZONE $2 AS day_start)
         SELECT
           COUNT(*) FILTER (WHERE
             (scheduled_start_at >= bounds.day_start AND scheduled_start_at < bounds.day_start + INTERVAL '1 day')
             OR (scheduled_end_at >= bounds.day_start AND scheduled_end_at < bounds.day_start + INTERVAL '1 day')
           )::int AS scheduled_today,
           COUNT(*) FILTER (WHERE check_in_status='confirmed' AND scheduled_start_at >= bounds.day_start AND scheduled_start_at < bounds.day_start + INTERVAL '1 day')::int AS check_ins_confirmed,
           COUNT(*) FILTER (WHERE check_out_status='confirmed' AND scheduled_end_at >= bounds.day_start AND scheduled_end_at < bounds.day_start + INTERVAL '1 day')::int AS check_outs_confirmed,
           COUNT(*) FILTER (WHERE check_in_status IN ('scheduled','calling','processing','retry','follow_up','escalated') AND scheduled_start_at >= bounds.day_start AND scheduled_start_at < bounds.day_start + INTERVAL '1 day')::int AS check_ins_pending,
           COUNT(*) FILTER (WHERE check_out_status IN ('scheduled','calling','processing','retry','follow_up','escalated') AND scheduled_end_at >= bounds.day_start AND scheduled_end_at < bounds.day_start + INTERVAL '1 day')::int AS check_outs_pending,
           COUNT(*) FILTER (WHERE check_in_status IN ('not_answered','unresolved','missed','review') OR check_out_status IN ('not_answered','unresolved','missed','review'))::int AS exceptions
           ,COUNT(*) FILTER (WHERE session_status='completed')::int AS completed_schedules
         FROM attendance_sessions s CROSS JOIN bounds WHERE s.organization_id=$1 AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$3))`, [organizationId, timezone, careManagerExternalId || null],
      ),
      this.pool.query(
        `WITH bounds AS (SELECT date_trunc('day', NOW() AT TIME ZONE $2) AT TIME ZONE $2 AS day_start)
         SELECT COUNT(*)::int AS calls_today,
           COUNT(*) FILTER (WHERE LOWER(REPLACE(REPLACE(REPLACE(status,'-',''),'_',''),' ','')) IN ('ringing','inprogress','answered'))::int AS active_calls,
           COUNT(*) FILTER (WHERE LOWER(status)='completed')::int AS completed_calls,
           COALESCE(AVG(duration_seconds) FILTER (WHERE duration_seconds IS NOT NULL),0)::int AS average_duration_seconds
         FROM attendance_call_attempts a CROSS JOIN bounds WHERE a.organization_id=$1 AND a.created_at >= bounds.day_start AND a.created_at < bounds.day_start + INTERVAL '1 day' AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM attendance_sessions s JOIN athulya_schedules aps ON aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id WHERE s.id=a.session_id AND aps.care_manager_external_id=$3))`, [organizationId, timezone, careManagerExternalId || null],
      ),
      this.pool.query("SELECT COUNT(*)::int AS waiting FROM attendance_jobs j JOIN attendance_sessions s ON j.payload->>'sessionId'=s.id::text WHERE s.organization_id=$1 AND j.job_type='place_call' AND j.status='queued' AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$2))", [organizationId, careManagerExternalId || null]),
      this.pool.query(
        `SELECT (SELECT COUNT(*)::int FROM staff_directory WHERE organization_id=$1 AND active=TRUE) AS caregivers,
          (SELECT COUNT(*)::int FROM patient_directory WHERE organization_id=$1 AND active=TRUE) AS patients,
          (SELECT COUNT(*)::int FROM athulya_care_managers WHERE organization_id=$1 AND active=TRUE AND ($2::text IS NULL OR athulya_care_manager_id=$2)) AS care_managers,
          (SELECT COUNT(*)::int FROM athulya_schedules WHERE organization_id=$1 AND source_present AND LOWER(TRIM(schedule_status))='completed' AND ($2::text IS NULL OR care_manager_external_id=$2)) AS imported_completed_schedules`, [organizationId, careManagerExternalId || null],
      ),
    ]);
    const s = sessions.rows[0] || {};
    const c = calls.rows[0] || {};
    return {
      scheduledToday: s.scheduled_today || 0,
      checkInsConfirmed: s.check_ins_confirmed || 0,
      checkOutsConfirmed: s.check_outs_confirmed || 0,
      checkInsPending: s.check_ins_pending || 0,
      checkOutsPending: s.check_outs_pending || 0,
      exceptions: s.exceptions || 0,
      completedSchedules: workforce.rows[0]?.imported_completed_schedules ?? s.completed_schedules ?? 0,
      callsToday: c.calls_today || 0,
      activeCalls: c.active_calls || 0,
      completedCalls: c.completed_calls || 0,
      averageDurationSeconds: c.average_duration_seconds || 0,
      callsWaiting: jobs.rows[0]?.waiting || 0,
      maxConcurrentCalls: Number(process.env.MAX_CONCURRENT_CALLS) || 20,
      careManagers: workforce.rows[0]?.care_managers || 0,
      caregivers: workforce.rows[0]?.caregivers || 0,
      patients: workforce.rows[0]?.patients || 0,
    };
  }
  async createStaffDirectoryRecord(organizationId, person, client = this.pool) {
    const { rows } = await client.query(
      `INSERT INTO staff_directory (organization_id,external_id,name,company_name,phone_number,address,language)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (organization_id,external_id) DO NOTHING
       RETURNING external_id,name,company_name,phone_number,address,language`,
      [organizationId, person.id, person.name, person.companyName?.trim() || "ATHULYA", person.phoneNumber, person.address, person.language || "en"],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id, name: row.name, companyName: row.company_name?.trim() || "ATHULYA", phoneNumber: row.phone_number,
      phoneMasked: this.maskPhone(row.phone_number), address: row.address, language: row.language,
      patientName: "Unassigned", patientId: null, dutyStatus: "unassigned", assignmentId: "—", sessionId: "", scheduledStartAt: null, scheduledEndAt: null,
    } : null;
  }

  async getActiveStaffDirectoryRecord(organizationId, externalId) {
    const { rows } = await this.pool.query(
      `SELECT external_id,name,company_name,phone_number,address,language,branch
       FROM staff_directory
       WHERE organization_id=$1 AND external_id=$2 AND active=TRUE
       LIMIT 1`,
      [organizationId, externalId],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id,
      name: row.name,
      companyName: row.company_name?.trim() || "ATHULYA",
      phoneNumber: row.phone_number,
      address: row.address || "",
      language: row.language || "ta",
      branch: row.branch || "",
    } : null;
  }

  async updateStaffDirectoryRecord(organizationId, person) {
    const { rows } = await this.pool.query(
      `INSERT INTO staff_directory (organization_id,external_id,name,company_name,phone_number,address,language,active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE)
       ON CONFLICT (organization_id,external_id) DO UPDATE SET
         name=EXCLUDED.name, company_name=EXCLUDED.company_name, phone_number=EXCLUDED.phone_number, address=EXCLUDED.address,
         language=EXCLUDED.language, active=TRUE, updated_at=NOW()
       RETURNING external_id,name,company_name,phone_number,address,language`,
      [organizationId, person.id, person.name, person.companyName?.trim() || "ATHULYA", person.phoneNumber, person.address, person.language || "en"],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id, name: row.name, companyName: row.company_name?.trim() || "ATHULYA", phoneNumber: row.phone_number,
      phoneMasked: this.maskPhone(row.phone_number), address: row.address, language: row.language,
      patientName: "Unassigned", patientId: null, dutyStatus: "unassigned", assignmentId: "—", sessionId: "", scheduledStartAt: null, scheduledEndAt: null,
    } : null;
  }

  async createPatientDirectoryRecord(organizationId, patient, client = this.pool) {
    const { rows } = await client.query(
      `INSERT INTO patient_directory (organization_id,external_id,name,phone_number,address,language,care_category,hub)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (organization_id,external_id) DO NOTHING
       RETURNING external_id,name,phone_number,address,language,care_category,hub`,
      [organizationId, patient.id, patient.name, patient.phoneNumber || null, patient.address,
        patient.language || "en", patient.careCategory || "", patient.hub || ""],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id, name: row.name, phoneNumber: row.phone_number, address: row.address,
      patientUhid: row.athulya_patient_uhid || "", branch: row.branch || "",
      language: row.language, assignedStaff: "Unassigned", employeeId: null,
      careCategory: row.care_category || "Not specified", hub: row.hub || "Not specified",
      locationVerification: "not_integrated", status: "unassigned",
    } : null;
  }

  async getActivePatientDirectoryRecord(organizationId, externalId) {
    const { rows } = await this.pool.query(
      `SELECT external_id,name,phone_number,address,language,athulya_patient_uhid,branch
       FROM patient_directory
       WHERE organization_id=$1 AND external_id=$2 AND active=TRUE
       LIMIT 1`,
      [organizationId, externalId],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id,
      name: row.name,
      phoneNumber: row.phone_number,
      address: row.address || "",
      language: row.language || "ta",
      patientUhid: row.athulya_patient_uhid || "",
      branch: row.branch || "",
    } : null;
  }

  async updatePatientDirectoryRecord(organizationId, patient) {
    const { rows } = await this.pool.query(
      `INSERT INTO patient_directory (organization_id,external_id,name,phone_number,address,language,care_category,hub,active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)
       ON CONFLICT (organization_id,external_id) DO UPDATE SET
         name=EXCLUDED.name, phone_number=EXCLUDED.phone_number, address=EXCLUDED.address,
         language=EXCLUDED.language, care_category=EXCLUDED.care_category, hub=EXCLUDED.hub,
         active=TRUE, updated_at=NOW()
       RETURNING external_id,name,phone_number,address,language,care_category,hub`,
      [organizationId, patient.id, patient.name, patient.phoneNumber || null, patient.address,
        patient.language || "en", patient.careCategory || "", patient.hub || ""],
    );
    const row = rows[0];
    return row ? {
      id: row.external_id, name: row.name, phoneNumber: row.phone_number, address: row.address,
      patientUhid: row.athulya_patient_uhid || "", branch: row.branch || "",
      language: row.language, assignedStaff: "Unassigned", employeeId: null,
      careCategory: row.care_category || "Not specified", hub: row.hub || "Not specified",
      locationVerification: "not_integrated", status: "unassigned",
    } : null;
  }

  async listStaffDirectory(organizationId, { search = "", status = "all", limit = 100, careManagerExternalId = null } = {}) {
    const [profiles, sessions] = await Promise.all([
      this.pool.query(
        `SELECT external_id,name,company_name,phone_number,address,language,branch FROM staff_directory
         WHERE organization_id=$1 AND active=TRUE ORDER BY lower(name)`,
        [organizationId],
      ),
      this.listAttendanceSessions(organizationId, { limit: 500, careManagerExternalId }),
    ]);
    const records = new Map();
    for (const row of profiles.rows) {
      records.set(row.external_id, {
        id: row.external_id, name: row.name, companyName: row.company_name?.trim() || "ATHULYA", branch: row.branch || "", phoneNumber: row.phone_number,
        phoneMasked: this.maskPhone(row.phone_number), address: row.address || "", language: row.language,
        patientName: "Unassigned", patientId: null, dutyStatus: "unassigned", assignmentId: "—", sessionId: "", scheduledStartAt: null, scheduledEndAt: null,
      });
    }
    for (const session of sessions) {
      const person = session.employee;
      const key = person.id || person.name;
      if (!key) continue;
      const previous = records.get(key);
      const state = session.sessionStatus === "active" ? "on duty" : session.sessionStatus;
      records.set(key, {
        id: key,
        name: previous?.name || person.name,
        companyName: previous?.companyName?.trim() || person.companyName?.trim() || "ATHULYA",
        branch: previous?.branch || "",
        phoneNumber: previous?.phoneNumber || person.phoneNumber || null,
        phoneMasked: previous?.phoneMasked || this.maskPhone(person.phoneNumber),
        address: previous?.address || person.address || "",
        language: previous?.language || session.language,
        patientName: session.patient.name,
        patientId: session.patient.id,
        dutyStatus: state,
        assignmentId: session.assignmentId,
        sessionId: session.sessionId,
        scheduledStartAt: session.scheduledStartAt,
        scheduledEndAt: session.scheduledEndAt,
      });
    }
    const visibleStaff = new Set(sessions.flatMap((session) => [session.employee?.id, session.employee?.name]).filter(Boolean));
    return [...records.values()]
      .filter((record) => (status === "all" || status === record.dutyStatus)
        && (!search || `${record.id} ${record.name} ${record.companyName} ${record.patientName} ${record.address}`.toLowerCase().includes(search.toLowerCase())))
      .slice(0, Math.min(Number(limit) || 100, 500));
  }

  async listPatientDirectory(organizationId, { search = "", status = "all", limit = 100, careManagerExternalId = null } = {}) {
    const schedulePatientsQuery = careManagerExternalId
      ? this.pool.query(
        `SELECT DISTINCT patient_external_id FROM athulya_schedules
         WHERE organization_id=$1 AND care_manager_external_id=$2`,
        [organizationId, careManagerExternalId],
      )
      : Promise.resolve({ rows: [] });
    const [profiles, sessions, schedulePatients] = await Promise.all([
      this.pool.query(
        `SELECT external_id,name,phone_number,address,language,care_category,hub,athulya_patient_uhid,branch FROM patient_directory
         WHERE organization_id=$1 AND active=TRUE ORDER BY lower(name)`,
        [organizationId],
      ),
      this.listAttendanceSessions(organizationId, { limit: 500, careManagerExternalId }),
      schedulePatientsQuery,
    ]);
    const records = new Map();
    for (const row of profiles.rows) {
      records.set(row.external_id, {
        id: row.external_id, name: row.name, patientUhid: row.athulya_patient_uhid || "", branch: row.branch || "", phoneNumber: row.phone_number, address: row.address || "",
        language: row.language, assignedStaff: "Unassigned", employeeId: null,
        careCategory: row.care_category || "Not specified", hub: row.hub || "Not specified",
        locationVerification: "not_integrated", status: "unassigned",
      });
    }
    for (const session of sessions) {
      const patient = session.patient;
      const key = patient.id || patient.name;
      if (!key) continue;
      const previous = records.get(key);
      const metadata = session.metadata || {};
      records.set(key, {
        id: key,
        name: previous?.name || patient.name,
        patientUhid: previous?.patientUhid || "",
        branch: previous?.branch || metadata.branch || "",
        phoneNumber: previous?.phoneNumber || patient.phoneNumber || null,
        address: previous?.address || patient.address || "",
        language: previous?.language || session.language,
        assignedStaff: session.employee.name,
        employeeId: session.employee.id,
        careCategory: previous?.careCategory !== "Not specified" && previous?.careCategory ? previous.careCategory : metadata.careCategory || "Not specified",
        hub: previous?.hub !== "Not specified" && previous?.hub ? previous.hub : metadata.hub || "Not specified",
        locationVerification: "not_integrated",
        status: session.sessionStatus,
      });
    }
    const visiblePatients = new Set([
      ...sessions.flatMap((session) => [session.patient?.id, session.patient?.name]).filter(Boolean),
      ...schedulePatients.rows.map((row) => row.patient_external_id).filter(Boolean),
    ]);
    return [...records.values()]
      .filter((record) => (!careManagerExternalId || visiblePatients.has(record.id) || visiblePatients.has(record.name)))
      .filter((record) => (status === "all" || status === record.status)
        && (!search || `${record.id} ${record.name} ${record.assignedStaff} ${record.address}`.toLowerCase().includes(search.toLowerCase())))
      .slice(0, Math.min(Number(limit) || 100, 500));
  }
  async listSupervisionQueue(organizationId, { search = "", severity = "all", limit = 100, careManagerExternalId = null } = {}) {
    const sessions = await this.listAttendanceSessions(organizationId, { limit: 500, careManagerExternalId });
    const items = [];
    for (const session of sessions) {
      for (const stage of ["checkIn", "checkOut"]) {
        const stageState = session[stage].status;
        if (!["not_answered", "escalated", "unresolved", "missed", "review"].includes(stageState)) continue;
        const critical = stageState === "not_answered" || stageState === "unresolved" || stageState === "missed";
        const reason = session.stageReasons?.[stage] || (critical ? "No answer retry limit reached" : "Attendance detail needs operations review");
        const item = { id: `${session.sessionId}:${stage}`, sessionId: session.sessionId, assignmentId: session.assignmentId,
          employee: session.employee, patient: session.patient, stage: stage === "checkIn" ? "check_in" : "check_out",
          status: stageState, severity: critical ? "critical" : "high", reason,
          reportedTime: session.stageReportedFutureTimes?.[stage] || null,
          callAttemptCount: session.callAttemptCount, scheduledAt: stage === "checkIn" ? session.scheduledStartAt : session.scheduledEndAt,
          updatedAt: session.updatedAt };
        if ((severity === "all" || item.severity === severity) && (!search || `${item.assignmentId} ${item.employee.name} ${item.patient.name} ${item.reason}`.toLowerCase().includes(search.toLowerCase()))) items.push(item);
      }
    }
    return items.slice(0, Math.min(Number(limit) || 100, 500));
  }
  async listDueFollowUpCalls(limit = 100) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const sql = [
      "WITH followups AS (",
      "SELECT t.id AS task_id,t.assignment_session_id AS session_id,t.organization_id,t.stage,t.active_context AS stage_context",
      "FROM attendance_stage_tasks t JOIN attendance_sessions s ON s.id=t.assignment_session_id WHERE t.status IN ('follow_up','retry','escalated') AND s.session_status NOT IN ('completed','cancelled')",
      ")",
      "SELECT f.task_id, f.session_id, f.organization_id, f.stage, f.stage_context->>'reason' AS reason, f.stage_context->>'nextCallAt' AS due_at,",
      "COALESCE(NULLIF(f.stage_context->>'careManagerMaxAttempts','')::int,0) AS care_manager_max_attempts,",
      "CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END AS call_target_role,",
      "COALESCE((SELECT MAX(a.attempt_number) FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage AND a.call_target_role=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END),0)::int AS max_call_attempt,",
      "COALESCE((SELECT MAX((j.payload->>'attemptNumber')::int) FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND COALESCE(j.payload->>'callTargetRole','employee')=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END),0)::int AS max_job_attempt,",
      "(SELECT j.id FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND COALESCE(j.payload->>'callTargetRole','employee')=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END AND j.status='queued' ORDER BY j.run_at,j.created_at LIMIT 1) AS queued_job_id,",
      "(SELECT (j.payload->>'attemptNumber')::int FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND COALESCE(j.payload->>'callTargetRole','employee')=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END AND j.status='queued' ORDER BY j.run_at,j.created_at LIMIT 1) AS queued_attempt_number,",
      "EXISTS(SELECT 1 FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND COALESCE(j.payload->>'callTargetRole','employee')=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END AND j.status='running') AS has_running_job,",
      "EXISTS(SELECT 1 FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND j.dispatch_state IN ('pending','legacy_unverified')) AS has_pending_dispatch,",
      "(SELECT COALESCE(a.consecutive_no_answer_before,0)::int FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage AND a.call_target_role=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END ORDER BY a.attempt_number DESC,a.created_at DESC LIMIT 1) AS last_no_answer_before,",
      "(SELECT LOWER(REPLACE(REPLACE(REPLACE(a.status,'-',''),'_',''),' ','')) FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage AND a.call_target_role=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END ORDER BY a.attempt_number DESC,a.created_at DESC LIMIT 1) AS last_attempt_status",
      "FROM followups f",
      "WHERE NULLIF(f.stage_context->>'nextCallAt','') IS NOT NULL AND (f.stage_context->>'nextCallAt')::timestamptz <= NOW()",
      "AND NOT EXISTS(SELECT 1 FROM attendance_call_attempts a WHERE a.session_id=f.session_id AND a.stage=f.stage AND a.call_target_role=CASE WHEN f.stage_context->>'status'='escalated' THEN 'care_manager' ELSE 'employee' END AND a.ended_at IS NULL AND LOWER(REPLACE(REPLACE(REPLACE(a.status,'-',''),'_',''),' ','')) IN ('placing','starting','ringing','calling','answered','inprogress','timeoutunknown'))",
      "AND NOT EXISTS(SELECT 1 FROM attendance_jobs j WHERE j.job_type='place_call' AND j.payload->>'sessionId'=f.session_id::text AND j.payload->>'stage'=f.stage AND j.dispatch_state IN ('pending','legacy_unverified'))",
      "ORDER BY (f.stage_context->>'nextCallAt')::timestamptz LIMIT $1",
    ].join(" ");
    const { rows } = await this.pool.query(sql, [safeLimit]);
    return rows.map((row) => ({
      taskId: row.task_id,
      sessionId: row.session_id,
      organizationId: row.organization_id,
      stage: row.stage,
      callTargetRole: row.call_target_role,
      careManagerMaxAttempts: Number(row.care_manager_max_attempts) || 0,
      reason: row.reason,
      dueAt: row.due_at,
      maxCallAttempt: Number(row.max_call_attempt) || 0,
      maxJobAttempt: Number(row.max_job_attempt) || 0,
      queuedJobId: row.queued_job_id || null,
      queuedAttemptNumber: row.queued_attempt_number == null ? null : Number(row.queued_attempt_number),
      hasRunningJob: row.has_running_job === true,
      hasPendingDispatch: row.has_pending_dispatch === true,
      lastNoAnswerBefore: Number(row.last_no_answer_before) || 0,
      lastAttemptStatus: row.last_attempt_status || null,
    }));
  }

  async listPendingCareManagerEscalations(limit = 100) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const { rows } = await this.pool.query(
      `SELECT id::text AS "sessionId",stage FROM (
         SELECT s.id,'check_in'::text AS stage,s.updated_at AS updated_at,
           s.active_context->'checkIn' AS stage_context
         FROM attendance_sessions s WHERE s.session_status<>'cancelled' AND s.check_in_status='not_answered'
         UNION ALL
         SELECT s.id,'check_out'::text AS stage,s.updated_at AS updated_at,
           s.active_context->'checkOut' AS stage_context
         FROM attendance_sessions s WHERE s.session_status<>'cancelled' AND s.check_out_status='not_answered'
       ) pending
       WHERE COALESCE(stage_context->>'careManagerNotified','false')<>'true'
         AND COALESCE(NULLIF(stage_context->>'careManagerEscalationAttempts',''),'0')::int=0
       ORDER BY updated_at LIMIT $1`, [safeLimit],
    );
    return rows;
  }

  async listAttendanceLedger(organizationId, { search = "", limit = 100, careManagerExternalId = null } = {}) {
    const sessions = await this.listAttendanceSessions(organizationId, { search, status: "completed", limit, careManagerExternalId });
    return sessions.filter((session) => session.checkIn.status === "confirmed" && session.checkOut.status === "confirmed");
  }
  async getCallCenterData(organizationId, { careManagerExternalId = null } = {}) {
    const [active, retries] = await Promise.all([
      this.pool.query(
        `SELECT a.id AS attempt_id,a.provider_call_id,a.stage,a.status,a.attempt_number,a.call_target_role,a.answered_at,a.created_at,
                s.id AS session_id,s.external_assignment_id,s.language,s.employee->>'id' AS employee_id,
                s.employee->>'name' AS employee_name,s.patient->>'name' AS patient_name,
                s.patient->>'id' AS patient_id,s.active_context
         FROM attendance_call_attempts a JOIN attendance_sessions s ON s.id=a.session_id
         WHERE a.organization_id=$1 AND LOWER(REPLACE(REPLACE(REPLACE(a.status,'-',''),'_',''),' ','')) IN ('ringing','inprogress','answered') AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$2))
         ORDER BY a.created_at DESC LIMIT 100`, [organizationId, careManagerExternalId || null],
      ),
      this.pool.query(
        `SELECT j.id,j.run_at,j.payload->>'stage' AS stage,j.payload->>'attemptNumber' AS attempt_number,
                COALESCE(j.payload->>'callTargetRole','employee') AS call_target_role,
                s.id AS session_id,s.external_assignment_id,s.language,s.employee->>'id' AS employee_id,
                s.employee->>'name' AS employee_name,s.patient->>'name' AS patient_name
         FROM attendance_jobs j JOIN attendance_sessions s ON j.payload->>'sessionId'=s.id::text
         WHERE s.organization_id=$1 AND j.job_type='place_call' AND j.status='queued' AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM athulya_schedules aps WHERE aps.organization_id=s.organization_id AND aps.athulya_schedule_id=s.external_assignment_id AND aps.care_manager_external_id=$2))
         ORDER BY j.run_at LIMIT 100`, [organizationId, careManagerExternalId || null],
      ),
    ]);
    return {
      activeCalls: active.rows.map((row) => ({ attemptId: row.attempt_id, callId: row.provider_call_id, sessionId: row.session_id,
        assignmentId: row.external_assignment_id, stage: row.stage, status: row.status, attemptNumber: row.attempt_number, callTargetRole: row.call_target_role,
        employee: { id: row.employee_id, name: row.employee_name }, patient: { id: row.patient_id, name: row.patient_name },
        language: row.language, startedAt: row.answered_at || row.created_at })),
      retryQueue: retries.rows.map((row) => ({ jobId: row.id, sessionId: row.session_id, assignmentId: row.external_assignment_id,
        stage: row.stage, attemptNumber: Number(row.attempt_number) || 1, callTargetRole: row.call_target_role, runAt: row.run_at, language: row.language,
        employee: { id: row.employee_id, name: row.employee_name }, patient: { name: row.patient_name } })),
      maxConcurrentCalls: Number(process.env.MAX_CONCURRENT_CALLS) || 20,
    };
  }

  async listScheduledAthulyaCallItems(organizationId, { date, timeZone = process.env.APP_TIMEZONE || "Asia/Kolkata" }) {
    const { rows } = await this.pool.query(
      `SELECT s.id AS session_id,t.id AS task_id,s.external_assignment_id AS assignment_id,
        s.assignment_metadata->>'athulyaSchedulePk' AS schedule_pk,
        COALESCE(s.assignment_metadata->>'athulyaScheduleDate',(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE $3)::date::text) AS schedule_date,
        s.assignment_metadata->>'athulyaCaregiverId' AS caregiver_id,
        s.employee->>'name' AS caregiver_name,s.patient->>'name' AS patient_name,
        t.stage,t.status AS task_status,t.scheduled_at,t.delivery_status,s.session_status,
        CASE WHEN s.session_status='cancelled' THEN (SELECT jsonb_build_object('eventType', e.event_type, 'sourceStatus', e.event_data->>'sourceStatus', 'closedAt', e.created_at, 'completionBeforeScheduledEnd', COALESCE((e.event_data->>'completionBeforeScheduledEnd')::boolean, e.event_type='attendance.athulya_schedule_completed' AND e.created_at<s.scheduled_end_at))
          FROM attendance_audit_events e
          WHERE e.session_id=s.id AND e.organization_id=s.organization_id
            AND e.event_type IN ('attendance.athulya_schedule_completed','attendance.athulya_schedule_cancelled','attendance.care_manager_cancelled','attendance.athulya_schedule_replaced','attendance.athulya_timing_unassigned')
          ORDER BY e.created_at DESC LIMIT 1) END AS session_closure,
        NULLIF(t.active_context->>'nextCallAt','')::timestamptz AS next_call_at,
        job.id AS queue_job_id,job.status AS queue_job_status,job.run_at AS queue_run_at,
        job.attempt_number AS queued_attempt_number,
        active.status AS active_call_status,active.attempt_number AS active_attempt_number,active.created_at AS active_started_at,
        attempts.attempt_count,attempts.latest_attempt_number,attempts.latest_attempt_status,
        attempts.latest_attempt_id,attempts.latest_allowlist_rejected,
        s.active_context->'overnightCheckoutRecovery'->>'source'='premature_completion' AS recovered_overnight_checkout,
        s.active_context->'checkOut'->>'reason' AS checkout_reason,
        s.active_context->'checkOut'->>'callAttemptId' AS checkout_attempt_id,
        s.active_context->'checkOut'->>'reportedAt' AS checkout_reported_at
       FROM attendance_sessions s
       JOIN attendance_stage_tasks t ON t.assignment_session_id=s.id
       LEFT JOIN LATERAL (
         SELECT j.id,CASE WHEN j.status='done' THEN 'queued' ELSE j.status END AS status,j.run_at,j.payload->>'attemptNumber' AS attempt_number
         FROM attendance_jobs j
         WHERE j.job_type='place_call' AND j.payload->>'taskId'=t.id::text
           AND (j.status IN ('queued','running') OR j.dispatch_state IN ('pending','legacy_unverified'))
         ORDER BY j.run_at,j.created_at LIMIT 1
       ) job ON TRUE
       LEFT JOIN LATERAL (
         SELECT a.status,a.attempt_number,a.created_at
         FROM attendance_call_attempts a
         WHERE a.session_id=s.id AND a.stage=t.stage
           AND LOWER(REPLACE(REPLACE(REPLACE(a.status,'-',''),'_',''),' ','')) IN ('ringing','inprogress','answered','placing','starting','calling')
         ORDER BY a.created_at DESC LIMIT 1
       ) active ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS attempt_count,MAX(a.attempt_number)::int AS latest_attempt_number,
           (ARRAY_AGG(a.status ORDER BY a.attempt_number DESC,a.created_at DESC,a.id DESC))[1] AS latest_attempt_status,
           (ARRAY_AGG(a.id ORDER BY a.attempt_number DESC,a.created_at DESC,a.id DESC))[1] AS latest_attempt_id,
           (ARRAY_AGG(a.status='placement_failed' AND a.provider_call_id IS NULL AND a.answered_at IS NULL
              AND a.ended_at IS NULL AND a.raw_provider_event->>'error'=$4 AND a.call_target_role='employee'
              ORDER BY a.attempt_number DESC,a.created_at DESC,a.id DESC))[1] AS latest_allowlist_rejected
         FROM attendance_call_attempts a WHERE a.session_id=s.id AND a.stage=t.stage
       ) attempts ON TRUE
       WHERE s.organization_id=$1
         AND s.assignment_metadata->>'source'='athulya_schedule_sync'
         AND EXISTS (SELECT 1 FROM athulya_schedules source WHERE source.organization_id=s.organization_id AND source.source_present
           AND source.athulya_schedule_id=s.external_assignment_id AND source.athulya_schedule_pk=COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')
           AND source.schedule_date=COALESCE((s.assignment_metadata->>'athulyaScheduleDate')::date,(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE $3)::date)
           AND (EXISTS(SELECT 1 FROM athulya_schedule_caregivers c WHERE c.schedule_id=source.id AND c.athulya_caregiver_id=s.assignment_metadata->>'athulyaCaregiverId')
             OR (s.assignment_metadata->>'noCaregiverAssigned'='true' AND NOT EXISTS(SELECT 1 FROM athulya_schedule_caregivers c WHERE c.schedule_id=source.id))))
         AND (
           (t.scheduled_at >= ($2::date::timestamp AT TIME ZONE $3)
            AND t.scheduled_at < (($2::date + 1)::timestamp AT TIME ZONE $3))
           OR EXISTS(SELECT 1 FROM athulya_schedules source JOIN athulya_schedule_caregivers c ON c.schedule_id=source.id
             WHERE source.organization_id=s.organization_id AND source.source_present
               AND source.athulya_schedule_id=s.external_assignment_id
               AND source.athulya_schedule_pk=COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')
               AND source.schedule_date=COALESCE((s.assignment_metadata->>'athulyaScheduleDate')::date,(COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE $3)::date)
               AND c.athulya_caregiver_id=s.assignment_metadata->>'athulyaCaregiverId'
               AND (CASE WHEN t.stage='check_in' THEN c.effective_start_at ELSE c.effective_end_at END) >= ($2::date::timestamp AT TIME ZONE $3)
               AND (CASE WHEN t.stage='check_in' THEN c.effective_start_at ELSE c.effective_end_at END) < (($2::date+1)::timestamp AT TIME ZONE $3))
           OR (
             t.scheduled_at < ($2::date::timestamp AT TIME ZONE $3)
             AND s.session_status NOT IN ('completed','cancelled')
             AND t.status NOT IN ('confirmed','completed','cancelled')
             AND COALESCE(job.run_at, NULLIF(t.active_context->>'nextCallAt','')::timestamptz) >= ($2::date::timestamp AT TIME ZONE $3)
             AND COALESCE(job.run_at, NULLIF(t.active_context->>'nextCallAt','')::timestamptz) < (($2::date + 1)::timestamp AT TIME ZONE $3)
           )
         )
         AND NOT (s.session_status='cancelled' AND COALESCE(attempts.attempt_count,0)=0 AND EXISTS (
           SELECT 1 FROM attendance_audit_events e WHERE e.session_id=s.id AND e.event_type='attendance.athulya_timing_unassigned'))
       ORDER BY (s.session_status='cancelled'),t.scheduled_at,s.employee->>'name',t.stage,s.updated_at DESC
       LIMIT 5000`,
      [organizationId,date,timeZone,LEGACY_ALLOWLIST_ERROR],
    );
    return rows.map((row) => ({
      sessionId: row.session_id, taskId: row.task_id, assignmentId: row.assignment_id, schedulePk: row.schedule_pk || "", scheduleDate: row.schedule_date,
      caregiverId: row.caregiver_id || "", caregiverName: row.caregiver_name || "Caregiver",
      patientName: row.patient_name || "", stage: row.stage, taskStatus: row.task_status,
      sessionStatus: row.session_status, closure: json(row.session_closure) || null,
      scheduledAt: row.scheduled_at, deliveryStatus: row.delivery_status,
      nextCallAt: row.next_call_at, queueJobId: row.queue_job_id || null,
      queueJobStatus: row.queue_job_status || null, queueRunAt: row.queue_run_at || null,
      queuedAttemptNumber: row.queued_attempt_number == null ? null : Number(row.queued_attempt_number),
      activeCallStatus: row.active_call_status || null,
      activeAttemptNumber: row.active_attempt_number == null ? null : Number(row.active_attempt_number),
      activeStartedAt: row.active_started_at || null, attemptCount: Number(row.attempt_count) || 0,
      latestAttemptNumber: row.latest_attempt_number == null ? null : Number(row.latest_attempt_number),
      latestAttemptStatus: row.latest_attempt_status || null,
      latestAllowlistRejected: row.latest_allowlist_rejected === true,
      recoveredCheckoutRetry: row.stage === "check_out" && row.recovered_overnight_checkout === true &&
        row.latest_allowlist_rejected === true && row.checkout_reason === "dev_recipient_not_allowlisted" &&
        row.checkout_attempt_id === row.latest_attempt_id && !row.checkout_reported_at &&
        ["active","exception"].includes(row.session_status) && row.task_status === "review",
    }));
  }

  async athulyaSessionTimingCurrent(session, client = this.pool, stage = null) {
    const metadata = json(session.assignment_metadata) || {};
    if (metadata.source !== "athulya_schedule_sync") return true;
    const snapshots = await client.query(
      `SELECT raw_source_data FROM athulya_schedules WHERE organization_id=$1 AND source_present
        AND athulya_schedule_id=$2 AND athulya_schedule_pk=$3
        AND schedule_date=COALESCE($4::date,($5::timestamptz AT TIME ZONE $6)::date) LIMIT 1`,
      [session.organization_id,session.external_assignment_id,metadata.athulyaSchedulePk || "",metadata.athulyaScheduleDate || null,session.scheduled_start_at||session.scheduled_end_at,process.env.APP_TIMEZONE || "Asia/Kolkata"],
    );
    const raw = json(snapshots.rows[0]?.raw_source_data);
    if (!raw) return false;
    const [item] = sourceRecords([raw]);
    const status = String(raw.schedule_status || "").trim().toLowerCase().replace(/[\s-]+/g,"_");
    if (["cancelled","canceled"].includes(status)) return false;
    let timing;
    if(metadata.noCaregiverAssigned===true){
      if(String(raw.care_manager_id||"").trim()!==String(metadata.careManagerId||"").trim() || String(raw.care_manager_phone||"").trim()!==String(metadata.careManagerPhone||"").trim()) return false;
      timing=resolveNoCaregiverTiming(item);
    }else{
      const caregiver=item.caregivers.find(c=>c.id===metadata.athulyaCaregiverId);
      if(!caregiver || ["cancelled","canceled"].includes(String(caregiver.status||"").trim().toLowerCase())) return false;
      timing=resolveCaregiverTiming(item,caregiver);
    }
    if(!timing) return false;
    if(stage==="check_in") return Boolean(timing.scheduledStartAt && sameTimestamp(timing.scheduledStartAt,session.scheduled_start_at));
    if(stage==="check_out") return Boolean(timing.scheduledEndAt && sameTimestamp(timing.scheduledEndAt,session.scheduled_end_at));
    return Boolean((timing.scheduledStartAt||timing.scheduledEndAt) && sameTimestamp(timing.scheduledStartAt,session.scheduled_start_at) && sameTimestamp(timing.scheduledEndAt,session.scheduled_end_at));
  }

  async createCallAttempt({ organizationId, sessionId, stage, attemptNumber, callTargetRole = "employee", scheduledAt, consecutiveNoAnswer = 0, maxConsecutiveNoAnswer = 3, maxTechnicalAttempts = 2, recoveringDispatch = false, stageGeneration }) {
    if (!["check_in","check_out"].includes(stage) || !["employee","care_manager"].includes(callTargetRole)
      || !Number.isSafeInteger(attemptNumber) || attemptNumber < 1) return null;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize all attempt creation for the assignment across replicas.
      // The same row lock also coordinates explicit administrative retries.
      const result = await client.query(
        "SELECT session_status,check_in_status,check_out_status,active_context,organization_id,external_assignment_id,assignment_metadata,scheduled_start_at,scheduled_end_at,employee,patient FROM attendance_sessions WHERE id=$1 AND organization_id=$2 FOR UPDATE",
        [sessionId, organizationId],
      );
      const session = result.rows[0];
      const stageStatus = session?.[stage === "check_in" ? "check_in_status" : "check_out_status"];
      const context = session?.active_context?.[stage === "check_in" ? "checkIn" : "checkOut"] || {};
      const allowed = session && !["completed","cancelled"].includes(session.session_status)
        && (callTargetRole === "care_manager" ? stageStatus === "escalated" : ["scheduled","retry","follow_up"].includes(stageStatus));
      if (!session || ["completed","cancelled"].includes(session.session_status)) {
        await client.query("COMMIT"); return null;
      }
      if (stageStatus==='not_assigned' || (json(session.assignment_metadata)?.source==='athulya_schedule_sync' && (stage==='check_in'?session.scheduled_start_at:session.scheduled_end_at)==null)) {
        await client.query("COMMIT"); return null;
      }
      const metadata=json(session.assignment_metadata)||{};
      if(metadata.source==="athulya_schedule_sync" && (stageGeneration!==undefined || (attemptNumber===1 && (callTargetRole==="employee" || metadata.noCaregiverAssigned===true)))){
        const task=await client.query("SELECT dispatch_generation FROM attendance_stage_tasks WHERE assignment_session_id=$1 AND stage=$2",[sessionId,stage]);
        if(!task.rowCount || Number(task.rows[0].dispatch_generation)!==Number(stageGeneration||0)){
          await client.query("COMMIT"); return null;
        }
      }
      if (!await this.athulyaSessionTimingCurrent(session,client,stage)) {
        await client.query("COMMIT"); return {blockedReason:"athulya_timing_requires_review"};
      }
      const existing = await client.query(
        `SELECT * FROM attendance_call_attempts WHERE session_id=$1 AND stage=$2
         ORDER BY attempt_number DESC,created_at DESC`, [sessionId, stage],
      );
      const latest = existing.rows.find(a => a.call_target_role === callTargetRole);
      const same = latest?.attempt_number === attemptNumber ? latest : null;
      // If a previous request lost its execution lease during placement,
      // absence of a provider ID is not proof that the provider never dialled.
      if (recoveringDispatch && same?.status === "placing" && !same.provider_call_id
        && ["calling","escalated","scheduled","retry","follow_up"].includes(stageStatus)) {
        await client.query("COMMIT"); return { id: same.id, blockedReason: "call_placement_reconciliation_required" };
      }
      if (same?.provider_call_id && !same.outcome && same.provider === "chiefvoice"
        && ["calling","escalated","processing"].includes(stageStatus)) {
        await client.query("COMMIT"); return { ...this.mapAttempt(same), shouldPlace: false };
      }
      if (!allowed || (context.nextCallAt && Date.parse(context.nextCallAt)>Date.now())) {
        await client.query("COMMIT"); return null;
      }
      const active = existing.rows.some(a => a.id !== same?.id &&
        ["scheduled","placing","starting","ringing","calling","answered","in-progress","in_progress","inprogress","timeout_unknown"].includes(a.status));
      if (active || (same && (same.status !== "scheduled" || same.provider_call_id))
        || (!same && attemptNumber !== (latest?.attempt_number || 0)+1)) {
        await client.query("COMMIT"); return null;
      }
      // Existing scheduled rows already own the retry budget (including an
      // administrative reset or provider rate-limit retry of this attempt).
      const count = same ? same.consecutive_no_answer_before || 0 : latest
        ? retryCountForStage({ reason: context.reason, lastAttemptStatus: latest.status, lastNoAnswerBefore: latest.consecutive_no_answer_before })
        : 0;
      if (count >= maxConsecutiveNoAnswer
        || (context.reason === "chiefvoice_call_failed_retry" && attemptNumber > maxTechnicalAttempts)) {
        await client.query("COMMIT"); return { blockedReason: "call_retry_budget_exhausted" };
      }
      if (same) {
        await client.query("COMMIT"); return { ...this.mapAttempt(same), shouldPlace: true };
      }
      const inserted = await client.query(
        `INSERT INTO attendance_call_attempts (organization_id,session_id,stage,attempt_number,call_target_role,scheduled_at,status,consecutive_no_answer_before)
         VALUES ($1,$2,$3,$4,$5,$6,'scheduled',$7)
         ON CONFLICT (session_id,stage,call_target_role,attempt_number) DO NOTHING RETURNING *`,
        [organizationId, sessionId, stage, attemptNumber, callTargetRole, scheduledAt, count],
      );
      await client.query("COMMIT");
      return inserted.rows[0] ? { ...this.mapAttempt(inserted.rows[0]), shouldPlace: true } : null;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async setSarvamWebhookTokenHash(callAttemptId, tokenHash) {
    await this.pool.query("UPDATE attendance_call_attempts SET sarvam_webhook_token_hash=$2,updated_at=NOW() WHERE id=$1", [callAttemptId, tokenHash]);
  }
  async setSarvamAttemptTargetPhone(callAttemptId, phoneNumber) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // The context endpoint is keyed by normalized phone. Protect it even
      // across distinct assignments/organizations calling the same recipient.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["sarvam-phone:" + phoneNumber]);
      const active = await client.query(
        `SELECT 1 FROM attendance_call_attempts WHERE target_phone_e164=$2 AND id<>$1
         AND (status IN ('placing','starting','ringing','calling','answered','in-progress','in_progress','inprogress','timeout_unknown')
           OR (status='placement_failed' AND EXISTS (SELECT 1 FROM outbound_call_slots slot WHERE slot.call_attempt_id=attendance_call_attempts.id AND slot.expires_at>NOW())))
         LIMIT 1`, [callAttemptId, phoneNumber],
      );
      if (active.rowCount) { await client.query("COMMIT"); return false; }
      const updated = await client.query(
        "UPDATE attendance_call_attempts SET target_phone_e164=$2,updated_at=NOW() WHERE id=$1 AND status='placing' RETURNING id",
        [callAttemptId, phoneNumber],
      );
      await client.query("COMMIT"); return updated.rowCount===1;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async setSarvamAgentVariables(callAttemptId, variables) {
    await this.pool.query("UPDATE attendance_call_attempts SET sarvam_agent_variables=$2::jsonb,updated_at=NOW() WHERE id=$1", [callAttemptId, JSON.stringify(variables)]);
  }
  async clearSarvamAgentContext(callAttemptId, client = this.pool) {
    await client.query(
      "UPDATE attendance_call_attempts SET sarvam_agent_variables=NULL,target_phone_e164=NULL,updated_at=NOW() WHERE id=$1 AND provider='sarvam'",
      [callAttemptId],
    );
  }
  async setSarvamInteractionId(callAttemptId, interactionId) {
    await this.pool.query("UPDATE attendance_call_attempts SET sarvam_interaction_id=$2,updated_at=NOW() WHERE id=$1", [callAttemptId, interactionId]);
  }
  async markSarvamRecordingAttempt(callAttemptId, error = null) {
    await this.pool.query(
      `UPDATE attendance_call_attempts SET sarvam_recording_attempts=sarvam_recording_attempts+1,
       sarvam_recording_last_error=$2,updated_at=NOW() WHERE id=$1`,
      [callAttemptId, error ? String(error.message || error).slice(0, 500) : null],
    );
  }
  async purgeExpiredTranscripts(limit = 500) {
    const result = await this.pool.query(
      `WITH expired AS (
         SELECT id FROM attendance_transcripts
         WHERE retention_expires_at IS NOT NULL AND retention_expires_at<=NOW()
         ORDER BY retention_expires_at FOR UPDATE SKIP LOCKED LIMIT $1
       )
       DELETE FROM attendance_transcripts t USING expired e WHERE t.id=e.id RETURNING t.id`, [limit],
    );
    return result.rowCount;
  }
  async getSarvamCallContextForPhone(phoneNumber) {
    const result = await this.pool.query(
      `SELECT a.id AS attempt_id,a.sarvam_agent_variables
       FROM attendance_call_attempts a JOIN attendance_sessions s ON s.id=a.session_id
       WHERE a.target_phone_e164=$1 AND a.status IN ('placing','starting')
         AND a.updated_at >= NOW()-INTERVAL '5 minutes'
       ORDER BY a.updated_at DESC LIMIT 2`, [phoneNumber],
    );
    if (result.rows.length !== 1) return null;
    const row = result.rows[0];
    return safeSarvamCallContext(row.sarvam_agent_variables);
  }
  async verifySarvamWebhookToken(callAttemptId, tokenHash) {
    const result = await this.pool.query("SELECT id FROM attendance_call_attempts WHERE id=$1 AND sarvam_webhook_token_hash=$2", [callAttemptId, tokenHash]);
    return result.rowCount === 1;
  }
  mapAttempt(row) {
    if (!row) return null;
    return { id: row.id, organizationId: row.organization_id, sessionId: row.session_id, stage: row.stage,
      attemptNumber: row.attempt_number, callTargetRole: row.call_target_role, providerCallId: row.provider_call_id,
      provider: row.provider, status: row.status, scheduledAt: row.scheduled_at, answeredAt: row.answered_at, endedAt: row.ended_at,
      consecutiveNoAnswerBefore: row.consecutive_no_answer_before || 0, recordingUrl: row.recording_url,
      recordingObjectKey: row.recording_object_key, recordingContentType: row.recording_content_type,
      sarvamInteractionId: row.sarvam_interaction_id || null,
      sarvamRecordingAttempts: row.sarvam_recording_attempts || 0,
      failure: json(row.raw_provider_event)?.failure || null,
      outcome: json(row.outcome), durationSeconds: row.duration_seconds, ...(row.manual_verification ? {manualVerification:json(row.manual_verification)} : {}) };
  }
  async getCallAttempt(id, client = this.pool) {
    const r = await client.query(`SELECT a.*,(SELECT e.event_data FROM attendance_audit_events e
      WHERE e.session_id=a.session_id AND e.event_type='attendance.manual_verification_requested'
        AND e.event_data->>'callAttemptId'=a.id::text ORDER BY e.created_at DESC LIMIT 1) AS manual_verification
      FROM attendance_call_attempts a WHERE a.id=$1`, [id]);
    return this.mapAttempt(r.rows[0]);
  }
  async getCallAttemptByProviderCallId(provider, providerCallId) {
    const r = await this.pool.query(
      "SELECT organization_id AS \"organizationId\" FROM attendance_call_attempts WHERE provider=$1 AND provider_call_id=$2 LIMIT 1",
      [provider, providerCallId],
    );
    return r.rows[0] || null;
  }
  async attachProviderCallId(id, providerCallId, response, provider = "chiefvoice") {
    const status = String(response?.status || "starting").toLowerCase();
    const safeInitial = { status, channel: response?.channel || null, direction: response?.direction || null };
    await this.pool.query(
      `UPDATE attendance_call_attempts SET provider=$4,provider_call_id=$2,status=$5,raw_provider_event=$3::jsonb,updated_at=NOW() WHERE id=$1`,
      [id, providerCallId, JSON.stringify(safeInitial), provider, status],
    );
  }
  async markCallPlacing(id) {
    const current = await this.pool.query("SELECT s.*,a.stage AS attempt_stage FROM attendance_sessions s JOIN attendance_call_attempts a ON a.session_id=s.id WHERE a.id=$1",[id]);
    const session = current.rows[0];
    if (!session) return false;
    if (["completed","cancelled"].includes(session.session_status) || !await this.athulyaSessionTimingCurrent(session,this.pool,session.attempt_stage)) {
      // Release only a still-unplaced attempt. A concurrent placement must
      // retain its provider slot and be reconciled normally.
      const stopped = await this.pool.query(
        "UPDATE attendance_call_attempts SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status='scheduled' AND provider_call_id IS NULL RETURNING id",[id]);
      if (stopped.rowCount) {
        await this.releaseOutboundCallSlot(id);
        await this.releaseProviderDispatchLease(id);
      }
      return false;
    }
    const r = await this.pool.query(
      `UPDATE attendance_call_attempts a SET status='placing',updated_at=NOW()
       FROM attendance_sessions s WHERE a.id=$1 AND a.status='scheduled' AND a.session_id=s.id
         AND s.session_status NOT IN ('completed','cancelled')
         AND CASE WHEN a.call_target_role='care_manager'
           THEN (CASE WHEN a.stage='check_in' THEN s.check_in_status ELSE s.check_out_status END)='escalated'
           ELSE (CASE WHEN a.stage='check_in' THEN s.check_in_status ELSE s.check_out_status END) IN ('scheduled','retry','follow_up')
         END RETURNING a.id`, [id],
    );
    return r.rowCount === 1;
  }
  async reserveOutboundCallSlot({ callAttemptId, organizationId, maxConcurrentCalls, maxConcurrentDispatches = 4, maxCallsPerSecond = 0.25, providerKey = "sarvam", ttlMinutes = 180 }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // A provider-scoped transaction lock serializes capacity checks across
      // replicas without coupling separate provider accounts to one quota.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [providerKey]);
      // In native mode an expired TTL is not proof the provider call ended.
      if (process.env.NATIVE_TASKS_ENABLED !== "true") await client.query("DELETE FROM outbound_call_slots WHERE expires_at <= NOW()");
      await client.query("DELETE FROM provider_dispatch_leases WHERE expires_at <= NOW()");
      const existing = await client.query("SELECT 1 FROM outbound_call_slots WHERE call_attempt_id=$1 AND provider_key=$2", [callAttemptId, providerKey]);
      if (existing.rowCount) {
        await client.query(
          `INSERT INTO provider_dispatch_leases(call_attempt_id,provider_key,expires_at)
           VALUES($1,$2,NOW()+INTERVAL '60 seconds') ON CONFLICT(call_attempt_id) DO UPDATE
           SET provider_key=EXCLUDED.provider_key,expires_at=EXCLUDED.expires_at`, [callAttemptId, providerKey],
        );
        await client.query("COMMIT");
        return true;
      }
      const count = await client.query("SELECT COUNT(*)::int AS active FROM outbound_call_slots WHERE provider_key=$1", [providerKey]);
      if (count.rows[0].active >= maxConcurrentCalls) { await client.query("COMMIT"); return false; }
      const dispatches = await client.query("SELECT COUNT(*)::int AS active FROM provider_dispatch_leases WHERE provider_key=$1 AND expires_at>NOW()", [providerKey]);
      if (dispatches.rows[0].active >= maxConcurrentDispatches) {
        await client.query("COMMIT");
        return { reserved: false, reason: "dispatch_capacity", retryAfterMs: 2_000 };
      }
      const rate = Number(maxCallsPerSecond);
      if (Number.isFinite(rate) && rate > 0) {
        await client.query(
          `INSERT INTO provider_dispatch_buckets(provider_key,available_tokens,updated_at)
           VALUES($1,1,NOW()) ON CONFLICT(provider_key) DO NOTHING`, [providerKey],
        );
        const bucket = await client.query(
          `SELECT available_tokens,EXTRACT(EPOCH FROM (NOW()-updated_at))::float8 AS elapsed_seconds
           FROM provider_dispatch_buckets WHERE provider_key=$1 FOR UPDATE`, [providerKey],
        );
        const tokens = Math.min(1, Number(bucket.rows[0].available_tokens) + Math.max(0, Number(bucket.rows[0].elapsed_seconds)) * rate);
        if (tokens < 1) {
          const retryAfterMs = Math.ceil(((1 - tokens) / rate) * 1000);
          await client.query(
            "UPDATE provider_dispatch_buckets SET available_tokens=$2,updated_at=NOW() WHERE provider_key=$1",
            [providerKey, tokens],
          );
          await client.query("COMMIT");
          return { reserved: false, retryAfterMs };
        }
        await client.query(
          "UPDATE provider_dispatch_buckets SET available_tokens=$2,updated_at=NOW() WHERE provider_key=$1",
          [providerKey, Math.max(0, tokens - 1)],
        );
      }
      await client.query(
        `INSERT INTO outbound_call_slots(call_attempt_id,organization_id,expires_at,provider_key)
         VALUES($1,$2,NOW()+($3 * INTERVAL '1 minute'),$4)`,
        [callAttemptId, organizationId, ttlMinutes, providerKey],
      );
      await client.query(
        `INSERT INTO provider_dispatch_leases(call_attempt_id,provider_key,expires_at)
         VALUES($1,$2,NOW()+INTERVAL '60 seconds') ON CONFLICT(call_attempt_id) DO UPDATE
         SET provider_key=EXCLUDED.provider_key,expires_at=EXCLUDED.expires_at`, [callAttemptId, providerKey],
      );
      await client.query("COMMIT");
      return process.env.NATIVE_TASKS_ENABLED === "true" ? { reserved: true, newReservation: true } : { reserved: true };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async releaseOutboundCallSlot(callAttemptId, client = this.pool) {
    await client.query("DELETE FROM outbound_call_slots WHERE call_attempt_id=$1", [callAttemptId]);
  }
  async releaseProviderDispatchLease(callAttemptId, client = this.pool) {
    await client.query("DELETE FROM provider_dispatch_leases WHERE call_attempt_id=$1", [callAttemptId]);
  }
  async getProviderCallCapacity(providerKey = "sarvam:default") {
    const result = await this.pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM outbound_call_slots WHERE provider_key=$1 AND expires_at>NOW()) AS active_calls,
         (SELECT COUNT(*)::int FROM provider_dispatch_leases WHERE provider_key=$1 AND expires_at>NOW()) AS active_dispatches`, [providerKey],
    );
    return { activeCalls: result.rows[0]?.active_calls || 0, activeDispatches: result.rows[0]?.active_dispatches || 0 };
  }
  async listNativeCallsNeedingVerification(limit=100) {
    const result=await this.pool.query(
      `SELECT a.id FROM attendance_call_attempts a JOIN outbound_call_slots s ON s.call_attempt_id=a.id
       WHERE a.provider='sarvam' AND a.ended_at IS NULL AND a.updated_at<NOW()-INTERVAL '20 minutes'
         AND NOT EXISTS (SELECT 1 FROM attendance_jobs j WHERE j.job_type='verify_call' AND j.payload->>'callAttemptId'=a.id::text)
       ORDER BY a.updated_at LIMIT $1`,[limit]);
    return result.rows;
  }
  async verifyNativeCallEnd({attemptId,providerCallId,endedAt},client) {
    // A real terminal webhook may win this race. Lock the attempt and never
    // fabricate a post-call outcome from analytics data alone.
    const result=await client.query(
      `UPDATE attendance_call_attempts SET status='timeout_unknown',ended_at=$3,
        raw_provider_event=COALESCE(raw_provider_event,'{}'::jsonb)||jsonb_build_object('analyticsEndVerified',true),
        updated_at=NOW()
        WHERE id=$1 AND provider='sarvam' AND provider_call_id=$2 AND ended_at IS NULL
        RETURNING id,session_id,stage`,[attemptId,providerCallId,endedAt]);
    if (!result.rowCount) return false;
    await this.releaseOutboundCallSlot(attemptId,client);
    await this.releaseProviderDispatchLease(attemptId,client);
    const row=result.rows[0];
    const session=await this.getAttendanceSession(row.session_id,client);
    const context=session?.activeContext?.[row.stage==="check_in"?"checkIn":"checkOut"];
    const stageStatus=row.stage==="check_in"?session?.checkInStatus:session?.checkOutStatus;
    if (context?.currentCallAttemptId===attemptId && ["calling","escalated"].includes(stageStatus)) {
      await this.setStageStatus(row.session_id,row.stage,"review",{reason:"sarvam_terminal_webhook_missing",callAttemptId:attemptId,nextCallAt:null},client);
    }
    return true;
  }

  async releaseUnusedNativeSlot(attemptId) {
    // A placement that never transitioned out of scheduled cannot own a
    // provider call. Never delete a placing/accepted/ambiguous reservation.
    await this.pool.query(`DELETE FROM outbound_call_slots s USING attendance_call_attempts a
      WHERE s.call_attempt_id=$1 AND a.id=s.call_attempt_id AND a.status='scheduled' AND a.provider_call_id IS NULL`,[attemptId]);
  }

  async expireStaleSarvamCalls({ olderThanMinutes = 20, limit = 100, client, callAttemptId = null }) {
    if (!client) throw new Error("A transaction is required for Sarvam timeout reconciliation");
    const result = await client.query(
      `WITH stale AS (
         SELECT id FROM attendance_call_attempts
         WHERE provider='sarvam' AND status IN ('starting','ringing') AND ended_at IS NULL
           AND updated_at<=NOW()-($1*INTERVAL '1 minute')
           AND ($3::uuid IS NULL OR id=$3)
         ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT $2
       )
       UPDATE attendance_call_attempts a SET status='timeout_unknown',
         raw_provider_event=COALESCE(a.raw_provider_event,'{}'::jsonb)
           || jsonb_build_object('staleCallTimeout',true,'requiresReconciliation',true),updated_at=NOW()
       FROM stale WHERE a.id=stale.id
       RETURNING a.id,a.session_id,a.stage,a.organization_id`, [olderThanMinutes, limit, callAttemptId],
    );
    for (const attempt of result.rows) {
      // Only the currently tracked attempt may change its attendance stage.
      // Do not regress a confirmed/cancelled stage or a newer call.
      const current = await client.query(
        `SELECT session_status,check_in_status,check_out_status,active_context
         FROM attendance_sessions WHERE id=$1 FOR UPDATE`, [attempt.session_id],
      );
      const session = current.rows[0];
      const status = session?.[attempt.stage === "check_in" ? "check_in_status" : "check_out_status"];
      const context = session?.active_context?.[attempt.stage === "check_in" ? "checkIn" : "checkOut"] || {};
      if (session && !["completed","cancelled"].includes(session.session_status)
        && ["calling","escalated"].includes(status) && context.currentCallAttemptId === attempt.id) {
        await this.setStageStatus(attempt.session_id, attempt.stage, "review", {
          reason: "sarvam_terminal_webhook_missing", callAttemptId: attempt.id, nextCallAt: null,
        }, client);
      }
      await client.query(
        `INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
         VALUES($1,$2,'call_provider.reconciliation_required',jsonb_build_object('callAttemptId',$3::text,'stage',$4::text))`,
        [attempt.organization_id, attempt.session_id, attempt.id, attempt.stage],
      );
    }
    return result.rows;
  }

  async releaseRejectedCallPlacementReservations({ olderThanMinutes = 1, limit = 100, client = this.pool } = {}) {
    const result = await client.query(
      `WITH rejected AS (
         SELECT a.id
         FROM attendance_call_attempts a
         JOIN attendance_sessions s ON s.id=a.session_id
         WHERE a.status='placement_failed' AND a.provider_call_id IS NULL
           AND a.updated_at <= NOW() - ($1 * INTERVAL '1 minute')
           AND s.active_context->(CASE WHEN a.stage='check_in' THEN 'checkIn' ELSE 'checkOut' END)->>'reason'='call_placement_rejected'
           AND s.active_context->(CASE WHEN a.stage='check_in' THEN 'checkIn' ELSE 'checkOut' END)->>'providerHttpStatus'='402'
           AND COALESCE(
             s.active_context->(CASE WHEN a.stage='check_in' THEN 'checkIn' ELSE 'checkOut' END)->>'callAttemptId',
             s.active_context->(CASE WHEN a.stage='check_in' THEN 'checkIn' ELSE 'checkOut' END)->>'currentCallAttemptId'
           )=a.id::text
           AND (EXISTS (SELECT 1 FROM outbound_call_slots slot WHERE slot.call_attempt_id=a.id)
             OR EXISTS (SELECT 1 FROM provider_dispatch_leases lease WHERE lease.call_attempt_id=a.id))
         ORDER BY a.updated_at
         FOR UPDATE OF a SKIP LOCKED LIMIT $2
       ), released_slots AS (
         DELETE FROM outbound_call_slots slot USING rejected r
         WHERE slot.call_attempt_id=r.id RETURNING slot.call_attempt_id
       ), released_leases AS (
         DELETE FROM provider_dispatch_leases lease USING rejected r
         WHERE lease.call_attempt_id=r.id RETURNING lease.call_attempt_id
       )
       SELECT COUNT(*)::int AS recovered_count FROM rejected`,
      [olderThanMinutes, limit],
    );
    return Number(result.rows[0]?.recovered_count || 0);
  }
  async expireStaleUnansweredCallAttempts({ olderThanMinutes = 5, limit = 100, client = this.pool } = {}) {
    const result = await client.query(
      `WITH stale AS (
         SELECT id FROM attendance_call_attempts
         WHERE provider<>'sarvam' AND status IN ('starting','ringing') AND answered_at IS NULL
           AND updated_at <= NOW() - ($1 * INTERVAL '1 minute')
         ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT $2
       ), expired AS (
         UPDATE attendance_call_attempts a SET status='no-answer',ended_at=COALESCE(a.ended_at,NOW()),
           raw_provider_event=COALESCE(a.raw_provider_event,'{}'::jsonb)
             || jsonb_build_object('staleCallTimeout',true,'endedAt',NOW()), updated_at=NOW()
         FROM stale WHERE a.id=stale.id AND a.status IN ('starting','ringing') AND a.answered_at IS NULL
         RETURNING a.id,a.organization_id,a.session_id,a.stage,a.call_target_role
       ), released_slots AS (
         DELETE FROM outbound_call_slots s USING expired e WHERE s.call_attempt_id=e.id RETURNING s.call_attempt_id
       ), released_leases AS (
         DELETE FROM provider_dispatch_leases l USING expired e WHERE l.call_attempt_id=e.id RETURNING l.call_attempt_id
       ), audited AS (
         INSERT INTO attendance_audit_events(organization_id,session_id,event_type,event_data)
         SELECT organization_id,session_id,'call_provider.stale_timeout',
           jsonb_build_object('callAttemptId',id,'stage',stage,'callTargetRole',call_target_role)
         FROM expired WHERE session_id IS NOT NULL
       )
       SELECT id AS "callAttemptId",session_id AS "sessionId",stage,call_target_role AS "callTargetRole" FROM expired`,
      [olderThanMinutes, limit],
    );
    return result.rows;
  }
  async markCallPlacementFailed(id, reason) {
    await this.pool.query("UPDATE attendance_call_attempts SET status='placement_failed',raw_provider_event=$2::jsonb,updated_at=NOW() WHERE id=$1",
      [id, JSON.stringify({ error: String(reason || "Call placement failed") })]);
  }
  async markCallNoAnswer(id, failure) {
    await this.pool.query(
      `UPDATE attendance_call_attempts SET status='no-answer',ended_at=COALESCE(ended_at,NOW()),
       raw_provider_event=$2::jsonb,updated_at=NOW() WHERE id=$1`,
      [id, JSON.stringify({ failure: { stage: "call", code: failure.code, retryable: false, attempts: null } })],
    );
    await this.releaseOutboundCallSlot(id);
    await this.releaseProviderDispatchLease(id);
  }
  async resetCallAttemptForRetry(id) {
    await this.pool.query("UPDATE attendance_call_attempts SET status='scheduled',raw_provider_event=NULL,updated_at=NOW() WHERE id=$1 AND provider_call_id IS NULL", [id]);
  }
  async claimCallStream(id) {
    const r = await this.pool.query(
      `UPDATE attendance_call_attempts SET stream_started_at=NOW(),stream_ended_at=NULL,updated_at=NOW()
       WHERE id=$1 AND LOWER(status) NOT IN ('completed','no-answer','noanswer','failed','busy','canceled','cancelled')
         AND (stream_started_at IS NULL OR stream_ended_at IS NOT NULL) RETURNING id`, [id],
    );
    return r.rowCount === 1;
  }
  async endCallStream(id) {
    await this.pool.query("UPDATE attendance_call_attempts SET stream_ended_at=NOW(),updated_at=NOW() WHERE id=$1 AND stream_ended_at IS NULL", [id]);
  }
  async claimChiefVoiceWebhookEvent({ eventId, providerCallId, eventType, client = this.pool }) {
    const result = await client.query(
      `INSERT INTO chiefvoice_webhook_events(event_id,provider_call_id,event_type)
       VALUES ($1,$2,$3) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [eventId, providerCallId || null, eventType || null],
    );
    return result.rowCount === 1;
  }
  async updateCallByProviderId(event, transactionClient = null) {
    const client = transactionClient || await this.pool.connect();
    try {
      if (!transactionClient) await client.query("BEGIN");
      let r = await client.query("SELECT * FROM attendance_call_attempts WHERE provider=$1 AND provider_call_id=$2 FOR UPDATE", [event.provider, event.providerCallId]);
      if (r.rows[0]) {
        const row = r.rows[0];
        const raw = event.rawEvent || {};
        const status = String(event.status || row.status).toLowerCase();
        const safeProviderEvent = {
          providerCallId: event.providerCallId,
          status,
          startTime: raw.StartTime || null,
          answerTime: raw.AnswerTime || null,
          endTime: raw.EndTime || null,
          durationSeconds: event.durationSeconds || null,
          recordingAvailable: Boolean(raw.RecordingUrl || raw.recording_url),
          ...(event.failure ? { failure: {
            stage: event.failure.stage,
            code: event.failure.code,
            retryable: event.failure.retryable,
            attempts: event.failure.attempts,
          } } : {}),
        };
        await client.query(
          `UPDATE attendance_call_attempts SET status=$2, ended_at=$3, duration_seconds=$4,
           answered_at=COALESCE(answered_at,$5), recording_url=COALESCE($6,recording_url),
           sarvam_interaction_id=COALESCE($8,sarvam_interaction_id),raw_provider_event=$7::jsonb,updated_at=NOW()
           WHERE id=$1`,
          [row.id, status, event.endedAt, event.durationSeconds, raw.AnswerTime || null, raw.RecordingUrl || raw.recording_url || null, JSON.stringify(safeProviderEvent), event.interactionId || null],
        );
        const terminal = ["completed", "noanswer", "failed", "busy", "canceled", "cancelled"].includes(status.replace(/[ _-]/g, ""));
        if (terminal || raw.EndTime) await client.query("DELETE FROM outbound_call_slots WHERE call_attempt_id=$1", [row.id]);
        await client.query(
          `INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
           VALUES ($1,$2,'call_provider.status',$3::jsonb)`,
          [row.organization_id, row.session_id, JSON.stringify({
            provider: event.provider, providerCallId: event.providerCallId, status,
            durationSeconds: event.durationSeconds || null, startTime: raw.StartTime || null,
            answerTime: raw.AnswerTime || null, endTime: raw.EndTime || null,
            recordingAvailable: Boolean(raw.RecordingUrl || raw.recording_url),
            ...(event.failure ? { failure: {
              stage: event.failure.stage,
              code: event.failure.code,
              retryable: event.failure.retryable,
              attempts: event.failure.attempts,
            } } : {}),
          })],
        );
        if (!transactionClient) await client.query("COMMIT");
        return await this.getCallAttempt(row.id, client);
      }
      r = await client.query("SELECT * FROM call_records WHERE provider=$1 AND provider_call_id=$2 FOR UPDATE", [event.provider, event.providerCallId]);
      if (!r.rows[0]) {
        if (!transactionClient) await client.query("COMMIT");
        return null;
      }
      await client.query("UPDATE call_records SET status=$3,updated_at=NOW() WHERE provider=$1 AND provider_call_id=$2", [event.provider, event.providerCallId, event.status]);
      if (!transactionClient) await client.query("COMMIT");
      return { id: r.rows[0].id, status: event.status, genericCall: true };
    } catch (error) { if (!transactionClient) await client.query("ROLLBACK"); throw error; }
    finally { if (!transactionClient) client.release(); }
  }

  async saveTranscript({ organizationId, sessionId, callAttemptId, language, text }, client = this.pool) {
    const r = await client.query(
      `INSERT INTO attendance_transcripts (organization_id,session_id,call_attempt_id,language,transcript,retention_expires_at)
       VALUES ($1,$2,$3,$4,$5,NOW()+($6 * INTERVAL '1 day'))
       ON CONFLICT (call_attempt_id) DO UPDATE SET transcript=EXCLUDED.transcript,language=EXCLUDED.language,
         retention_expires_at=EXCLUDED.retention_expires_at
       RETURNING *`, [organizationId, sessionId, callAttemptId, language, text, Math.min(Math.max(Number(process.env.DATA_RETENTION_DAYS) || 90, 1), 3650)],
    );
    await client.query("UPDATE attendance_call_attempts SET transcript_id=$2,updated_at=NOW() WHERE id=$1", [callAttemptId, r.rows[0].id]);
    return r.rows[0];
  }
  async getTranscriptForCall(callAttemptId) {
    const r = await this.pool.query("SELECT * FROM attendance_transcripts WHERE call_attempt_id=$1", [callAttemptId]);
    return r.rows[0] ? { ...r.rows[0], text: r.rows[0].transcript } : null;
  }
  async saveCallOutcome(callAttemptId, outcome, client = this.pool) {
    await client.query("UPDATE attendance_call_attempts SET outcome=$2::jsonb,updated_at=NOW() WHERE id=$1", [callAttemptId, JSON.stringify(outcome)]);
    await client.query(
      `UPDATE attendance_transcripts SET extraction=$2::jsonb WHERE call_attempt_id=$1`, [callAttemptId, JSON.stringify(outcome)],
    );
  }
  async nextAttemptNumber(sessionId, stage, callTargetRole = "employee") {
    const r = await this.pool.query("SELECT COALESCE(MAX(attempt_number),0)+1 AS next FROM attendance_call_attempts WHERE session_id=$1 AND stage=$2 AND call_target_role=$3", [sessionId, stage, callTargetRole]);
    return Number(r.rows[0].next);
  }
  async setStageStatus(sessionId, stage, status, contextPatch = {}, client = this.pool) {
    const column = stage === "check_in" ? "check_in_status" : "check_out_status";
    const stageKey = stage === "check_in" ? "checkIn" : "checkOut";
    const persistedContextPatch = { status, ...contextPatch };
    if (status === "follow_up" && contextPatch.reason === "employee_requested_callback" && contextPatch.nextCallAt) {
      // Keep the caregiver's requested callback timestamp after the pending
      // call is dispatched, while nextCallAt remains only the active queue time.
      persistedContextPatch.lastCallbackAt = contextPatch.nextCallAt;
    }
    if (!["follow_up", "retry", "escalated"].includes(status) && !Object.hasOwn(contextPatch, "nextCallAt")) {
      // A callback/retry is no longer pending once the next call starts or
      // the stage reaches a terminal/intermediate processing state.
      persistedContextPatch.nextCallAt = null;
    }
    await client.query(
      `WITH updated AS (
         UPDATE attendance_sessions SET ${column}=$2,
          active_context=jsonb_set(active_context, ARRAY[$3], COALESCE(active_context-> $3,'{}'::jsonb) || $4::jsonb, true), updated_at=NOW()
          WHERE id=$1 RETURNING organization_id
       )
       INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
       SELECT organization_id,$1,'attendance.stage_status',$5::jsonb FROM updated`,
      [sessionId, status, stageKey, JSON.stringify(persistedContextPatch), JSON.stringify({ stage, status, ...contextPatch })],
    );
    const taskResult = await client.query(
      `UPDATE attendance_stage_tasks SET status=$3,
        delivery_status=CASE WHEN $3='confirmed' AND delivery_status<>'delivered' THEN 'queued' ELSE delivery_status END,
        active_context=active_context || $4::jsonb,updated_at=NOW()
       WHERE assignment_session_id=$1 AND stage=$2 RETURNING id`,
      [sessionId, stage, status, JSON.stringify(persistedContextPatch)],
    );
    if (!taskResult.rowCount) throw new Error(`Independent ${stage} task is missing for assignment ${sessionId}`);
    if (status === "confirmed") {
      await client.query(
        `UPDATE attendance_sessions s SET
           backend_delivery_status=CASE WHEN EXISTS (
             SELECT 1 FROM attendance_stage_tasks t WHERE t.assignment_session_id=s.id
               AND t.status='confirmed' AND t.delivery_status<>'delivered'
           ) THEN 'queued' ELSE 'delivered' END,
           backend_delivered_at=CASE WHEN EXISTS (
             SELECT 1 FROM attendance_stage_tasks t WHERE t.assignment_session_id=s.id
               AND t.status='confirmed' AND t.delivery_status<>'delivered'
           ) THEN NULL ELSE backend_delivered_at END,
           updated_at=NOW() WHERE s.id=$1`, [sessionId],
      );
      await client.query(
        `INSERT INTO athulya_attendance_submissions (organization_id,schedule_id,caregiver_id,event_type,event_at,status,idempotency_key)
         SELECT s.organization_id,source.id,s.employee->>'id',$2,COALESCE($3::timestamptz,NOW()),'pending',
           'attendance:'||s.id::text||':'||$2
         FROM attendance_sessions s JOIN athulya_schedules source ON source.organization_id=s.organization_id
           AND (source.athulya_schedule_id=s.external_assignment_id OR source.athulya_schedule_pk=s.external_assignment_id)
           AND (COALESCE(s.assignment_metadata->>'source','')<>'athulya_schedule_sync'
             OR (source.athulya_schedule_id=s.external_assignment_id
               AND source.athulya_schedule_pk=COALESCE(s.assignment_metadata->>'athulyaSchedulePk','')
               AND source.schedule_date=COALESCE((s.assignment_metadata->>'athulyaScheduleDate')::date,
                 (COALESCE(s.scheduled_start_at,s.scheduled_end_at) AT TIME ZONE 'Asia/Kolkata')::date)))
         JOIN athulya_schedule_caregivers caregiver ON caregiver.schedule_id=source.id AND caregiver.athulya_caregiver_id=s.employee->>'id'
         WHERE s.id=$1 AND source.source_present
         ON CONFLICT (organization_id,idempotency_key) DO NOTHING`,
        [sessionId, stage, contextPatch.reportedAt || null],
      );
    }
  }
  async setRecordingObjectKey(callAttemptId, key, contentType) {
    await this.pool.query("UPDATE attendance_call_attempts SET recording_object_key=$2,recording_content_type=$3,updated_at=NOW() WHERE id=$1", [callAttemptId, key, contentType || null]);
  }
  async markSessionCompleted(sessionId) {
    const result = await this.pool.query(
      `WITH eligible AS (
         SELECT id, organization_id, session_status
         FROM attendance_sessions
         WHERE id=$1 AND check_in_status='confirmed' AND check_out_status='confirmed'
         FOR UPDATE
       ), updated AS (
         UPDATE attendance_sessions s SET session_status='completed',updated_at=NOW()
         FROM eligible e
         WHERE s.id=e.id AND e.session_status IS DISTINCT FROM 'completed'
         RETURNING s.organization_id,s.id
       ), audit AS (
         INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
         SELECT organization_id,id,'attendance.session_completed','{}'::jsonb FROM updated
       )
       SELECT EXISTS(SELECT 1 FROM eligible) AS eligible`, [sessionId],
    );
    return result.rows[0]?.eligible === true;
  }
  async cancelAttendanceSession(organizationId, sessionId, eventData = {}) {
    const result = await this.pool.query(
      `WITH updated AS (
         UPDATE attendance_sessions SET session_status='cancelled',updated_at=NOW()
         WHERE organization_id=$1 AND id=$2 AND session_status IN ('active','exception')
         RETURNING organization_id,id
       ), audit AS (
         INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
         SELECT organization_id,id,'attendance.care_manager_cancelled',$3::jsonb FROM updated
       )
       SELECT id FROM updated`,
      [organizationId, sessionId, JSON.stringify(eventData)],
    );
    return result.rowCount > 0;
  }

  async markSessionException(sessionId) {
    await this.pool.query(
      `WITH updated AS (UPDATE attendance_sessions SET session_status='exception',updated_at=NOW() WHERE id=$1 RETURNING organization_id)
       INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
       SELECT organization_id,$1,'attendance.session_exception','{}'::jsonb FROM updated`, [sessionId],
    );
  }
  async getSessionArtifacts(sessionId) {
    const session = await this.getAttendanceSession(sessionId);
    if (!session) return null;
    const [attempts, transcripts, events] = await Promise.all([
      this.pool.query("SELECT * FROM attendance_call_attempts WHERE session_id=$1 ORDER BY created_at", [sessionId]),
      this.pool.query("SELECT * FROM attendance_transcripts WHERE session_id=$1 ORDER BY created_at", [sessionId]),
      this.pool.query("SELECT event_type,event_data,created_at FROM attendance_audit_events WHERE session_id=$1 ORDER BY created_at", [sessionId]),
    ]);
    return {
      session,
      tasks: [session.checkInTask, session.checkOutTask].filter(Boolean),
      callAttempts: attempts.rows.map(row => this.mapAttempt({...row,manual_verification:events.rows.find(e=>e.event_type==="attendance.manual_verification_requested" && json(e.event_data)?.callAttemptId===row.id)?.event_data})),
      transcripts: transcripts.rows.map((row) => ({
        id: row.id,
        callAttemptId: row.call_attempt_id,
        language: row.language,
        text: row.transcript,
        extraction: json(row.extraction),
        createdAt: row.created_at,
      })),
      logs: events.rows.map((row) => ({
        eventType: row.event_type,
        data: json(row.event_data),
        createdAt: row.created_at,
      })),
    };
  }
  async buildBackendAttendancePayload(sessionId, stage, callAttemptId) {
    const artifacts = await this.getSessionArtifacts(sessionId);
    if (!artifacts) return null;
    const task = artifacts.tasks.find((item) => item.stage === stage);
    if (!task || task.status !== "confirmed") return null;
    const callAttempt = artifacts.callAttempts.find((item) => item.id === callAttemptId && item.stage === stage);
    if (!callAttempt || callAttempt.manualVerification) return null;
    const transcript = artifacts.transcripts.find((item) => item.callAttemptId === callAttemptId) || null;
    const assignment = artifacts.session;
    const stageContext = assignment.activeContext?.[stage === "check_in" ? "checkIn" : "checkOut"] || {};
    return {
      schedule_id: assignment.assignmentId,
      type: stage,
      timing: stageContext.reportedAt || null,
      eventType: stage,
      task,
      assignment,
      callAttempt,
      transcript,
    };
  }
  async markBackendDelivered(sessionId, stage, response) {
    const updated = await this.pool.query(
      `UPDATE attendance_stage_tasks SET delivery_status='delivered',delivery_response=$3::jsonb,
          delivered_at=NOW(),updated_at=NOW()
       WHERE assignment_session_id=$1 AND stage=$2 AND status='confirmed' RETURNING organization_id`,
      [sessionId, stage, JSON.stringify(response || {})],
    );
    if (!updated.rowCount) return false;
    if (updated.rowCount) await this.pool.query(
      `UPDATE attendance_sessions s SET
         backend_delivery_status=CASE WHEN NOT EXISTS (
           SELECT 1 FROM attendance_stage_tasks t WHERE t.assignment_session_id=s.id
             AND t.status='confirmed' AND t.delivery_status<>'delivered'
         ) THEN 'delivered' ELSE 'queued' END,
         backend_delivery_response=$2::jsonb,
         backend_delivered_at=CASE WHEN NOT EXISTS (
           SELECT 1 FROM attendance_stage_tasks t WHERE t.assignment_session_id=s.id
             AND t.status='confirmed' AND t.delivery_status<>'delivered'
         ) THEN NOW() ELSE backend_delivered_at END,
         updated_at=NOW()
       WHERE s.id=$1`, [sessionId, JSON.stringify(response || {})],
    );
    await this.pool.query(
      `INSERT INTO attendance_audit_events (organization_id,session_id,event_type,event_data)
       SELECT organization_id,$1,'attendance.stage_backend_delivered',$2::jsonb
       FROM attendance_sessions WHERE id=$1`,
      [sessionId, JSON.stringify({ stage, status: response?.status || null })],
    );
    return true;
  }
}

module.exports = { PostgresRepository, overnightCheckoutMatches, authorizedOvernightCheckout };

