# AWS scheduling infrastructure

This Terraform root supports environment-isolated AWS deployments. Set the required `environment` input to `dev` or `prod`; resource names, schedule groups, queues, Lambda roles, and alarms are environment-specific. Read [environment setup, deployment commands, cost estimates, CI/CD, and operational readiness](../ENVIRONMENTS.md) before applying.

AWS provisions EventBridge one-time schedules and a periodic recovery tick, encrypted SQS wake and dead-letter queues, the schedule-manager Lambda, an SQS-to-GCP worker bridge Lambda, least-privilege IAM, CloudWatch log groups and alarms. PostgreSQL remains the system of record; SQS messages only wake the durable DB queue. Lambda tokens are fetched at runtime from environment-specific AWS Secrets Manager secrets.

Use only the environment-specific remote state and tfvars examples under `infra/environments/<env>/`. Do not use a Dev role or state bucket against Production. Apply AWS after GCP Gateway is available, then set the AWS schedule-manager URL in that same environment's GCP configuration.
