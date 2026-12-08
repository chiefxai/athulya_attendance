"use strict";

const { setTimeout: sleep } = require("node:timers/promises");
const CHANNEL = "attendance_native_outbox";
const MAX_TIMER_MS = 2147483647;

// Use the database clock and the same eligibility predicate as publisher.flush.
// A NULL deadline means no timer at all: the listener waits for a transaction.
async function nextPublicationDelay(pool) {
  const result = await pool.query(`
    SELECT CEIL(EXTRACT(EPOCH FROM (
      MIN(GREATEST(o.run_at - INTERVAL '29 days',
        CASE WHEN o.state='pending' THEN o.available_at
             ELSE o.lease_until END)) - NOW()
    )) * 1000)::double precision AS delay_ms
    FROM attendance_native_task_outbox o
    JOIN attendance_jobs j ON j.id=o.job_id
    WHERE j.status IN ('queued','running') AND j.native_wait_provider IS NULL
      AND (o.state='pending' OR (o.state='publishing' AND o.lease_until IS NOT NULL))
  `);
  const value = result.rows[0]?.delay_ms;
  if (value == null) return null;
  const delay = Number(value);
  if (!Number.isFinite(delay)) throw new Error("Invalid native outbox deadline");
  return Math.min(MAX_TIMER_MS, Math.max(0, delay));
}

// One coalescing latch avoids losing a notification between a query and wait.
// Notifications are hints; PostgreSQL remains the durable source of truth.
function createWakeLatch(signal) {
  let pending = false;
  let wake = null;
  function notify() {
    pending = true;
    if (wake) wake();
  }
  function wait(delay) {
    if (signal.aborted) return Promise.resolve();
    if (pending) { pending = false; return Promise.resolve(); }
    return new Promise(resolve => {
      let timer;
      function finish() {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        wake = null;
        pending = false;
        resolve();
      }
      wake = finish;
      signal.addEventListener("abort", finish, { once: true });
      if (delay !== null) timer = setTimeout(finish, delay);
    });
  }
  return { notify, wait };
}

// LISTEN must precede the initial scan so a committed change cannot slip
// between the startup catch-up and registration for notifications.
async function runOutboxSession({ listener, pool, publisher, recovery, signal }) {
  const session = new AbortController();
  const latch = createWakeLatch(session.signal);
  let failure;
  const stop = () => session.abort();
  const disconnect = error => {
    failure = error instanceof Error ? error : new Error("Outbox listener disconnected");
    session.abort();
  };
  const notification = event => {
    if (event.channel === CHANNEL) latch.notify();
  };
  signal.addEventListener("abort", stop, { once: true });
  listener.on("notification", notification);
  listener.on("error", disconnect);
  listener.on("end", disconnect);
  if (signal.aborted) stop();
  try {
    if (!session.signal.aborted) await listener.query("LISTEN " + CHANNEL);
    while (!session.signal.aborted) {
      if (recovery) await recovery.recover();
      await publisher.flush();
      if (session.signal.aborted) break;
      const publicationDelay = await nextPublicationDelay(pool);
      const deliveryDelay = recovery ? await recovery.nextDelay() : null;
      const deadlines = [publicationDelay, deliveryDelay].filter(value => value !== null);
      await latch.wait(deadlines.length ? Math.min(...deadlines) : null);
    }
    if (failure && !signal.aborted) throw failure;
  } finally {
    session.abort();
    signal.removeEventListener("abort", stop);
    listener.removeListener("notification", notification);
    listener.removeListener("error", disconnect);
    listener.removeListener("end", disconnect);
  }
}

// This is intentionally not wired into Cloud Run or enabled in Terraform.
// The caller must supply a separate dedicated listener pool and a supervisor.
// Retry timers here are for connection failures only, never idle DB polling.
async function runNativeOutboxWakeup({ listenerPool, pool, publisher, recovery, signal, retryMs = 5000, logger = console }) {
  if (!listenerPool || !pool || listenerPool === pool || !publisher || !signal) {
    throw new Error("Separate listener pool, query pool, publisher and abort signal are required");
  }
  while (!signal.aborted) {
    let listener;
    try {
      listener = await listenerPool.connect();
      await runOutboxSession({ listener, pool, publisher, recovery, signal });
    } catch (error) {
      if (!signal.aborted) logger.error("[native-outbox] session failed", {
        code: String(error.code || "listener_failed").slice(0, 80)
      });
    } finally {
      // Destroy the dedicated session; never return an active LISTEN to a pool.
      if (listener) listener.release(true);
    }
    if (!signal.aborted) {
      try { await sleep(retryMs, undefined, { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }
  }
}

module.exports = { CHANNEL, nextPublicationDelay, createWakeLatch, runOutboxSession, runNativeOutboxWakeup };
