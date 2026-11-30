# AWS scheduler and queue bridge

AWS provides a low-volume scheduler path into the GCP application. EventBridge publishes a one-minute wake event to an encrypted SQS queue. SQS invokes a small Lambda bridge (maximum concurrency five), which authenticates through Google API Gateway and requests one bounded work batch from the private, scale-to-zero Cloud Run worker service.

The worker's PostgreSQL job table remains the authoritative durable queue. SQS contains only wake signals, so duplicate delivery is safe and losing an individual signal does not lose business work: the next scheduled tick will find due jobs. EventBridge has its own delivery DLQ; messages that repeatedly fail in Lambda go to a separate worker DLQ. Both SQS queues use managed encryption. SQS visibility timeout (900 seconds) exceeds six times Lambda's 120 second timeout. Lambda reports partial batch failures and is limited to five concurrent invocations; keep this aligned with the GCP worker maximum.

## Inputs

- `aws_region`: AWS region for EventBridge, SQS, Lambda, and logs.
- `api_gateway_url`: HTTPS Google API Gateway hostname/base URL, without a trailing slash.
- `api_gateway_key`: Google API key restricted to the specific API Gateway API.
- `scheduler_token`: high-entropy token of at least 32 random bytes; same Secret Manager value as `EVENTBRIDGE_SCHEDULER_TOKEN` in GCP.

Supply both credentials from CI/CD secret storage. The values are installed as Lambda environment variables and are also present in Terraform state. Use an encrypted, private S3 state bucket with tightly scoped access and native state locking; do not enable plan/state artifacts for untrusted pull requests.

Initialize and deploy with `terraform init -backend-config=backend.hcl`, `terraform plan`, and `terraform apply`. `backend.hcl` is ignored and should point to a dedicated state key for this environment. `terraform output` returns wake/DLQ queue URLs and the EventBridge rule ARN. Alert on `attendance-worker-dlq-nonempty`; also review the EventBridge delivery DLQ and Lambda error/throttle metrics during operations.

This small cross-cloud bridge avoids routing the worker to a private GCP database over a paid inter-cloud VPN. The worker still needs Google API Gateway access, while all Postgres traffic stays on GCP private networking. Expected scheduling granularity is one minute. User-facing call starts remain governed by the separate Cloud Tasks queue and the application concurrency lease.
