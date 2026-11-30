# Isolated cloud environments

`infra/gcp` and `infra/aws` are the reusable root modules. The `environment` variable is required and restricted to `dev` or `prod`; resource names, service accounts, queues, schedules, Cloud Run services, API Gateway, Cloud Tasks, DB network/VM, and monitoring resources include that environment. The recordings bucket is globally named by input and must also include the environment (for example `company-attendance-dev-recordings`). The databases, Secret Manager secret IDs, AWS Secrets Manager secret ARNs, and project/account IDs must be distinct. Do not point a Dev input at a Production project, AWS account, bucket, secret, or state backend.

The checked-in examples under `infra/environments/{dev,prod}` are placeholders, not deployable credentials. Each environment uses independent GCS state (`attendance/dev/gcp` or `attendance/prod/gcp`) and independent S3 state (`attendance/dev/aws-eventbridge.tfstate` or `attendance/prod/aws-eventbridge.tfstate`). State buckets must be created first, private, encrypted, versioned, and accessible only to the matching deploy identity. AWS backend uses the native S3 lock file. Never share state or copy a state file between environments.

## Architecture and operational tradeoffs

Both environments have the same path: Cloud Scheduler invokes the sync function twice a day; the function fetches schedules, deduplicates them into PostgreSQL, and emits durable work. PostgreSQL on the private GCE VM remains authoritative for attendance and jobs. The schedule manager creates one-time EventBridge Scheduler entries; Scheduler sends only a job ID to encrypted SQS. A periodic EventBridge wake plus the SQS bridge invokes the private Cloud Run worker through API Gateway. Cloud Tasks rate-limits call starts; a transactional PostgreSQL lease enforces the live Sarvam concurrency ceiling. Sarvam post-call events go through API Gateway to the callback function, which authenticates the attempt token, deduplicates, and writes results/artifacts to PostgreSQL and the environment's GCS recordings bucket.

The Dev VM is intentionally a separate single-zone `e2-medium` (2 vCPU, 4 GiB RAM) with a 30 GiB balanced boot disk, daily snapshots retained for 14 days, and its own private VPC. Its current storage path is compatible with a later Postgres provider change because services use `DATABASE_URL`; rebuilding or restoring the VM does require DB backup procedures. It is not high availability or point-in-time recovery: a zone or VM failure requires restoring a snapshot, so the current backup interval gives up to roughly 24 hours of data (RPO) and restoration takes operator time (RTO measured in hours). Test restore before production promotion. Do not state that PITR exists; it does not.

Dev defaults use a two-call live cap, lower Cloud Run maximum instances, zero minimum instances, and 14-day data/recording retention. Production defaults keep the existing three-call application cap and 90-day retention. Each uses its own Sarvam key/agent, Athulya test integration, database, storage HMAC key, and webhook/task/scheduler credentials. Use test phone numbers only in Dev; the workflow does not place calls automatically.

## Cost controls and estimate

This is a planning estimate for a low-volume Dev environment in `asia-south1` / AWS `ap-south-1`, in USD per 730-hour month. It excludes Sarvam minutes, taxes, negotiated discounts, internet egress, large recordings, and any provider/organization licensing. Validate with the Google and AWS calculators after setting expected usage; regional rates and free tiers can change.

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
- Create Dev Secret Manager secret *names* before applying GCP Terraform, then add test values to those secrets. At minimum the maps in `dev/gcp.tfvars.example` need independent DB URL/password, API admin token, Athulya encryption key/credentials, Sarvam key/context token, Cloud Tasks shared secret, EventBridge tokens, and storage HMAC access/secret values. Store the PostgreSQL bootstrap password in its own secret. The CI inputs contain secret IDs only.
- Create a Google API key dedicated to API Gateway operations, restrict it to this gateway/API, and store its value in the Dev AWS Secrets Manager secret referenced by `api_gateway_key_secret_arn`. The AWS bridge reads it at runtime. Do not use a Production API key in Dev.
- Create the three AWS Secrets Manager secret ARNs shown in `dev/aws.tfvars.example` for API Gateway key, EventBridge scheduler token, and schedule manager token. Give each the Dev value; the Lambda roles only receive `GetSecretValue` on their assigned ARNs. Copy the matching scheduler/schedule-manager values to the corresponding GCP Secret Manager secrets.
- Create a separate Dev Sarvam agent/connection and Athulya test tenant with controlled numbers and test records. Never put production destinations or keys into Dev.
- After GCP's first full apply creates the recordings storage service account, generate a Cloud Storage HMAC key for that identity and put its access/secret values into the two Dev storage Secret Manager entries. Rotate both values before revoking an old key.
- Configure GitHub repository/environment variables and secrets below. `GCP_*_TFVARS_JSON` and `AWS_*_TFVARS_JSON` contain JSON matching the corresponding example files, with secret IDs/ARNs only (never secret values).

## GitHub Actions setup

Create GitHub environments `dev` and `production`. `dev` can deploy automatically on pushes to `dev`. Configure `production` with required reviewers, deployment branch rule `main`, and no bypass for ordinary contributors. The Production workflow has no push trigger; it only runs via `workflow_dispatch` from `main`, and apply requires the explicit `release=true` input plus Production environment approval. The existing `deploy-vm.yml` VM rollback workflow is not replaced.

For the `dev` environment, define variables:

- `GCP_DEV_WIF_PROVIDER`, `GCP_DEV_DEPLOYER_SERVICE_ACCOUNT`, `GCP_DEV_PROJECT_ID`, `GCP_DEV_REGION`, `GCP_DEV_ARTIFACT_REGISTRY_REPOSITORY`, `GCP_DEV_TF_STATE_BUCKET`.
- `AWS_DEV_DEPLOY_ROLE_ARN`, `AWS_DEV_TF_STATE_BUCKET`.

For the `production` environment, create matching `GCP_PROD_*` and `AWS_PROD_*` variables with only Production values. Add two environment secrets per environment: `GCP_{DEV|PROD}_TFVARS_JSON`, `AWS_{DEV|PROD}_TFVARS_JSON`. Restrict who can read/update them. Keep all values for each environment independent.

The Dev workflow runs tests, frontend build, npm audits, Terraform formatting/validation, then builds SHA-tagged images and applies Dev Terraform only. It bootstraps only the Dev Artifact Registry repository, creates/updates the GCP stack, runs the migration Cloud Run job once for that deployment, applies AWS queues/EventBridge/Lambdas, then updates GCP with the AWS schedule manager URL and checks frontend/API health. It prints a Terraform plan in the run log and fails if obvious `prod` identifiers appear in a Dev plan. The production workflow follows the same release sequence only after it is explicitly dispatched from `main` and approved in the protected environment; keep its Production backend buckets, credentials and tfvars completely separate.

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
