"use strict";

const crypto = require("node:crypto");
const { Connector } = require("@google-cloud/cloud-sql-connector");
const { PostgresRepository } = require("../infrastructure/database/postgres-repository");
const { PostgresJobQueue } = require("../infrastructure/database/postgres-queue");
const { normalizeSarvamWebhook } = require("../infrastructure/integrations/sarvam-webhook");
const { processChiefVoiceResult, processChiefVoiceFailure } = require("../domain/attendance/chiefvoice-result");
const { normalizeIndianMobile } = require("../domain/attendance/phone-number");

let dependenciesPromise;
async function getDependencies() {
  if (!dependenciesPromise) dependenciesPromise = (async () => {
    const { Pool } = require("pg");
    const databaseUrl = new URL(process.env.DATABASE_URL);
    const connector = new Connector();
    const connectionOptions = await connector.getOptions({
      instanceConnectionName: process.env.INSTANCE_CONNECTION_NAME,
      ipType: process.env.CLOUD_SQL_IP_TYPE || "PUBLIC",
    });
    const pool = new Pool({
      ...connectionOptions,
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password),
      database: databaseUrl.pathname.replace(/^\//, ""),
      max: Number(process.env.FUNCTION_DB_POOL_MAX) || 1,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      maxLifetimeSeconds: 300,
    });
    return { pool, repository: new PostgresRepository(pool), queue: new PostgresJobQueue(pool) };
  })();
  return dependenciesPromise;
}

async function sarvamWebhook(req, res) {
  if (req.method !== "POST") return res.status(405).set("Allow", "POST").send();
  const contentLength = Number(req.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 2 * 1024 * 1024) return res.status(413).json({ error: "Payload too large" });
  const segments = String(req.path || req.url || "").split("?")[0].split("/").filter(Boolean);
  if (segments.at(-1) === "context") {
    const expected = Buffer.from(String(process.env.SARVAM_CONTEXT_TOKEN || ""));
    const supplied = Buffer.from(String(req.get("x-sarvam-context-token") || ""));
    if (expected.length < 32 || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      return res.status(401).json({ error: "Invalid context credentials" });
    }
    const phoneNumber = normalizeIndianMobile(req.body?.user_identifier || req.body?.user_phone_number || req.body?.phone_number);
    if (!phoneNumber) return res.status(400).json({ error: "A valid call phone number is required" });
    try {
      const { repository } = await getDependencies();
      const context = await repository.getSarvamCallContextForPhone(phoneNumber);
      if (!context) return res.status(404).json({ error: "No unique active call context matched" });
      const { call_attempt_id, ...agentVariables } = context;
      return res.status(200).json({ agent_variables: agentVariables });
    } catch (error) {
      console.error("[sarvam-context] lookup failed", { code: String(error.code || "context_lookup_failed").slice(0, 40) });
      return res.status(500).json({ error: "Call context unavailable" });
    }
  }
  const callAttemptId = decodeURIComponent(segments.at(-2) || "");
  const callbackToken = decodeURIComponent(segments.at(-1) || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callAttemptId)
    || !/^[A-Za-z0-9_-]{43}$/.test(callbackToken)) return res.status(404).json({ error: "Not found" });
  try {
    const { repository, queue } = await getDependencies();
    const tokenHash = crypto.createHash("sha256").update(callbackToken).digest("hex");
    if (!await repository.verifySarvamWebhookToken(callAttemptId, tokenHash)) return res.status(401).json({ error: "Invalid callback credential" });
    const event = normalizeSarvamWebhook(req.body, { eventId: String(req.body?.attempt_id || "") });
    if (event.callAttemptId && event.callAttemptId !== callAttemptId) return res.status(400).json({ error: "Callback correlation mismatch" });
    const result = event.failure
      ? await processChiefVoiceFailure({ event, repository, queue })
      : await processChiefVoiceResult({ event, repository, queue });
    return res.status(200).json({ received: true, ...(result.duplicate ? { duplicate: true } : {}) });
  } catch (error) {
    const code = String(error.safeCode || error.code || "webhook_processing_failed").replace(/[^a-z0-9_-]/gi, "").slice(0, 40);
    console.error("[sarvam-webhook] processing failed", { code });
    return res.status(error.status === 400 ? 400 : error.status === 404 ? 404 : 500).json({ error: "Webhook processing failed" });
  }
}

module.exports = { sarvamWebhook };
