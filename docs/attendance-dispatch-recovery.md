# Attendance dispatch recovery

## Invariants

- PostgreSQL job `status=done` means the worker has completed its submission, not that a call was placed.
- `dispatch_state=pending` means a durable Cloud Tasks delivery intent exists, until the authenticated API consumes it. The same job ID is used for deterministic task creation; ALREADY_EXISTS is not proof of a call.
- The API reads the persisted job, not the body payload, and requires an execution lease. Capacity/429 retries use the same delivery. One pending dispatch per session and stage is enforced in PostgreSQL.
- Old unmatched done jobs are marked `legacy_unverified`. Legacy HTTP requests with no job ID return 503 without dialing. No automated replay or delete.
- Attempt numbers are allocated from persisted attempts, not queued job numbers. A scheduled attempt can be reused, but a jump or overlapping attempt cannot start. Sarvam normalized recipient claims are serialized across assignments.
- Missing Sarvam terminal webhook changes the attempt to `timeout_unknown`, not no-answer. Keep the recipient reservation and require reconciliation. A subsequent authenticated callback may supply the actual terminal result.

## Dev rollout and backlog review

Keep Cloud Tasks paused and the AWS maintenance rule disabled. Do not merge until CI passes. Run database migrations before enabling worker triggers; during mixed-version rollout keep dispatch disabled. Rotate the previously exposed task secret with coordinated API and worker configuration before reopening.

Read-only inventory after migration:

```sql
SELECT COALESCE(dispatch_state,'untracked') AS dispatch_state,status,COUNT(*)
FROM attendance_jobs WHERE job_type='place_call' GROUP BY 1,2 ORDER BY 1,2;

SELECT payload->>'sessionId' AS session_id,payload->>'stage' AS stage,
       COUNT(*) AS outstanding_jobs
FROM attendance_jobs WHERE job_type='place_call'
AND dispatch_state IN ('pending','legacy_unverified')
GROUP BY 1,2 ORDER BY 3 DESC;

SELECT id,session_id,stage,call_target_role,attempt_number,status,provider_call_id
FROM attendance_call_attempts WHERE status IN ('timeout_unknown','placing')
ORDER BY updated_at;
```

List only Cloud Tasks names and dispatch counts (do not use full task output; it contains credentials). A task name is `call-` plus the first 40 hex characters of SHA-256 of its PostgreSQL job ID.

For each affected stage: verify actual provider attempts and results, match Cloud Tasks names to job IDs, separate stale duplicates from intended unexecuted work, and review ambiguous placement or provider timeouts. Do not mark legacy jobs cancelled until the corresponding external tasks are individually reconciled and a recovery plan is approved. Do not modify previous call outcomes from job counts. If there is no authoritative provider outcome, route to review rather than redial. A new approved job must use the correct next attempt number and new delivery identity. Existing legacy jobs are intentionally not automatically reopened by this migration.

A pending intent can remain after Cloud Tasks exhausts delivery retries, a task is deleted, or an ambiguous create response occurs. This is fail-closed by design; reconcile the queue against the ledger before clearing it. There is no automatic recovery from task disappearance or provider response loss in this patch. No queue purge is required or authorized by this runbook.

After validation, use one explicitly authorized test assignment and one newly created job. Keep historical tasks paused until reconciled; check unique context, provider correlation, terminal callback, extraction and artifacts. Only then restore maintenance and dispatch.
