# Athulya Attendance Call Service

Attendance automation for scheduled caregiver check-in and check-out calls. The app owns scheduling, retries, attendance policy, audit history, and delivery to the Athulya platform. Sarvam Voice Agents handles outbound telephony, the live conversation, and call-result extraction.

## Cloud architecture

```mermaid
flowchart LR
  UI[Dashboard / Athulya API] --> API[Cloud Run API]
  API --> DB[(PostgreSQL + Redis on private 4 GiB GCE VM)]
  CloudScheduler[GCP Cloud Scheduler<br/>00:00 and 12:00 Asia/Kolkata] --> Sync[Schedule sync Cloud Function]
  Sync -->|fetch, deduplicate, persist| DB
  Sync -->|create one-time schedule per due call job| ScheduleManager[AWS schedule-manager Lambda]
  ScheduleManager --> EventBridge[EventBridge Scheduler<br/>one-time triggers]
  EventBridge --> WakeQueue[Encrypted SQS wake queue]
  Recovery[EventBridge recovery rule<br/>every minute] --> WakeQueue
  WakeQueue --> Bridge[AWS Lambda bridge]
  Bridge --> Gateway[Google API Gateway]
  Gateway --> Worker[Cloud Run Worker Service]
  DB --> Worker[Cloud Run Worker Service]
  Worker -->|due place-call job| Tasks[Cloud Tasks rate-limited queue]
  Tasks -->|OIDC + task secret| API
  API -->|start outbound call| Sarvam[Sarvam Voice Agents]
  Sarvam --> Staff[Caregiver]
  Sarvam -->|per-attempt callback URL| Gateway[Google API Gateway]
  Gateway --> Function[Cloud Run function]
  Function -->|verify token, persist result| DB
  Function -->|transactional follow-up jobs| DB
  Worker -->|confirmed attendance| Athulya[Athulya platform API]
```

Cloud Tasks limits dispatch to 0.25 starts/second (15 per minute). The application reserves at most three live call slots by default, leaving one of Sarvam's documented four pay-as-you-go concurrency slots for other organization traffic. Calls that exceed the app's active-call limit remain scheduled in the durable job queue. Sarvam 429 responses use Cloud Tasks retry; ambiguous timeouts after a call request are not automatically redialed, because Sarvam's instant outbound endpoint does not document an idempotency key and may have accepted the call.

Cloud Tasks caps HTTP dispatch concurrency, which is not the same as live conversations. The durable active-call slot stays reserved in PostgreSQL until the Sarvam completion callback updates the attempt. This is the cross-instance guard that prevents more than the configured number of concurrent calls from this application.

## Sarvam setup

Store cloud runtime credentials in GCP Secret Manager and put secret IDs, never secret values, in Terraform inputs. Never commit secrets:

- `SARVAM_API_KEY` — workspace API key with permission to create instant outbound calls.
- `SARVAM_ORG_ID`, `SARVAM_WORKSPACE_ID`, `SARVAM_APP_ID`, `SARVAM_APP_VERSION`, `SARVAM_CONNECTION_ID`, and `SARVAM_AGENT_PHONE_NUMBER` — the published Sarvam agent and assigned telephony connection.
- `SARVAM_CONTEXT_TOKEN` — random secret of at least 32 bytes, set as a custom header in the Sarvam agent's on-start tool. The tool calls `POST /api/call-service/sarvam/context` through API Gateway. Map the returned `agent_variables` to the agent's configured input variables. It includes the minimum identity and schedule details needed by the current call flow. The context lookup only succeeds when exactly one live attempt matches the destination phone number; ambiguous matches fail closed.
- `SARVAM_WEBHOOK_BASE_URL` — API Gateway URL ending in `/api/call-service/webhooks/sarvam`; Terraform sets it on the worker. Each call gets its own random callback token and token hash stored in the attempt record.
- `CALL_TASK_SHARED_SECRET` — separate random secret of at least 32 bytes, shared between the worker task publisher and private task handler.

Sarvam's instant outbound API documents the recipient phone and callback URL, but not campaign input-variable transfer. The app therefore uses the Sarvam on-start tool to fetch the live attempt's expected identity, schedule, language, retry context, and prompt instructions. The agent must use those expected values to check the caller's answers without revealing them first. Mark identity variables as PII in Sarvam. Configure check-in output variables as the versioned schema: `schema_version="1.0"`, `stage="check_in"`, `outcome` (`arrived`, `not_arrived`, `no_human_answer`, `unclear`, or `wrong_assignment`), `identity` with three boolean match fields (`caregiver_name_matches`, `patient_name_matches`, `patient_address_matches`), nullable `reported_at`, `callback_at`, `exception_code`, plus `summary` and `transcript_summary`. For check-out, use `stage="check_out"`, `outcome` (`checked_out`, `still_on_duty`, `no_human_answer`, `unclear`, or `wrong_assignment`), the same nullable timestamps/exception, and both summaries. Care-manager calls use `outcome` (`notified`, `unable_to_contact`, or `unclear`), `escalation_message_delivered`, and both summaries. Match the final variable names and types exactly so the existing attendance decision rules can validate them.

The instant outbound webhook documentation does not specify a signature header. The app uses a random 256-bit, per-attempt callback credential in the URL, stores only its SHA-256 hash, checks that the callback's attempt ID matches, and deduplicates the event in PostgreSQL. Do not replace this callback URL with a static unauthenticated endpoint.

## ChiefVoice transition fallback

Set `CALL_PROVIDER=chiefvoice` only for an explicitly configured transition environment. ChiefVoice owns the live conversation and post-call extraction; the app selects the configured template for each scenario and supplies operational context. Keep caregiver identity available for the greeting, but do not expose patient identity or address during the live conversation. Supply patient/caregiver identity to the post-call workflow only for reconciliation, and mark identity values as PII in the provider. The agent should support Chennai Thunglish, partial names, locality-only addresses, and confirmed readbacks. Retain the existing versioned result fields and attendance decision rules when switching providers; ChiefVoice calls continue to use signed webhooks or bounded status polling as configured.

## Local development

Copy `.env.docker.example` to `.env` and configure PostgreSQL, a private GCS bucket, its S3-compatible HMAC credentials for local Compose use, API keys, and the selected call provider before starting the stack. Cloud Run Dev uses native GCS OAuth with bucket-scoped runtime service accounts and does not require HMAC keys; see the [GCP storage setup](infra/gcp/README.md). Compose writes recordings to the configured bucket, so they persist independently of local containers. For local Sarvam calls, point `SARVAM_WEBHOOK_BASE_URL` and `PUBLIC_BASE_URL` at a secured HTTPS development tunnel to the API and use a random `SARVAM_CONTEXT_TOKEN`; configure the Sarvam on-start tool to call `/api/call-service/sarvam/context` with that token. Production uses the Cloud Run Function and API Gateway provisioned by `infra/gcp`. `CALL_PROVIDER=chiefvoice` remains available as a transition fallback.

For manual startup:

```bash
cd backend
npm ci
npm run migrate
npm run start
```

In another terminal, run `npm run worker`.

## Attendance processing

- Each assignment creates separate check-in and check-out tasks.
- PostgreSQL remains the source of truth for attendance records, due schedules, leases, and transactional follow-up work.
- The worker hands due outbound calls to Cloud Tasks. Cloud Tasks enforces provider dispatch rate and retries task-level transient failures.
- Sarvam completion callbacks are routed through API Gateway to a Cloud Run function, which verifies the per-attempt credential and writes the result to PostgreSQL through private VPC networking.
- The worker validates the extracted result, applies deterministic attendance policy, and delivers confirmed events to Athulya with idempotency keys.
- Ambiguous, incomplete, or inconsistent results go to human review.

## GCP deployment

Dev and Production Terraform live under [`infra/gcp`](infra/gcp/README.md). They provision Cloud Run API/frontend services, a scale-to-zero Cloud Run worker service, Cloud Tasks, Cloud Functions for schedule ingestion and webhooks, a private 4 GiB VM with PostgreSQL and password-protected Redis on a 30 GiB disk, private Cloud Storage, Secret Manager access, migrations, and Google API Gateway. The app uses a standard PostgreSQL `DATABASE_URL` so another PostgreSQL provider can replace the VM later. AWS EventBridge sends one-minute wakeups through encrypted SQS and a bounded Lambda bridge to the protected GCP worker route for maintenance/recovery. PostgreSQL is authoritative for queued work; Cloud Tasks enforces outbound call dispatch limits. Follow the GCP guide to set up the Sarvam app variables and secrets before enabling calls.

Cloud deployments store API keys, callback tokens, scheduler tokens, Cloud Tasks secrets, and database passwords in GCP Secret Manager. Cloud Run accesses the private recordings bucket with its attached IAM service identity; local Compose may use S3-compatible GCS HMAC credentials. AWS Lambda retrieves its assigned secrets through Workload Identity Federation. Keep Terraform inputs limited to secret IDs and rotate credentials under your organization policy.
