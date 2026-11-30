# GCP infrastructure

This Terraform root supports environment-isolated GCP deployments. Set the required `environment` input to `dev` or `prod`; names and IAM identities are suffixed accordingly. Read [environment setup, deployment commands, cost estimates, CI/CD, and operational readiness](../ENVIRONMENTS.md) before applying.

The GCP side provisions Artifact Registry, Cloud Run API/worker/frontend, Cloud Functions Gen 2 handlers for Sarvam callbacks and Athulya synchronization, API Gateway, Cloud Tasks, Cloud Scheduler, Secret Manager IAM bindings, a private VPC/NAT and a private PostgreSQL VM with a 30 GiB disk and daily snapshots, plus a private GCS recordings bucket.

Use only the environment-specific remote state and tfvars examples under `infra/environments/<env>/`. Never use a Dev service account or backend against Production. Do not apply a plan until its environment, project, state prefix, bucket, and resource names have been reviewed.
