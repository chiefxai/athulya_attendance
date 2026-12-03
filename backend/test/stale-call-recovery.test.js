"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresRepository } = require("../src/infrastructure/database/postgres-repository");
const { createScheduledMaintenanceHandler } = require("../src/workers/scheduled-maintenance");

test("stale unanswered provider calls become no-answer results and free their call slots", async () => {
  let query;
  const rows = [{ callAttemptId: "attempt-stale", sessionId: "session-stale", stage: "check_in", callTargetRole: "employee" }];
  const client = { query: async (...args) => { query = args; return { rows }; } };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const repository = new PostgresRepository(pool);

  const recovered = await repository.expireStaleUnansweredCallAttempts({ olderThanMinutes: 20, limit: 20, client });

  assert.deepEqual(recovered, rows);
  assert.match(query[0], /status IN \('starting','ringing'\)/);
  assert.match(query[0], /answered_at IS NULL/);
  assert.match(query[0], /DELETE FROM outbound_call_slots/);
  assert.match(query[0], /DELETE FROM provider_dispatch_leases/);
  assert.deepEqual(query[1], [20, 20]);
});

test("maintenance atomically enqueues result processing for each recovered call", async () => {
  const tx = { id: "tx" };
  const jobs = [];
  let recoveryOptions;
  const queue = {
    transaction: async (operation) => operation(tx),
    enqueue: async (...args) => jobs.push(args),
  };
  const repository = {
    purgeExpiredTranscripts: async () => 0,
    expireStaleUnansweredCallAttempts: async (options) => {
      recoveryOptions = options;
      return [
        { callAttemptId: "attempt-1" },
        { callAttemptId: "attempt-2" },
      ];
    },
    listDueFollowUpCalls: async () => [],
    listPendingCareManagerEscalations: async () => [],
  };
  const handler = createScheduledMaintenanceHandler({ repository, queue, callRetry: { maxConsecutiveNoAnswer: 3 } });

  await handler();

  assert.equal(recoveryOptions.client, tx);
  assert.equal(recoveryOptions.olderThanMinutes, 20);
  assert.deepEqual(jobs.map(([type, payload, options]) => [type, payload.callAttemptId, options.idempotencyKey, options.client]), [
    ["process_call_result", "attempt-1", "call-result:attempt-1", tx],
    ["process_call_result", "attempt-2", "call-result:attempt-2", tx],
  ]);
});
