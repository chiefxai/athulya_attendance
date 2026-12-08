# Isolated GCP-native QA deployment (testing)

Use a new GCP project, dedicated versioned private GCS state bucket, independent QA Secret Manager credentials, PostgreSQL, recordings and real Sarvam test workspace/agent. Never use the client's existing Dev/Prod project, state, database, Sarvam workspace, gateway or frontend domain.

## Credentials only

Create the GitHub environment qa, restricted to testing and with required reviewers. Configure these environment variables:

- GCP_QA_PROJECT_ID (a dedicated QA project, not Dev/Prod)
- GCP_QA_REGION (asia-south1)
- GCP_QA_WIF_PROVIDER (full projects/.../locations/global/workloadIdentityPools/.../providers/... name)
- GCP_QA_DEPLOYER_SERVICE_ACCOUNT (QA deployer email)
- GCP_QA_TF_STATE_BUCKET (private versioned bucket containing attendance-qa)

Configure the environment secret GCP_QA_TFVARS_JSON as JSON matching gcp.tfvars.example, with secret IDs only. Use GCP Workload Identity Federation restricted to this repository, the qa environment and testing ref. Do not create long-lived service-account keys. A QA project administrator must enable billing, required APIs, and the build service account's required Cloud Build/logging permissions. Grant the deployer scoped permissions to manage the resources declared by infra/gcp and QA state; verify the actual Cloud Functions build identity (the template grants source and image permissions to the project's default Compute service account).

Create independent secrets with enabled versions before planning: attendance-qa-postgres-password, attendance-qa-redis-password (retained by the existing VM bootstrap), attendance-qa-database-url, attendance-qa-api-admin-token, attendance-qa-athulya-encryption-key (32 random bytes encoded as 64 hex characters), attendance-qa-sarvam-api-key, attendance-qa-sarvam-context-token, attendance-qa-call-task-secret. Use the same call-task secret ID in both runtime maps. DB URL must use attendance_qa, the matching URL-encoded bootstrap password, 10.42.0.10:5432, and attendance_calls_qa. Use a separate authorized real Sarvam workspace and agent. Terraform generates the independent mock Athulya key. No AWS credentials or AWS Terraform state are required.

## Deployment

The manual QA workflow is restricted to testing and the protected qa environment. Run registry first (targeted registry bootstrap), plan (review the resource actions), then apply after explicit approval. Plan builds/pushes the commit-tagged image if it is missing; it does not apply infrastructure. Apply creates a fresh guarded plan, applies it, executes the migration job, sets the Sarvam gateway origin using the Terraform output, and verifies API Gateway health. Only enable schedulers after controlled tests. The activation options default to false on every run.

GitHub can require a new workflow file to exist on the default branch before it supports workflow_dispatch. Do not merge testing to main to bypass this requirement. If unavailable, use the reviewed local Terraform route below from a fresh checkout of testing. The QA state prefix is always attendance/qa/gcp. Never reuse a Dev/Prod initialized directory.

```sh
# Copy gcp.backend.hcl.example and gcp.tfvars.example to ignored local files
# and fill in the QA-only values. Start with both scheduler flags false.
terraform -chdir=infra/gcp init -reconfigure -backend-config=../environments/qa/gcp.backend.hcl
terraform -chdir=infra/gcp plan -var-file=../environments/qa/gcp.tfvars -target=google_artifact_registry_repository.images -out=qa-registry.tfplan
# Review and apply only in QA, then build/push immutable backend image.
terraform -chdir=infra/gcp apply qa-registry.tfplan
# Set api_image and worker_image to that immutable image.
terraform -chdir=infra/gcp plan -var-file=../environments/qa/gcp.tfvars -out=qa-gcp.tfplan
terraform -chdir=infra/gcp show qa-gcp.tfplan
# Review project, identities, names and every deletion; then apply only the reviewed plan.
terraform -chdir=infra/gcp apply qa-gcp.tfplan
# Explicitly select the QA project/region and run the migration job.
# Set sarvam_gateway_origin to https:// plus api_gateway_url output.
# Plan, review and apply again before any real call test.
```

The legacy AWS example files in this folder are not used for native QA. Never run Terraform in infra/aws for QA.

## Activation and validation

Live Athulya is blocked. Select Mock Athulya; QA has no seeded phone fixtures. Create synthetic assignments with consenting phone recipients only. Sarvam is real and may incur charges. There is no separate phone allowlist; ordinary phone validation remains. Configure Sarvam callback/context URLs with the verified QA gateway and no production credentials.

- Test manual import, scheduled delivery, duplicate/retried tasks, four active calls plus six waiting, and immediate slot-release dispatch.
- Test authenticated callbacks, delayed/duplicate callbacks, and missing callback verification. Unconfirmed provider completion must retain its slot; investigate unresolved calls manually.
- Verify source mode is preserved for attendance submission, database state, recordings, and private OIDC task delivery.
- Enable qa_enable_native_maintenance for 15-minute reconciliation and daily retention. Enable qa_enable_auto_sync separately for twice-daily import.
- Compare matched workloads and billing; the VM, disks, snapshots and NAT remain always-on charges.

For frontend, configure a separate Vercel QA project using the existing frontend build/proxy configuration with only the QA gateway URL. Never reassign Dev/Prod domains. Frontend deployment is separate from the QA backend workflow.

Dev/Prod retain their existing scheduling path. No promotion or live cutover is authorized by these changes.
