# Isolated cloud environments

`infra/gcp` and `infra/aws` are the reusable root modules. The `environment` variable is required and restricted to `dev`, `qa`, or `prod`; resource names, service accounts, queues, schedules, Cloud Run services, API Gateway, Cloud Tasks, DB network/VM, and monitoring resources include that environment. The recordings bucket is globally named by input and must also include the environment (for example `company-attendance-dev-recordings`). The databases, PostgreSQL and Redis Secret Manager secret IDs, GCP Secret Manager secret IDs used by AWS federation, and project/account IDs must be distinct. Do not point a Dev input at a Production project, AWS account, bucket, secret, or state backend.

The checked-in examples under `infra/environments/{dev,prod}` are placeholders, not deployable credentials. Each environment uses independent GCS state (`attendance/dev/gcp` or `attendance/prod/gcp`) and independent S3 state (`attendance/dev/aws-eventbridge.tfstate` or `attendance/prod/aws-eventbridge.tfstate`). State buckets must be created first, private, encrypted, versioned, and accessible only to the matching deploy identity. AWS backend uses the native S3 lock file. Never share state or copy a state file between environments.

## Architecture and operational tradeoffs

Both environments have the same path: Cloud Scheduler invokes the sync function twice a day; the function fetches schedules, deduplicates them into PostgreSQL, and emits durable work. The private GCE VM runs PostgreSQL as the authoritative attendance/job store and authenticated Redis for cache or ephemeral workloads. The schedule manager creates one-time EventBridge Scheduler entries; Scheduler sends only a job ID to encrypted SQS. A periodic EventBridge wake plus the SQS bridge invokes the private Cloud Run worker through API Gateway. Cloud Tasks rate-limits call starts; a transactional PostgreSQL lease enforces the live Sarvam concurrency ceiling. Sarvam post-call events go through API Gateway to the callback function, which authenticates the attempt token, deduplicates, and writes results/artifacts to PostgreSQL and the environment's GCS recordings bucket.

The Dev VM is intentionally a separate single-zone `e2-medium` (2 vCPU, 4 GiB RAM) with a 30 GiB balanced boot disk, daily snapshots retained for 14 days, and its own private VPC. Its current storage path is compatible with a later Postgres provider change because services use `DATABASE_URL`; rebuilding or restoring the VM does require DB backup procedures. It is not high availability or point-in-time recovery: a zone or VM failure requires restoring a snapshot, so the current backup interval gives up to roughly 24 hours of data (RPO) and restoration takes operator time (RTO measured in hours). Test restore before production promotion. Do not state that PITR exists; it does not.

Dev defaults use a two-call live cap, lower Cloud Run maximum instances, zero minimum instances, and 14-day data/recording retention. Production defaults keep the existing three-call application cap and 90-day retention. Each uses its own Sarvam key/agent, Athulya test integration, database, private recordings bucket, and webhook/task/scheduler credentials. Dev Cloud Run accesses GCS with its runtime service identity; only local S3-compatible access needs HMAC credentials. Use test phone numbers only in Dev; the workflow does not place calls automatically.

## Cost controls and estimate

This is a planning estimate for a low-volume Dev environment with application resources in `asia-south1`, API Gateway in `asia-northeast1`, and AWS in `ap-south-1`, in USD per 730-hour month. It excludes Sarvam minutes, taxes, negotiated discounts, internet egress, large recordings, and any provider/organization licensing. Validate with the Google and AWS calculators after setting expected usage; regional rates and free tiers can change.

| Resource | Approximate monthly cost / behavior |
| --- | --- |
| One always-on e2-medium DB VM | About $24 using the published $0.0335/hour compute rate; compute continues while idle. |
| 30 GiB balanced persistent disk | About $3–$5 at published balanced-disk rates; charged for provisioned capacity. |
| Daily snapshots (14 days) | Usage based on changed snapshot blocks; reserve roughly $1–$10 until measured. |
| Cloud NAT and public IP | Roughly $4.60/month for one assigned VM plus one external IP at published hourly rates, before processed bytes and network egress. |
| Cloud Run API, worker, frontend, functions | Scale-to-zero; low request volume may fit in free allowances, but VPC/networking, builds and storage still bill. Worker max instances is lower in Dev. |
| API Gateway, Cloud Tasks, Scheduler | Request based; API Gateway documents the first 2M monthly calls as free, then $3/M. Scheduler pricing is per job. |
| GCS recordings, Cloud Logging/Monitoring, Secret Manager, Artifact Registry | Usage based; retention removes old recordings, but logs, snapshots and image tags should be monitored. |
| EventBridge Scheduler and SQS | Usage based; Scheduler currently includes 14M monthly invocations in its free tier, and SQS has 1M monthly requests in its free tier. Lambda and CloudWatch are additional usage based items. |

For a lightly used Dev environment, budget approximately **$40–$100/month plus variable usage**. The DB VM, its disk/snapshots, NAT/IP, logs and retained artifacts persist charges even when the app receives no requests. Cloud Run scales to zero, but the database VM cannot. An exact total requires region- and usage-specific calculator inputs. Estimate inputs are based on current [Compute Engine](https://cloud.google.com/products/compute/pricing/general-purpose), [Persistent Disk](https://cloud.google.com/compute/disks-image-pricing), [Cloud NAT](https://cloud.google.com/nat/pricing), [Cloud Run](https://cloud.google.com/run/pricing), [API Gateway](https://cloud.google.com/api-gateway/pricing), [EventBridge Scheduler](https://aws.amazon.com/eventbridge/pricing/), and [SQS](https://aws.amazon.com/sqs/pricing/) pricing pages.

Sarvam dispatch defaults use its published Voice Agents PAYG ceilings of four concurrent calls and 20 call starts per minute, shared across the organization. Re-check [Sarvam plan limits](https://docs.sarvam.ai/voice-agents/pricing) before raising Dev or Prod concurrency or dispatch rates.

## One-time cloud prerequisites

Create a separate GCP project and AWS account or isolated AWS deployment account for Dev. Enable billing and APIs, and create private/versioned state buckets before Terraform initialization. Configure GitHub OIDC separately for each cloud:

- GCP: Workload Identity Federation provider restricted to this GitHub repository and the intended `dev` branch/environment; grant the Dev deploy service account only the permissions needed for Artifact Registry, Terraform-managed resources, Cloud Run, IAM bindings, Secret Manager access bindings, and GCS state. Production uses a different provider/service account/project.
- AWS: OIDC role trust restricted to this repository and `dev` GitHub environment; scope it to the Dev state bucket and Dev resources. Production has a different role and state bucket/account. No long-lived service-account key or AWS access key belongs in GitHub.
- Create Dev Secret Manager secret *names* before applying GCP Terraform, then add test values to those secrets. At minimum the maps in `dev/gcp.tfvars.example` need independent DB URL/password, the separate Redis VM password secret (`redis_password_secret_id`), API admin token, Athulya encryption key/credentials, Sarvam key/context token, Cloud Tasks shared secret, EventBridge tokens,  Store the PostgreSQL bootstrap password in its own secret. The CI inputs contain secret IDs only.
- Create a Google API key dedicated to API Gateway operations, restrict it to this gateway/API, and store its value in the Dev GCP Secret Manager secret referenced by `aws_lambda_secret_env.API_GATEWAY_KEY`. The AWS bridge reads it at runtime using Workload Identity Federation. Do not use a Production API key in Dev.
- Create the three GCP Secret Manager secrets referenced by `aws_lambda_secret_env` for API Gateway key, EventBridge scheduler token, and schedule manager token. Put the Dev values there. The AWS Lambda roles authenticate through GCP Workload Identity Federation and receive `roles/secretmanager.secretAccessor` only on their assigned secrets.
- Create a separate Dev Sarvam agent/connection and Athulya test tenant with controlled numbers and test records. Never put production destinations or keys into Dev.
- Dev runtime services access recordings through native GCS IAM. Do not create HMAC keys or add storage access keys to the Dev Secret Manager maps.
- Configure GitHub repository/environment variables and secrets below. `GCP_*_TFVARS_JSON` and `AWS_*_TFVARS_JSON` contain JSON matching the corresponding example files, with GCP Secret Manager IDs only (never secret values).

## GitHub Actions setup

Create GitHub environments `dev`, `dev-approval`, `production-plan`, `production-approval`, and `production`. The Dev workflow runs tests/build/audits/format/validate automatically on `dev`; deployment can only proceed from `dev` and waits at the `dev-approval` environment before it can reach any Terraform plan/apply. Configure that environment with required reviewers during initial environment provisioning. Keep `dev` for Dev credentials and deployment branch rule `dev`.

The Production workflow has no push trigger; it only runs via `workflow_dispatch` from `main` with `release=true`. It builds and stores binary GCP/AWS plans as a one-day immutable Actions artifact, then pauses at the separate `production-approval` environment. After reviewer approval, the `production` environment job downloads those exact plans, verifies commit, plan digests, state lineage/serial/content, project/account IDs, backend paths and namespaces, then applies without re-planning. Configure `production-approval` with required reviewers and `main` as its only deployment branch. Configure `production-plan` and `production` with the matching isolated Production credentials/variables and OIDC subjects. Restrict repository/artifact read access to reviewers because plan files can contain sensitive infrastructure values. The existing `deploy-vm.yml` VM rollback workflow is not replaced.

The protected Production workflow requires initialized GCP/AWS Terraform states and the known cross-cloud endpoint variables `GCP_PROD_API_GATEWAY_URL` and `AWS_PROD_SCHEDULE_MANAGER_URL`; it fails closed if these are not available. Seed the registry and remote states through the separately reviewed/approved bootstrap path before using this workflow. It must not be used to bootstrap an empty Production environment.

For the `dev` environment, define variables:

- `GCP_DEV_WIF_PROVIDER`, `GCP_DEV_DEPLOYER_SERVICE_ACCOUNT`, `GCP_DEV_PROJECT_ID`, `GCP_DEV_REGION`, `GCP_DEV_ARTIFACT_REGISTRY_REPOSITORY`, `GCP_DEV_TF_STATE_BUCKET`.
- `AWS_DEV_DEPLOY_ROLE_ARN`, `AWS_DEV_ACCOUNT_ID`, `AWS_DEV_TF_STATE_BUCKET`.

For Production configure `production-plan` with read-only `GCP_PROD_PLAN_SERVICE_ACCOUNT` and `AWS_PROD_PLAN_ROLE_ARN`, plus `GCP_PROD_WIF_PROVIDER`, `GCP_PROD_PROJECT_ID`, `GCP_PROD_REGION`, `GCP_PROD_ARTIFACT_REGISTRY_REPOSITORY`, `GCP_PROD_TF_STATE_BUCKET`, `GCP_PROD_API_GATEWAY_URL`, `AWS_PROD_ACCOUNT_ID`, `AWS_PROD_TF_STATE_BUCKET`, and `AWS_PROD_SCHEDULE_MANAGER_URL`. Configure `production` with deployer `GCP_PROD_DEPLOYER_SERVICE_ACCOUNT`, `AWS_PROD_DEPLOY_ROLE_ARN`, the matching WIF provider, and the same environment-specific project, state and endpoint variables. Add environment secrets `GCP_PROD_TFVARS_JSON`, `AWS_PROD_TFVARS_JSON` to both environments. `production-approval` needs reviewers and no cloud secrets. Restrict who can read/update all values. Keep state bucket names distinct and containing `attendance-dev`/`attendance-prod`; keep exact backend prefix/key `attendance/<env>/gcp` and `attendance/<env>/aws-eventbridge.tfstate`.

The Dev environment also needs `AWS_DEV_ACCOUNT_ID`. Add `GCP_DEV_TFVARS_JSON` and `AWS_DEV_TFVARS_JSON` to `dev`. The GCP tfvars must set `frontend_domain = "dev.calls.elvoryx.in"`. Keep all values for each environment independent.

The Dev deploy job writes Terraform outputs back to the GitHub `dev` environment after a successful health check. Add `GH_ENVIRONMENT_VARIABLES_TOKEN` as a `dev` environment secret, using a fine-grained token restricted to this repository with **Environments: write** permission. The workflow upserts `GCP_DEV_API_URL`, `GCP_DEV_FRONTEND_URL`, `GCP_DEV_FRONTEND_DOMAIN`, `GCP_DEV_API_GATEWAY_URL`, `GCP_DEV_ARTIFACT_REGISTRY_REPOSITORY`, `GCP_DEV_RECORDINGS_BUCKET`, `AWS_DEV_SCHEDULE_MANAGER_URL`, `AWS_DEV_WORKER_QUEUE_URL`, `AWS_DEV_WORKER_DLQ_URL`, `AWS_DEV_SCHEDULER_DELIVERY_DLQ_URL`, `AWS_DEV_SCHEDULE_DELIVERY_DLQ_URL`, and `AWS_DEV_EVENT_RULE_ARN`. These are non-secret resource outputs; cloud credentials and runtime secrets remain in Workload Identity Federation and GCP Secret Manager.

The Dev frontend is served by Vercel at `https://dev.calls.elvoryx.in`; candidate builds use `https://preview.athulya.elvoryx.in`. Dev Terraform does not provision a frontend Cloud Run service or load balancer.

The Dev workflow runs tests, frontend build, npm audits, Terraform formatting/validation, then waits for the `dev-approval` gate before cloud work. Before every Terraform plan/apply it verifies authenticated GCP project, AWS STS account, separate state buckets/paths, tfvars project/environment, bucket/repository/secret namespaces, and the AWS-to-GCP federation identity. It then builds SHA-tagged images, provisions Dev only, runs one migration job, and checks frontend/API health. Production plans and binary plans are only produced by a manual workflow on main; approval and apply are separate jobs. The exact saved plan artifact is applied only if commit, digest and remote state still match. No plan text grep is used as the isolation boundary.

### Local Dev Terraform commands

Copy the examples into ignored local files and fill in the actual environment's values. Do not commit any filled-in file:

```sh
cp infra/environments/dev/gcp.backend.hcl.example infra/environments/dev/gcp.backend.hcl
cp infra/environments/dev/aws.backend.hcl.example infra/environments/dev/aws.backend.hcl
cp infra/environments/dev/gcp.tfvars.example infra/environments/dev/gcp.tfvars
cp infra/environments/dev/aws.tfvars.example infra/environments/dev/aws.tfvars

terraform -chdir=infra/gcp init -backend-config=../environments/dev/gcp.backend.hcl
terraform -chdir=infra/gcp plan -var-file=../environments/dev/gcp.tfvars -out=dev-gcp.tfplan
terraform -chdir=infra/gcp show dev-gcp.tfplan
# Review the Dev-only plan before applying.
terraform -chdir=infra/gcp apply dev-gcp.tfplan

terraform -chdir=infra/gcp output -raw migration_job_name
gcloud run jobs execute "$(terraform -chdir=infra/gcp output -raw migration_job_name)" --region asia-south1 --wait

terraform -chdir=infra/aws init -backend-config=../environments/dev/aws.backend.hcl
terraform -chdir=infra/aws plan -var-file=../environments/dev/aws.tfvars -out=dev-aws.tfplan
terraform -chdir=infra/aws show dev-aws.tfplan
# Review the Dev-only plan before applying.
terraform -chdir=infra/aws apply dev-aws.tfplan
```

After AWS reports `schedule_manager_url`, set that output in the Dev GCP tfvars, then plan/apply GCP again so the twice-daily sync job is enabled. On the very first bootstrap, leave the URL empty until AWS exists. `terraform output -raw api_gateway_url` yields the Gateway hostname; prefix it with `https://` for the AWS `api_gateway_url` input. Use a different working folder for Production and substitute only `infra/environments/prod/*`; keep the protected Production CI workflow as the normal release path.

## Validation and rollback

The CI health checks verify the public frontend and API Gateway health route. They do not prove a real telephone call, event delivery, post-call artifact retrieval, or restore. Perform manual Dev validation with controlled numbers and test data: sync and deduplicate Athulya data; confirm initial and follow-up schedules, EventBridge creation, SQS wake, and recovery tick; exercise Sarvam no-answer/busy/error/callback outcomes; replay a webhook and confirm idempotency; verify result/transcript/recording writes; inspect DLQs, Cloud Tasks, database disk, backup restore, and retention. Check API/worker 5xx alerts and AWS DLQ/age/Lambda alarms. Configure notification channels manually in Cloud Monitoring/CloudWatch; Terraform currently creates alert policies/alarms but does not select an email/chat destination.

For an app rollback, redeploy the preceding immutable image SHA through Dev CI and use a forward-fix migration if schema changes have been applied. Do not roll back destructive data/schema changes by restoring Production from Dev. For database failure, restore the Dev snapshot to a new VM/disk, validate it, then change only the Dev `DATABASE_URL` secret. Do not run `terraform destroy`; Dev resources contain persistent attendance data and state.

### Dev frontend Vercel cutover and retirement

Merge this change, approve the candidate in the Dev Vercel workflow, then run **Cut over Dev frontend DNS to Vercel**. After both domains serve the Vercel frontend and the auth API returns the expected unauthenticated JSON response, approve/rerun **Apply Dev infrastructure**. The migration preserves the old frontend image during a targeted deletion-protection update, then Terraform removes only the legacy Dev frontend resources. The plan guard rejects unrelated deletions in the same retirement plan. All environments have no Cloud Run frontend by default; moved blocks preserve legacy state addresses during retirement. The full Dev release builds backend images only; run the dedicated Vercel workflow after bootstrap for frontend deployment. Existing GitHub GCP frontend service/IP output variables are obsolete; do not use them for DNS.

If GitHub does not expose the new DNS workflow until it exists on the default branch, edit only the `dev.calls` A record in the Vercel DNS dashboard (from `34.120.34.65` to `76.76.21.21`). Confirm both hostnames are working before approving the infrastructure apply. No zone-wide DNS replacement is required.

### Production Vercel frontend

Use a separate CLI-managed Vercel project (no automatic Git deployments). Move athulya.elvoryx.in from the Dev project to the Production project during a reviewed cutover; it must be verified with no Git branch assignment. Configure production variables VERCEL_PROD_ORG_ID, VERCEL_PROD_PROJECT_ID, VERCEL_PROD_DOMAIN (athulya.elvoryx.in), GCP_PROD_API_GATEWAY_URL and secret VERCEL_PROD_TOKEN (optional VERCEL_PROD_AUTOMATION_BYPASS_SECRET). Never reuse the Dev project or gateway. The Production workflow stages, verifies, and promotes an exact production build on main only after approval. The full Production release calls the same workflow after backend apply and migrations. For existing Production Cloud Run infrastructure, run the standalone Vercel frontend workflow first, verify authenticated flows, then run Prepare Production frontend retirement and the protected Production release with the reviewed deletion plan. Fresh Production deployments create no frontend Cloud Run resource. The temporary frontend_removal_stage is false for normal plans and exists only for deletion-protection migration.

Production hostname configuration is intentionally deferred until the operator confirms the isolated Production environment and is ready for cutover. The currently used dev.elvoryx.in hostname is not changed by this PR. Set VERCEL_PROD_DOMAIN in both production-plan and production environments when ready; this value must be identical in plan and apply. Do not reassign the final hostname or retire the existing frontend until the Production project and gateway are verified.

### Dev cutover recovery

PR #79 changes the legacy frontend Terraform addresses to indexed instances. Targeted backend workflows normalize the two old state addresses under the existing state concurrency lock before planning, without deleting or updating Cloud Run frontend resources. If the infrastructure workflow stops at frontend verification, first complete the DNS cutover and check the reported HTTP status, Vercel header and asset marker. If preview is protected, configure the optional dev environment secret VERCEL_DEV_AUTOMATION_BYPASS_SECRET. It is used only against the Preview hostname, never against the public Dev or Production host. Run Apply Dev infrastructure again only after both frontend URLs and authentication are verified.

Dev frontend retirement resumes safely after partial applies: verify both Vercel hosts, prepare Cloud Run deletion protection if the service remains, then retire exact legacy frontend instances one at a time (forwarding rules, proxies, maps/certificate, backend, NEG, address, IAM, service). Each targeted destroy plan must delete only the selected Dev resource. Already absent instances are skipped. The normal GCP infrastructure plan runs after ordered retirement. Production still uses its separate approved release workflow.

## QA sandbox

Use the `testing` branch and the isolated `qa` environment described in [QA deployment](environments/qa/README.md). QA and Dev each provision their own independent Mock Athulya service; Production does not. Live Athulya is disabled in QA. Sarvam remains the real calling provider. QA does not require a phone allowlist; it uses valid recipients from mock assignments. Native QA uses GCP Cloud Tasks, not AWS, with event-driven work publication and provider-capacity wakeups. Automatic sync and native reconciliation/retention start disabled until explicitly enabled. Existing Dev and Prod workflows and credentials are not used for QA. The old QA AWS examples are legacy only; do not provision them.
