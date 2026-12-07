# GCP infrastructure

This Terraform root supports environment-isolated GCP deployments. Set the required `environment` input to `dev`, `qa`, or `prod`; names and IAM identities are suffixed accordingly. Read [environment setup, deployment commands, cost estimates, CI/CD, and operational readiness](../ENVIRONMENTS.md) before applying.

The GCP side provisions Artifact Registry, Cloud Run API/worker/frontend, Cloud Functions Gen 2 handlers for Sarvam callbacks and Athulya synchronization, API Gateway, Cloud Tasks, Cloud Scheduler, Secret Manager IAM bindings, a private VPC/NAT and a private 4 GiB PostgreSQL and Redis VM with a 30 GiB disk and daily snapshots, plus a private GCS recordings bucket. The API Gateway uses `api_gateway_region` (`asia-northeast1` by default), separate from the application region, because API Gateway is not available in `asia-south1`.

The VM runs PostgreSQL and password-protected Redis on private addresses; TCP 5432 and 6379 accept traffic only from the private subnet. Create separate Secret Manager secrets for the PostgreSQL and Redis passwords, application credentials, and the three AWS Lambda secrets listed in `aws_lambda_secret_env`; set their IDs and the AWS account ID in the environment tfvars. Redis is provisioned for private application workloads; PostgreSQL remains the source of durable application and queue state. GCP creates an AWS Workload Identity Federation provider constrained to the two environment-specific Lambda roles, then grants each role access to only its required GCP Secret Manager secrets.

Dev Cloud Run deploys the Athulya mock platform as a single independent, IAM-protected service named `attendance-dev-mock-athulya`, with zero minimum instances and request-based billing. No mock service, runtime identity, invoker grants, or mock configuration is created in Prod. The Dev API, worker, and twice-daily sync function invoke it over HTTPS using their Cloud Run identity tokens and the existing Secret Manager API key. The endpoint is routable but does not grant public invocation. Fixture state stays in the same PostgreSQL table and organization state key; no data migration is necessary. The Settings switch routes schedule sync and attendance submission to this mock. It does not simulate Sarvam voice calls.

The API and HTTP worker explicitly set `cpu_idle = true` for request-based billing. Keep scheduled recovery and import wakeups enabled. Test cold starts, manual and automatic sync, mock schedule CRUD, attendance submissions, call dispatch retries, and callback-driven follow-up before promotion. The standalone local worker is unchanged. A deployment identity must have permission to attach the new mock runtime service account. Review Terraform plans for both environments; do not apply from the testing branch to the client pilot.

Use only the environment-specific remote state and tfvars examples under `infra/environments/<env>/`. Never use a Dev service account or backend against Production. Do not apply a plan until its environment, project, state prefix, bucket, and resource names have been reviewed.


Dev recordings use the Cloud Storage JSON API and the Cloud Run API/worker service identities, which have bucket-scoped object access. This avoids service-account HMAC keys and works with organizations that enforce `iam.disableServiceAccountKeyCreation`. The S3-compatible mode remains available for local Compose or legacy environments.

### Sarvam callback origin

Set `sarvam_gateway_origin` to the deployed HTTPS API Gateway origin (`https://<default_hostname>`, without a path). The OpenAPI `host` is the managed service name, not the public gateway endpoint. Dev workflows read the existing Terraform gateway output and the full bootstrap sets the origin on its final apply. Production plan and apply use the same environment gateway URL. An empty origin is only for initial bootstrap: call placement fails closed until it is set. Keep dispatch paused during bootstrap and recovery. Do not use a direct Cloud Function URL or a per-task URL. Context lookup is `/api/call-service/sarvam/context`; call result callbacks use `/api/call-service/webhooks/sarvam/<attempt>/<token>`.

### Dev live calling recipient policy

The Dev deployment now explicitly selects `dev_call_recipient_mode = "live"` by default. This permits valid Indian mobile numbers belonging to the existing attendance assignment or its care manager, without the test-only phone allowlist. It does not remove phone validation, call capacity, dispatch deduplication, or application authentication. It does not change the separate Production environment. Set `dev_call_recipient_mode = "allowlist"` in the environment's Terraform inputs to restore test-only calling. At runtime, missing or unrecognized mode values retain the allowlist restriction. Both the API and worker receive the same policy.

Before applying the live mode, pause the outbound queue and stop the general maintenance trigger; inspect pending Cloud Tasks, queued and running jobs, and stale or uncertain provider attempts. Do not resume historical or mock jobs indiscriminately. Use only consenting/authorized recipients in mock fixtures. Verify a controlled call before enabling normal dispatch. Mock data mode is not a simulated calling provider and can trigger real calls. This change does not enable or resume queues or schedulers itself.

### Worker-owned outbound calls

QA uses the worker-owned Cloud Tasks execution path by default. For Dev/Prod, set `call_dispatch_to_worker=true` only after the controlled queue reconciliation described in [QA deployment](../environments/qa/README.md). The API continues serving frontend operations and queueing durable jobs; the worker performs outbound provider execution. Provider callbacks remain on their dedicated function.

### QA and Dev Athulya connection selection

The standalone mock Athulya service is provisioned in Dev and QA (separate environment-scoped secrets and IAM). In Settings > Athulya Integration, select Mock Athulya API to use it for imports and attendance submission. The mock URL is shown read-only and validated against the provisioned endpoint; live credentials are never reused for it. QA blocks live Athulya; Production has no mock service. Sarvam remains real and QA calls use valid mobile numbers from mock attendance assignments without a separate allowlist. Drain/reconcile pending work before switching sources in Dev; source provenance isolation is not implemented by this selector.
