"use strict";

const { createPostgresPool } = require("../infrastructure/database/postgres-pool");
const { PostgresRepository } = require("../infrastructure/database/postgres-repository");
const { PostgresJobQueue } = require("../infrastructure/database/postgres-queue");
const {
  createAthulyaScheduleSyncHandler,
  latestDueAthulyaSyncSlot,
} = require("../infrastructure/integrations/athulya-platform");

async function athulyaScheduleSync(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  const pool = createPostgresPool({ max: 4 });
  const repository = new PostgresRepository(pool);
  const queue = new PostgresJobQueue(pool);
  try {
    const runSync = createAthulyaScheduleSyncHandler({ repository, queue });
    const now = new Date();
    const integrations = await repository.listAutoSyncAthulyaIntegrations();
    const results = [];
    for (const integration of integrations) {
      const slot = latestDueAthulyaSyncSlot(now, {
        timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata",
        enabledAt: integration.autoSyncEnabledAt,
      });
      if (!slot) continue;
      if (integration.lastAutoSyncSlot && integration.lastAutoSyncSlot >= slot.key
          && !await repository.hasRecoverableAthulyaSyncRun(integration.organizationId, slot.key)) continue;
      const scope = integration.autoSyncScope || "all";
      const scopeId = String(integration.autoSyncScopeId || "").trim();
      if (scope !== "all" && !scopeId) {
        results.push({ organizationId: integration.organizationId, status: "skipped_missing_scope" });
        continue;
      }
      const scheduleDate = slot.key.slice(0, 10);
      const filters = {
        from_date: scheduleDate,
        to_date: scheduleDate,
        ...(scope === "branch" ? { branch_id: scopeId }
          : scope === "care_manager" ? { care_manager_id: scopeId } : {}),
      };
      let runId;
      await queue.transaction(async (client) => {
        runId = await repository.enqueueScheduledAthulyaSync({
          organizationId: integration.organizationId,
          slotKey: slot.key,
          slotAt: slot.at,
          filters,
          scope,
          scopeId,
          client,
        });
        if (runId && queue.nativePublisher) {
          await queue.enqueue("sync_athulya_schedules", { runId, organizationId: integration.organizationId, filters }, { idempotencyKey: "athulya-sync:" + runId, client });
        }
      });
      if (!runId) continue;
      if (!queue.nativePublisher) await runSync({ runId, organizationId: integration.organizationId, filters });
      results.push({ organizationId: integration.organizationId, status: queue.nativePublisher ? "queued" : "succeeded" });
    }
    return res.status(200).json({ synced: results.length, results });
  } catch (error) {
    console.error("[athulya-schedule-sync] failed", { code: String(error.code || "schedule_sync_failed").slice(0, 48) });
    return res.status(500).json({ error: "Schedule synchronization failed" });
  } finally {
    await pool.end();
  }
}

module.exports = { athulyaScheduleSync };
