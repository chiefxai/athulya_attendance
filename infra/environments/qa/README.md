# QA deployment from the testing branch

QA is a third Terraform environment, not an alias for Dev or Production. Use a dedicated GCP project, AWS account or independently approved QA account, GCS/S3 state buckets, secrets, database, recordings and Sarvam test credentials. Never use the client's Dev database, gateway, credentials, frontend domains or state files.

## Safety defaults

- No mock platform service or mock credentials in QA (Dev only).
- Empty QA phone allowlist blocks all outbound recipients at the application layer, even if live mode is requested. Add only consenting QA test numbers after validation.
- Twice-daily sync and AWS recovery start disabled. Manual import worker remains available for a test-only integration.
- QA API and worker each have one revision-level maximum instance. Worker HTTP concurrency is four; request-based billing is enabled.
- Use synthetic schedules only. Do not configure a real Athulya endpoint/key or reuse a live Sarvam workspace.

## Bootstrap and deploy

1. Check out `testing`. The branch runs validation CI without cloud credentials. Fix any failures first.
2. Create dedicated QA cloud project/account credentials and private state buckets with versioning. Create QA secret IDs and values using the examples in this directory. Initialize registry and build/push immutable API and worker images using the existing Docker build process. Do not commit the filled-in inputs.
3. Copy the four .example files in this directory to names without .example and fill placeholders. Keep `aws_schedule_manager_url` empty on initial GCP bootstrap.
4. Use a fresh checkout/work directory; verify authenticated GCP project and AWS account before each plan. Never reconfigure an existing Dev/Prod Terraform checkout.
5. Plan GCP, verify all changed names and identities belong exclusively to QA, then apply only the reviewed saved plan:

```sh
terraform -chdir=infra/gcp init -reconfigure -backend-config=../environments/qa/gcp.backend.hcl
terraform -chdir=infra/gcp plan -var-file=../environments/qa/gcp.tfvars -out=qa-gcp.tfplan
terraform -chdir=infra/gcp show qa-gcp.tfplan
# After review: terraform -chdir=infra/gcp apply qa-gcp.tfplan
```

Execute the QA migration job in the explicitly selected QA project and region; verify the database contains synthetic data only. Set `api_gateway_url` in AWS inputs to the QA gateway origin.

```sh
terraform -chdir=infra/aws init -reconfigure -backend-config=../environments/qa/aws.backend.hcl
terraform -chdir=infra/aws plan -var-file=../environments/qa/aws.tfvars -out=qa-aws.tfplan
terraform -chdir=infra/aws show qa-aws.tfplan
# After review: terraform -chdir=infra/aws apply qa-aws.tfplan
```

Set `aws_schedule_manager_url` and `sarvam_gateway_origin` in QA GCP inputs from the QA outputs; review/apply a fresh QA plan. Keep auto-sync/recovery disabled until credentials and call safety have been checked. Enable them explicitly for controlled recovery/load tests.

## Frontend and GitHub

Create a separate Vercel project with the QA API Gateway URL using the existing frontend build/proxy configuration. Do not reassign the Dev or Production domains. A QA-only hostname is optional. The GitHub `qa` deployment environment must be created by a repository administrator and restricted to branch `testing`; do not copy existing Dev/Prod secrets. This commit does not automatically apply infrastructure or deploy a frontend.

## Validation

Test authenticated API requests, single-instance concurrency, scheduled jobs, idempotency, provider-capacity deferrals, webhook processing and billable instance time with synthetic data. Compare the same workload before and after the billing changes. Only after passing review should changes be promoted to Dev/Prod.
