"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresRepository } = require("../src/infrastructure/database/postgres-repository");

function makeRepository({ task = {}, attempts = [], pendingJob = false } = {}) {
  const pool = {
    async query(sql, values) {
      if (sql.includes("FROM attendance_stage_tasks t") && sql.includes("FOR UPDATE OF t,s")) {
        return { rows: task.missing ? [] : [{
          id: values[0], assignment_session_id: "session-1", stage: "check_in",
          status: "review", session_status: "active",
          scheduled_at: new Date(Date.now() - 86_400_000).toISOString(), next_call_at: null, ...task,
        }] };
      }
      if (sql.includes("FROM attendance_call_attempts")) return { rows: attempts };
      if (sql.includes("FROM attendance_jobs")) return { rowCount: pendingJob ? 1 : 0, rows: pendingJob ? [{}] : [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    async connect() { throw new Error("connect should not be called"); },
  };
  return new PostgresRepository(pool);
}

const failedAttempt = { id: "attempt-1", attempt_number: 1, status: "placement_failed", provider_call_id: null };

test("task retry dry run accepts an active review task with an unplaced latest attempt", async () => {
  const repository = makeRepository({ attempts: [failedAttempt] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
  assert.equal(result.nextAttemptNumber, 2);
  assert.equal(result.latestAttemptId, "attempt-1");
});

test("task retry dry run rejects a task that already has a provider call ID", async () => {
  const repository = makeRepository({ attempts: [{ ...failedAttempt, provider_call_id: "provider-call-1" }] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "provider_call_already_exists");
});

test("task retry dry run rejects tasks with an active queued or running placement", async () => {
  const repository = makeRepository({ attempts: [failedAttempt], pendingJob: true });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.hasPendingJob, true);
  assert.equal(result.reason, "retry_already_pending");
});

test("task retry dry run rejects closed sessions", async () => {
  const repository = makeRepository({ task: { session_status: "cancelled" }, attempts: [failedAttempt] });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "session_not_retryable");
});


test("task retry accepts a review task after an answered call that needs another check", async () => {
  const repository = makeRepository({
    task: { status: "review", session_status: "exception" },
    attempts: [{ id: "attempt-review", attempt_number: 2, status: "completed", provider_call_id: "provider-call-2" }],
  });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
  assert.equal(result.nextAttemptNumber, 3);
});

test("task retry accepts failed tasks after the scheduled time", async () => {
  const repository = makeRepository({
    task: { status: "failed", session_status: "active" },
    attempts: [{ id: "attempt-failed", attempt_number: 1, status: "failed", provider_call_id: null }],
  });
  const [result] = await repository.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(result.eligible, true);
});

test("task retry rejects future tasks and future callbacks", async () => {
  const futureTask = makeRepository({
    task: { scheduled_at: new Date(Date.now() + 86_400_000).toISOString() },
    attempts: [failedAttempt],
  });
  const [notDue] = await futureTask.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(notDue.reason, "task_not_retryable");

  const futureCallback = makeRepository({
    task: { next_call_at: new Date(Date.now() + 86_400_000).toISOString() },
    attempts: [failedAttempt],
  });
  const [notYet] = await futureCallback.inspectAttendanceTaskRetries("org-1", ["task-1"]);
  assert.equal(notYet.reason, "retry_scheduled_in_future");
});
