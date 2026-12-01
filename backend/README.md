# Attendance backend

The backend schedules attendance calls and applies attendance business rules. ChiefVoice is the only telephony and conversational-AI provider.

## Runtime responsibilities

- Express API for assignments, attendance status, users, organization settings, and operational dashboards.
- PostgreSQL repository and durable job queue.
- Worker for scheduled check-in/check-out calls, retry handling, result validation, and attendance delivery.
- ChiefVoice outbound API client.
- Signed ChiefVoice webhook receiver.
- Durable ChiefVoice call-status and post-call-result polling fallback.
- Private MinIO storage for recordings downloaded from ChiefVoice and the existing recording views.

There is no Vobiz media bridge, local Gemini/Vertex runtime, local speech transcription, or local post-call LLM extraction.

## Task-scoped attendance retry

Administrators can inspect a small list of attendance task IDs without placing calls:

```http
POST /api/call-service/attendance-tasks/retry-dry-run
Content-Type: application/json

{"taskIds":["<attendance-task-uuid>"]}
```

The endpoint locks and checks each task for an active session, `review` status, a latest `placement_failed` employee attempt without a provider call ID, and no pending attempt or `place_call` job. To enqueue, an administrator must make a separate request and repeat the exact task list in `confirmedTaskIds`. The server repeats the checks under lock and rejects the whole batch if any task is no longer eligible. Each accepted task gets a fresh attempt, idempotency key, and audit event in the same database transaction as the queued job. This flow never resyncs or recreates assignments.

## ChiefVoice outbound request

The client sends `POST /v1/calls/outbound` with bearer API-key authentication (`calls:write`) and an idempotency key. ChiefVoice immediately returns `202 Accepted` with `session_id` and the initial status; the worker persists them and does not wait for the call to finish. The request includes:

- `channel: "phone"`, `destination`, `caller_id`, and `recording_allowed`
- `live_agent.template_id`, BCP 47 `live_agent.language` (for example, `ta-IN`), and per-call `context` (the configured scenario's live template only)
- `post_call.template_id`, per-call `context`, strict `output_schema`, the built-in time tool, `time_zone`, `time_format`, and `include_live_agent_context` (the corresponding post-call template only)

The live and post-call prompts live in ChiefVoice reusable templates. The service selects a pair for each scenario: check-in, check-out, care-manager escalation, check-in/check-out retry, or check-in/check-out follow-up. It sends the call language as `live_agent.language` (`en` → `en-US`, `ta` → `ta-IN`, `ml` → `ml-IN`, `te` → `te-IN`) and also keeps it in the structured per-call context. The service adds assignment, caregiver, patient, schedule, organization, attendance session, attempt, and stage context to each call, including the flat expected-name/address variables used by these templates.

Admins can set an organization-specific webhook signing-secret override in **Settings → Calling settings**. It is encrypted with the credentials encryption key before storage, never returned to the browser, and selected for callbacks by the owning provider call ID. When no override is saved, the API uses `CHIEFVOICE_WEBHOOK_SECRET` from the server environment. Use **Use .env fallback** to remove the workspace override.

## Webhook

Register this callback in the same ChiefVoice tenant/key scope (`PUT /v1/webhooks/post-call`, `webhooks:write`):

```text
POST https://calls.elvoryx.in/api/call-service/webhooks/chiefvoice
```

Store the one-time registration response's signing secret in server-side `CHIEFVOICE_WEBHOOK_SECRET`. The receiver expects `X-Chiefvoice-Signature: sha256=<hex>` over HMAC-SHA256 of `timestamp + "." + event_id + "." + exact raw JSON body`; `X-Chiefvoice-Timestamp` must be within five minutes. The event ID and event type headers must match the signed body, which contains `event_id`, `event: "call.analysis.completed"`, `call.session_id`, and structured `result`. Retries are deduplicated by event ID. The API key used by the worker needs `calls:read`, `calls:write`, `webhooks:read`, and `webhooks:write` for the documented polling and integration flows.

The same signed route accepts `call.analysis.completed`, `call.failed`, and `call.post_call.failed`. Events are deduplicated by `event_id`. Retryable call failures can enter a bounded technical retry; non-retryable call failures and post-call failures move the stage to review with only the stable failure code and retryability metadata stored. Configure `failure_webhook_url` on `PUT /v1/webhooks/post-call` to the same callback URL.

### Attendance result and retry contract

An answered call with usable analysis is delivered as `call.analysis.completed`. The structured attendance object may be the entire `result` or be nested at `result.structured_output`; the platform accepts both. It must use schema version `1.0`:

- Check-in: `stage: "check_in"`, `outcome: arrived | not_arrived | no_human_answer | unclear | wrong_assignment`, the three boolean `identity` match fields, nullable ISO `reported_at` and `callback_at`, nullable `exception_code`, and string `summary`.
- Check-out: `stage: "check_out"`, `outcome: checked_out | still_on_duty | no_human_answer | unclear | wrong_assignment`, nullable ISO `reported_at` and `callback_at`, nullable `exception_code`, and string `summary`.

For identity matching, use meaning and call evidence rather than exact full-string equality: a clear partial name can match a longer expected name (for example, “Ram” for “Ram Kumar”). Compare distinctive address/locality names and accept obvious speech-recognition spelling or transliteration variants when consistent with the expected address (for example, “Subiksha Nagar” for “1 Subiksha Nagar, Chennai, Tamil Nadu”). Do not invent details the caregiver did not say or mark a match when evidence conflicts. If voicemail, iPhone Live Voicemail, an automated screening voice, or a recorded greeting answers and the caregiver never speaks, return `no_human_answer`; attendance is not confirmed and the normal bounded no-answer retry policy runs. If a person clearly takes over and responds, analyze that human conversation normally.

No-answer can be reported as a call status or, when a device's voicemail/live-screening audio is mistaken for an answered call, as the post-call outcome `no_human_answer`. Both use the configured bounded no-answer retry policy. The status poller also routes `no_answer`, `not_answered`, `unanswered`, `busy`, `failed`, and `timeout` to that policy. If ChiefVoice sends a `call.failed` event with failure code `no_answer`, `not_answered`, `unanswered`, or `busy`, the platform uses that same policy. Other retryable call failures use the separate bounded technical retry. A `call.post_call.failed` event such as `transcript_missing` is not assumed to mean no answer; it goes to review because the provider reports post-call/transcript failure without confirming whether the caregiver answered.

For `not_arrived` or `still_on_duty`, return `callback_at` as an absolute ISO 8601 timestamp with timezone offset only when the caregiver agrees to a specific follow-up time. The platform schedules the existing follow-up template at that time. If the result is `unclear`, required identity checks fail, or a requested callback has no valid time, the platform sends the stage to review rather than confirming attendance.

The webhook updates the attempt using provider `chiefvoice`, stores the post-call result, and queues deterministic attendance validation and artifact retrieval. The worker polls `GET /v1/calls/{session_id}` and `GET /v1/calls/{session_id}/post-call`, then downloads recordings from `GET /v1/calls/{session_id}/recording` using the same Bearer API key. Recordings are stored in private MinIO under the owning organization/session/attempt; the UI streams them through its authenticated recording route. Transcript text is saved when returned in the call status, post-call result, or webhook envelope. Missing artifacts are retried for a bounded period without logging their contents. Set `CHIEFVOICE_RECORDING_ALLOWED=true` for new calls only when recording is enabled for the ChiefVoice API/account; the default remains off.

## Environment

Required ChiefVoice variables:

```dotenv
CHIEFVOICE_URL=https://core.elvoryx.in
CHIEFVOICE_API_KEY=
CHIEFVOICE_TEMPLATE_CHECK_IN_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_IN_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CARE_MANAGER_ESCALATION_LIVE_ID=
CHIEFVOICE_TEMPLATE_CARE_MANAGER_ESCALATION_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CHECK_IN_RETRY_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_IN_RETRY_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_RETRY_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_RETRY_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CHECK_IN_FOLLOW_UP_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_IN_FOLLOW_UP_POST_CALL_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_FOLLOW_UP_LIVE_ID=
CHIEFVOICE_TEMPLATE_CHECK_OUT_FOLLOW_UP_POST_CALL_ID=
# Optional; leave blank to use this API's default assigned templates.
CHIEFVOICE_CALLER_ID=
ATHULYA_LATE_SCHEDULE_GRACE_MINUTES=2
CHIEFVOICE_TIMEOUT_MS=20000
CHIEFVOICE_RECORDING_ALLOWED=false
CHIEFVOICE_ARTIFACT_POLL_INTERVAL_MS=30000
CHIEFVOICE_ARTIFACT_POLL_MAX_ATTEMPTS=12
CHIEFVOICE_POLL_INITIAL_MS=15000
CHIEFVOICE_POLL_INTERVAL_MS=15000
CHIEFVOICE_POLL_MAX_ATTEMPTS=60
CHIEFVOICE_WEBHOOK_SECRET=
CHIEFVOICE_WEBHOOK_CALLBACK_URL=https://calls.elvoryx.in/api/call-service/webhooks/chiefvoice
```

ChiefVoice validates the selected templates against the API key before dialing: unassigned templates return `403`, and missing or disabled templates return `404`. Those errors retain their HTTP status and a sanitized reason and are not retried as the same job. Template IDs are scoped to the API key; set every scenario ID to an enabled template assigned to that key. Also configure `DATABASE_URL`, `DEFAULT_ORGANIZATION_ID`, storage settings, and Athulya attendance API credentials.

## Commands

```bash
npm ci
npm run migrate
npm run start
npm run worker
npm test
```

Run the API and worker as separate processes. Apply migrations before deploying the new worker version.
