# AWS scheduler and queue bridge

AWS provides a low-volume scheduler path into the GCP application. EventBridge publishes a one-minute wake event to an encrypted SQS queue. SQS invokes a small Lambda bridge (maximum concurrency five), which authenticates through Google API Gateway and requests one bounded work batch from the private, scale-to-zero Cloud Run worker service.

The worker's PostgreSQL job table remains the authoritative durable queue. GCP's Cloud Scheduler runs a schedule-sync function at 00:00 and 12:00 Asia/Kolkata; it fetches/upserts schedule data and asks the AWS schedule-manager Lambda to create a one-time EventBridge Scheduler schedule for each due Postgres job. The scheduled target contains only the Postgres job ID. At the due time it writes a wake signal to the worker SQS queue. SQS contains only wake signals, so duplicate delivery is safe and losing an individual signal does not lose business work: the next scheduled tick will find due jobs. EventBridge has its own delivery DLQ; messages that repeatedly fail in Lambda go to a separate worker DLQ. Both SQS queues use managed encryption. SQS visibility timeout (900 seconds) exceeds six times Lambda's 120 second timeout. Lambda reports partial batch failures and is limited to five concurrent invocations; keep this aligned with the GCP worker maximum.

## Inputs

- `aws_region`: AWS region for EventBridge, SQS, Lambda, and logs.
- `api_gateway_url`: HTTPS Google API Gateway hostname/base URL, without a trailing slash.
- `api_gateway_key`: Google API key restricted to the specific API Gateway API.
- `scheduler_token`: high-entropy token of at least 32 random bytes; same Secret Manager value as `EVENTBRIDGE_SCHEDULER_TOKEN` in GCP.
- `schedule_manager_token`: separate high-entropy token (at least 32 random bytes) used by the GCP sync function to authenticate with the AWS schedule manager; store the same value as `EVENTBRIDGE_SCHEDULE_MANAGER_TOKEN` in GCP Secret Manager.

Supply both credentials from CI/CD secret storage. The values are installed as Lambda environment variables and are also present in Terraform state. Use an encrypted, private S3 state bucket with tightly scoped access and native state locking; do not enable plan/state artifacts for untrusted pull requests.

Initialize and deploy with `terraform init -backend-config=backend.hcl`, `terraform plan`, and `terraform apply`. `backend.hcl` is ignored and should point to a dedicated state key for this environment. `terraform output` returns the schedule manager URL, wake/DLQ queue URLs, and EventBridge rule ARN. Add the schedule manager URL to GCP `aws_schedule_manager_url` and apply GCP again to unpause the twice-daily sync job. Alert on `attendance-worker-dlq-nonempty`; also review the EventBridge delivery DLQ and Lambda error/throttle metrics during operations.

This small cross-cloud bridge avoids routing the worker to a private GCP database over a paid inter-cloud VPN. The worker still needs Google API Gateway access, while all Postgres traffic stays on GCP private networking. The one-time schedules are evaluated in UTC at minute precision and self-delete after execution; EventBridge Scheduler retains completed one-time schedules against quota unless deletion is configured. The separate recovery rule still wakes the worker every minute. User-facing call starts remain governed by the separate Cloud Tasks queue and the application concurrency lease.
