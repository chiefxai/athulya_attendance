"use strict";

const crypto = require("node:crypto");
const { Pool } = require("pg");
const { PostgresRepository } = require("../infrastructure/database/postgres-repository");
const { PostgresJobQueue } = require("../infrastructure/database/postgres-queue");
const { authenticateSarvamEvent } = require("../infrastructure/integrations/sarvam-webhook");
const { processChiefVoiceResult, processChiefVoiceFailure } = require("../domain/attendance/chiefvoice-result");
const { normalizeIndianMobile } = require("../domain/attendance/phone-number");

let dependenciesPromise;
async function getDependencies() {
  if (!dependenciesPromise) dependenciesPromise = (async () => {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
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
      console.warn("[sarvam-context] authentication rejected", { code: expected.length < 32 ? "context_token_not_configured" : supplied.length === 0 ? "context_token_missing" : "context_token_mismatch" });
      return res.status(401).json({ error: "Invalid context credentials" });
    }
    const phoneNumber = normalizeIndianMobile(req.body?.user_identifier || req.body?.user_phone_number || req.body?.phone_number);
    if (!phoneNumber) {
      console.warn("[sarvam-context] validation rejected", { code: "sarvam_context_phone_invalid" });
      return res.status(400).json({ error: "A valid call phone number is required" });
    }
    try {
      const { repository } = await getDependencies();
      const context = await repository.getSarvamCallContextForPhone(phoneNumber);
      if (!context) {
        console.warn("[sarvam-context] lookup rejected", { code: "sarvam_context_no_unique_match" });
        return res.status(404).json({ error: "No unique active call context matched" });
      }
      const { call_attempt_id, ...agentVariables } = context;
      return res.status(200).json({ agent_variables: agentVariables });
    } catch (error) {
      console.error("[sarvam-context] lookup failed", { code: String(error.code || "context_lookup_failed").slice(0, 40) });
      return res.status(500).json({ error: "Call context unavailable" });
    }
  }
  let callAttemptId, callbackToken;
  try {
    callAttemptId = decodeURIComponent(segments.at(-2) || "");
    callbackToken = decodeURIComponent(segments.at(-1) || "");
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return res.status(404).json({ error: "Not found" });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callAttemptId)
    || !/^[A-Za-z0-9_-]{43}$/.test(callbackToken)) return res.status(404).json({ error: "Not found" });
  try {
    const { repository, queue } = await getDependencies();
    const tokenHash = crypto.createHash("sha256").update(callbackToken).digest("hex");
    if (!await repository.verifySarvamWebhookToken(callAttemptId, tokenHash)) {
      console.warn("[sarvam-webhook] authentication rejected", { code: "callback_token_mismatch" });
      return res.status(401).json({ error: "Invalid callback credential" });
    }
    const event = await authenticateSarvamEvent({ payload: req.body, callAttemptId, repository });
    const result = event.failure
      ? await processChiefVoiceFailure({ event, repository, queue })
      : await processChiefVoiceResult({ event, repository, queue });
    if (result.reviewRequired) console.warn("[sarvam-webhook] extraction requires review", { code: result.reviewReason });
    return res.status(200).json({ received: true, ...(result.duplicate ? { duplicate: true } : {}) });
  } catch (error) {
    const code = String(error.safeCode || error.code || "webhook_processing_failed").replace(/[^a-z0-9_-]/gi, "").slice(0, 40);
    console.error("[sarvam-webhook] processing failed", { code });
    if (error.status === 503) res.set("Retry-After", "5");
    return res.status([400, 404, 503].includes(error.status) ? error.status : 500).json({ error: "Webhook processing failed" });
  }
}

module.exports = { sarvamWebhook };
