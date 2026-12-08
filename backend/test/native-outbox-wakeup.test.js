"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: turn } = require("node:timers/promises");
const {
  CHANNEL, nextPublicationDelay, createWakeLatch, runOutboxSession
} = require("../src/infrastructure/queue/native-outbox-wakeup");

test("no eligible outbox work means no idle timer", async () => {
  const pool = { query: async sql => {
    assert.match(sql, /native_wait_provider IS NULL/);
    assert.match(sql, /29 days/);
    assert.match(sql, /o.lease_until/);
    return { rows: [{ delay_ms: null }] };
  }};
  assert.equal(await nextPublicationDelay(pool), null);
});

test("publication deadlines are clamped to valid timer durations", async () => {
  for (const [value, expected] of [[-5, 0], [1250, 1250], [9999999999, 2147483647]]) {
    assert.equal(await nextPublicationDelay({ query: async () => ({ rows: [{ delay_ms: value }] }) }), expected);
  }
});

test("wake latch retains a notification before waiting", async () => {
  const controller = new AbortController();
  const latch = createWakeLatch(controller.signal);
  latch.notify();
  await latch.wait(null);
  let resumed = false;
  const waiting = latch.wait(null).then(() => { resumed = true; });
  await turn();
  assert.equal(resumed, false);
  latch.notify();
  await waiting;
  assert.equal(resumed, true);
  controller.abort();
});

test("idle latch wakes on shutdown without polling", async () => {
  const controller = new AbortController();
  const latch = createWakeLatch(controller.signal);
  const waiting = latch.wait(null);
  controller.abort();
  await waiting;
});

test("listen precedes startup scan; concurrent notifications trigger a new drain", async () => {
  const listener = new EventEmitter();
  const controller = new AbortController();
  const events = [];
  let flushes = 0;
  listener.query = async sql => { events.push(sql); };
  const pool = { query: async () => ({ rows: [{ delay_ms: null }] }) };
  const publisher = { flush: async () => {
    events.push("flush");
    if (++flushes === 1) listener.emit("notification", { channel: CHANNEL });
    else controller.abort();
  }};
  await runOutboxSession({ listener, pool, publisher, signal: controller.signal });
  assert.deepEqual(events, ["LISTEN " + CHANNEL, "flush", "flush"]);
  assert.equal(listener.listenerCount("notification"), 0);
});

test("disconnect exits idle session so the supervisor can reconnect and catch up", async () => {
  const listener = new EventEmitter();
  const controller = new AbortController();
  listener.query = async () => {};
  let scanned;
  const ready = new Promise(resolve => { scanned = resolve; });
  const pool = { query: async () => { scanned(); return { rows: [{ delay_ms: null }] }; } };
  const publisher = { flush: async () => {} };
  const run = runOutboxSession({ listener, pool, publisher, signal: controller.signal });
  const failure = assert.rejects(run, /connection lost/);
  await ready;
  listener.emit("error", new Error("connection lost"));
  await failure;
  assert.equal(listener.listenerCount("notification"), 0);
});
