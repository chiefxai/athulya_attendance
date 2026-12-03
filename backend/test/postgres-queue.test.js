"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresJobQueue } = require("../src/infrastructure/database/postgres-queue");

test("database time is read from PostgreSQL as the authoritative queue clock", async () => {
  const databaseTime = new Date("2026-12-03T14:00:00.000Z");
  let query;
  const pool = {
    connect: async () => ({ query: async () => ({}), release() {} }),
    query: async (...args) => { query = args; return { rows: [{ database_time: databaseTime }] }; },
  };
  const queue = new PostgresJobQueue(pool);
  assert.equal((await queue.getDatabaseTime()).toISOString(), databaseTime.toISOString());
  assert.match(query[0], /SELECT NOW\(\) AS database_time/);
});

test("permanent ChiefVoice template failures mark the job dead without retry", async () => {
  let args;
  const statements = [];
  const pool = {
    connect: async () => ({ query: async (...values) => {
      statements.push(values);
      if (String(values[0]).includes("UPDATE attendance_jobs")) {
        args = values;
        return { rowCount: 1, rows: [{ id: "job-1", run_at: new Date(Date.now() + 30_000), status: "dead" }] };
      }
      if (String(values[0]).includes("is_future")) return { rowCount: 1, rows: [{ is_future: false }] };
      return { rowCount: 1, rows: [] };
    }, release() {} }),
    query: async (...values) => { statements.push(values); return { rowCount: 1, rows: [] }; },
  };
  const queue = new PostgresJobQueue(pool);
  const error = Object.assign(new Error("ChiefVoice API returned HTTP 403: template is not assigned"), {
    status: 403, retryable: false,
  });
  await queue.fail({ id: "job-1", attempts: 1, max_attempts: 8 }, "worker-1", error);
  assert.equal(args[1][2], "dead");
  assert.equal(args[1][4], error.message);
  assert.ok(statements.some(([sql]) => String(sql).includes("attendance_schedule_outbox")));
});

test("future jobs commit a matching EventBridge schedule intent in the same transaction", async () => {
  const calls = [];
  const job = { id: "123e4567-e89b-42d3-a456-426614174000", status: "queued", run_at: new Date(Date.now() + 5 * 60_000) };
  const pool = {
    connect: async () => ({ query: async (...args) => {
      calls.push(args);
      if (String(args[0]).includes("INSERT INTO attendance_jobs")) return { rows: [job] };
      if (String(args[0]).includes("is_future")) return { rows: [{ is_future: true }] };
      return { rows: [], rowCount: 1 };
    }, release() {} }),
    query: async (...args) => { calls.push(args); return { rows: [], rowCount: 1 }; },
  };
  const queue = new PostgresJobQueue(pool);
  const result = await queue.enqueue("place_call", { sessionId: "session-1" }, { idempotencyKey: "future-call", runAt: job.run_at });
  assert.equal(result.id, job.id);
  assert.ok(calls.some(([sql]) => String(sql).includes("INSERT INTO attendance_schedule_outbox")));
  assert.equal(calls[0][0], "BEGIN");
  assert.equal(calls.at(-1)[0], "COMMIT");
});

test("schedule outbox delivery failures return to pending with bounded exponential delay", async () => {
  let query;
  const pool = { connect: async () => ({ query: async () => ({}), release() {} }),
    query: async (...args) => { query = args; return { rowCount: 1 }; } };
  const queue = new PostgresJobQueue(pool);
  await queue.markScheduleOutboxFailed("job-1", new Error("AWS unavailable"), 5);
  assert.match(query[0], /status='pending'/);
  assert.equal(query[1][1], 80);
  assert.equal(query[1][2], "AWS unavailable");
});

