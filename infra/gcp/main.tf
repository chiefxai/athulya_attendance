terraform {
  required_version = ">= 1.7"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 7.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "google-beta" {
  project = var.project_id
  region  = var.region
}

resource "random_password" "mock_platform_api_key" {
  count   = contains(["dev", "qa"], var.environment) ? 1 : 0
  length  = 48
  special = false
}

resource "google_secret_manager_secret" "mock_platform_api_key" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = "attendance-${var.environment}-mock-platform-api-key"
  replication {
    auto {}
  }
  labels = { environment = var.environment, purpose = "mock-platform" }
}

resource "google_secret_manager_secret_version" "mock_platform_api_key" {
  count       = contains(["dev", "qa"], var.environment) ? 1 : 0
  secret      = google_secret_manager_secret.mock_platform_api_key[0].id
  secret_data = random_password.mock_platform_api_key[0].result
}

resource "google_secret_manager_secret_iam_member" "mock_platform_api_key" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = google_secret_manager_secret.mock_platform_api_key[0].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

resource "google_secret_manager_secret_iam_member" "mock_platform_api_key_worker" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = google_secret_manager_secret.mock_platform_api_key[0].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.worker.email}"
}

variable "project_id" { type = string }
variable "aws_account_id" {
  type        = string
  default     = ""
  description = "AWS account for legacy scheduling only. Leave empty for native QA."
  validation {
    condition     = var.aws_account_id == "" || can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "aws_account_id must be a 12-digit AWS account ID."
  }
}
variable "aws_lambda_secret_env" {
  type        = map(string)
  default     = {}
  description = "GCP Secret Manager secret IDs consumed by legacy AWS Lambdas."
}
variable "dev_mock_athulya_origin" {
  type        = string
  default     = ""
  description = "Existing Dev mock service HTTPS URI, read before planning to avoid unknown function environment maps."
  validation {
    condition     = var.dev_mock_athulya_origin == "" || can(regex("^https://attendance-dev-mock-athulya-[a-z0-9.-]+[.]run[.]app$", var.dev_mock_athulya_origin))
    error_message = "Use the live attendance-dev-mock-athulya Cloud Run HTTPS URI."
  }
}

variable "dev_native_tasks_enabled" {
  type        = bool
  default     = false
  description = "Opt in to native scheduling in Dev only after the reviewed cutover."
}

variable "dev_native_queues_prepared" {
  type        = bool
  default     = false
  description = "Keep prepared Dev native queues and publisher IAM without activating native job processing."
}

variable "dev_legacy_worker_gateway_fenced" {
  type        = bool
  default     = false
  description = "Revoke only the Dev gateway's worker invoker grant before native cutover."
}

variable "dev_reconcile_cron" {
  type        = string
  default     = "*/15 * * * *"
  description = "Stored cadence for the paused Dev reconciliation and legacy import jobs; never used for periodic execution in native Dev."
}

variable "dev_enable_native_maintenance" {
  type        = bool
  default     = false
  description = "Deprecated compatibility input. Native Dev reconciliation remains paused; use dev_enable_native_retention for retention."
}

variable "dev_enable_native_retention" {
  type        = bool
  default     = false
  description = "Enable only daily Dev data retention after cutover validation."
}

variable "dev_enable_native_auto_sync" {
  type        = bool
  default     = false
  description = "Enable the Dev twice-daily sync after native cutover validation."
}

variable "qa_native_tasks_enabled" {
  type        = bool
  default     = false
  description = "Use the native Cloud Tasks architecture in isolated QA only."
}

variable "qa_enable_native_maintenance" {
  type        = bool
  default     = false
  description = "Enable native QA reconciliation and retention after database migrations."
}

variable "qa_reconcile_cron" {
  type        = string
  default     = "*/15 * * * *"
  description = "Fallback reconciliation cadence, not the normal call trigger."
}

variable "qa_enable_auto_sync" {
  type        = bool
  default     = false
  description = "Enable the QA twice-daily sync only after configuring an isolated test Athulya integration."
}

variable "call_dispatch_to_worker" {
  type        = bool
  default     = false
  description = "Move Cloud Tasks call execution to Worker. Always enabled in QA; enable in Dev/Prod only after reconciling legacy API-targeted tasks."
}

variable "environment" {
  type        = string
  description = "Isolated deployment name; use dev, qa, or prod."
  validation {
    condition     = contains(["dev", "qa", "prod"], var.environment)
    error_message = "environment must be dev, qa, or prod."
  }
}
variable "region" {
  type    = string
  default = "asia-south1"
}
variable "database_name" {
  type    = string
  default = "attendance_calls"
}
variable "database_user" {
  type    = string
  default = "attendance"
}
variable "database_password_secret_id" {
  type        = string
  description = "Secret Manager secret ID containing the PostgreSQL password used to bootstrap the VM database role."
}
variable "redis_password_secret_id" {
  type        = string
  description = "Secret Manager secret ID containing the Redis password for the private database VM."
}
variable "sarvam_gateway_origin" {
  type        = string
  default     = ""
  description = "Actual deployed API Gateway HTTPS origin; empty only during initial bootstrap. Set from the gateway output, not the OpenAPI service host."
  validation {
    condition     = var.sarvam_gateway_origin == "" || can(regex("^https://[a-z0-9-]+[.]([a-z0-9-]+[.])*gateway[.]dev$", var.sarvam_gateway_origin))
    error_message = "sarvam_gateway_origin must be the deployed HTTPS gateway.dev origin, without a path."
  }
}
variable "api_image" { type = string }
variable "worker_image" { type = string }
variable "frontend_image" {
  type    = string
  default = ""
}

# Only used for the legacy frontend retirement. Normal plans never provision a Cloud Run frontend.
variable "frontend_removal_stage" {
  type    = bool
  default = false
}
variable "vercel_prod_domain" {
  type    = string
  default = ""
  validation {
    condition     = contains(["", "athulya.elvoryx.in"], var.vercel_prod_domain)
    error_message = "Production Vercel hostname must be explicitly configured as athulya.elvoryx.in."
  }
}
variable "frontend_domain" {
  type        = string
  default     = ""
  description = "Legacy frontend hostname used only during retirement."
  validation {
    condition     = var.frontend_domain == "" || can(regex("^[a-z0-9.-]+$", lower(var.frontend_domain)))
    error_message = "frontend_domain must be a DNS hostname or an empty string."
  }
}
variable "artifact_registry_repository_id" {
  type        = string
  description = "Environment-specific Docker repository ID in Artifact Registry."
}
variable "aws_schedule_manager_url" {
  type        = string
  default     = ""
  description = "AWS Lambda Function URL output used to create one-time EventBridge Scheduler call schedules."
  validation {
    condition     = var.aws_schedule_manager_url == "" || startswith(var.aws_schedule_manager_url, "https://")
    error_message = "aws_schedule_manager_url must be an HTTPS URL when configured."
  }
}
variable "default_organization_id" { type = string }
variable "api_secret_env" {
  type        = map(string)
  description = "Environment variable name to Secret Manager secret ID. Include DATABASE_URL, API_KEY_ADMIN_TOKEN, ATHULYA_CREDENTIALS_ENCRYPTION_KEY, SARVAM_API_KEY, SARVAM_CONTEXT_TOKEN, CALL_TASK_SHARED_SECRET, EVENTBRIDGE_SCHEDULER_TOKEN, and optional storage credentials for S3-compatible mode."
}
variable "worker_secret_env" {
  type        = map(string)
  description = "Environment variable name to Secret Manager secret ID. Include DATABASE_URL, EVENTBRIDGE_SCHEDULER_TOKEN, SARVAM_API_KEY, CALL_TASK_SHARED_SECRET, and any configured integration/storage secrets used by the worker."
}
variable "sarvam_org_id" { type = string }
variable "sarvam_workspace_id" { type = string }
variable "sarvam_app_id" { type = string }
variable "sarvam_app_version" {
  type    = number
  default = 1
}
variable "sarvam_connection_id" { type = string }
variable "sarvam_agent_phone_number" { type = string }
variable "bucket_name" { type = string }
variable "object_storage_mode" {
  type        = string
  default     = "s3_compatible"
  description = "Use IAM-authenticated native GCS for recordings or the S3-compatible XML API."
  validation {
    condition     = contains(["gcs", "s3_compatible"], var.object_storage_mode)
    error_message = "object_storage_mode must be gcs or s3_compatible."
  }
}
variable "recording_retention_days" {
  type        = number
  default     = 90
  description = "Maximum retention for call recordings and artifacts in the private GCS bucket."
  validation {
    condition     = var.recording_retention_days >= 1 && var.recording_retention_days <= 3650
    error_message = "recording_retention_days must be between 1 and 3650."
  }
}
variable "data_retention_days" {
  type        = number
  default     = 90
  description = "Retention period for stored transcripts and other application data governed by DATA_RETENTION_DAYS."
  validation {
    condition     = var.data_retention_days >= 1 && var.data_retention_days <= 3650
    error_message = "data_retention_days must be between 1 and 3650."
  }
}
variable "sarvam_recording_allowed" {
  type        = bool
  default     = true
  description = "Fetch and retain Sarvam recordings in GCS. Set false when recording consent/policy does not permit it."
}
variable "api_gateway_api_id" {
  type        = string
  description = "Unique environment-specific API Gateway ID (for example attendance-dev-call-api)."
}
variable "api_gateway_region" {
  type        = string
  default     = "asia-northeast1"
  description = "Supported API Gateway deployment region; it can differ from the application region."
  validation {
    condition = contains([
      "asia-northeast1", "australia-southeast1", "europe-west1", "europe-west2",
      "us-east1", "us-east4", "us-central1", "us-west2", "us-west3", "us-west4"
    ], var.api_gateway_region)
    error_message = "api_gateway_region must be a supported API Gateway region."
  }
}
variable "sarvam_max_active_calls" {
  type        = number
  default     = 3
  description = "App-level ceiling; defaults to 3 to leave one PAYG concurrency slot for other organization traffic."
  validation {
    condition     = var.sarvam_max_active_calls >= 1 && var.sarvam_max_active_calls <= 4
    error_message = "sarvam_max_active_calls must be between 1 and the PAYG plan's documented cap of 4."
  }
}
variable "sarvam_provider_max_concurrent_calls" {
  type        = number
  default     = 4
  description = "Shared Sarvam plan-level concurrent call ceiling across the organization."
  validation {
    condition     = var.sarvam_provider_max_concurrent_calls >= 1 && var.sarvam_provider_max_concurrent_calls <= 4
    error_message = "Pay-as-you-go Sarvam concurrency is capped at 4; update this validation when the plan changes."
  }
}
variable "sarvam_provider_max_calls_per_second" {
  type        = number
  default     = 0.333333
  description = "Sarvam pay-as-you-go limit of 20 call starts per minute, shared across the organization."
  validation {
    condition     = var.sarvam_provider_max_calls_per_second > 0 && var.sarvam_provider_max_calls_per_second <= 0.333333
    error_message = "Pay-as-you-go Sarvam supports at most 20 call starts per minute."
  }
}
variable "call_tasks_max_dispatches_per_second" {
  type        = number
  default     = 0.25
  description = "Cloud Tasks outbound call-start ceiling; must not exceed the Sarvam plan limit."
  validation {
    condition     = var.call_tasks_max_dispatches_per_second > 0 && var.call_tasks_max_dispatches_per_second <= 0.333333
    error_message = "Cloud Tasks call starts must be positive and no more than Sarvam's 20/minute PAYG limit."
  }
}
variable "call_tasks_max_concurrent_dispatches" {
  type        = number
  default     = 4
  description = "Concurrent short Cloud Tasks HTTP dispatches. This is separate from live call concurrency."
  validation {
    condition     = var.call_tasks_max_concurrent_dispatches >= 1 && var.call_tasks_max_concurrent_dispatches <= 5000
    error_message = "Cloud Tasks dispatch concurrency must be from 1 to 5000."
  }
}
variable "sarvam_webhook_min_instances" {
  type        = number
  default     = 0
  description = "Use 0 for lowest cost; set to 1 if webhook cold-start latency is unacceptable."
}

locals {
  native_tasks_enabled = (var.environment == "qa" && var.qa_native_tasks_enabled) || (var.environment == "dev" && var.dev_native_tasks_enabled)
  legacy_aws           = !local.native_tasks_enabled
  keep_legacy_aws      = local.legacy_aws || var.environment == "dev"
  postgres_private_ip  = google_compute_address.postgres.address
  api_gateway_host     = "${var.api_gateway_api_id}.apigateway.${var.project_id}.cloud.goog"
  api_runtime_secret_env = {
    for name, secret_id in var.api_secret_env : name => secret_id
    if(var.object_storage_mode != "gcs" || !contains(["OBJECT_STORAGE_ACCESS_KEY", "OBJECT_STORAGE_SECRET_KEY"], name)) && (local.legacy_aws || !startswith(name, "EVENTBRIDGE_"))
  }
  worker_runtime_secret_env = {
    for name, secret_id in var.worker_secret_env : name => secret_id
    if(var.object_storage_mode != "gcs" || !contains(["OBJECT_STORAGE_ACCESS_KEY", "OBJECT_STORAGE_SECRET_KEY"], name)) && (local.legacy_aws || !startswith(name, "EVENTBRIDGE_"))
  }
  api_gateway_spec = templatefile("${path.module}/openapi.yaml.template", {
    api_gateway_host    = local.api_gateway_host
    api_backend_url     = coalesce(google_cloud_run_v2_service.api.uri, "https://pending.invalid")
    worker_backend_url  = coalesce(google_cloud_run_v2_service.worker.uri, "https://pending.invalid")
    sarvam_function_url = coalesce(try(google_cloudfunctions2_function.sarvam_webhook.service_config[0].uri, null), "https://pending.invalid")
  })
  worker_executes_calls = local.native_tasks_enabled || var.environment == "qa" || var.call_dispatch_to_worker
  # Use the documented deterministic Cloud Run URL to avoid a reference from
  # the worker service's own environment back to its computed service URI.
  worker_task_origin = "https://attendance-${var.environment}-worker-${data.google_project.current.number}.${var.region}.run.app"
  call_task_origin   = local.worker_executes_calls ? local.worker_task_origin : coalesce(google_cloud_run_v2_service.api.uri, "https://pending.invalid")
  call_task_url      = "${local.call_task_origin}/api/call-service/internal/tasks/place-call"
}

data "google_project" "current" {
  project_id = var.project_id
}

# Cloud Functions' build service account must be pre-granted the Cloud Build,
# Artifact Registry, and logging roles by a project administrator. The deployment
# identity intentionally cannot change project-level IAM policy.
resource "google_storage_bucket_iam_member" "function_build_source_reader" {
  bucket = var.environment == "qa" && local.native_tasks_enabled ? google_storage_bucket.function_source.name : "gcf-v2-sources-${data.google_project.current.number}-${var.region}"
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${data.google_project.current.number}-compute@developer.gserviceaccount.com"
}

resource "google_artifact_registry_repository" "function_images" {
  location      = var.region
  repository_id = "attendance-${var.environment}-function-images"
  description   = "Function build images for the ${var.environment} Attendance Call Service environment."
  format        = "DOCKER"
  depends_on    = [google_project_service.required]
}

resource "google_artifact_registry_repository_iam_member" "function_build_image_writer" {
  project    = var.project_id
  location   = google_artifact_registry_repository.function_images.location
  repository = google_artifact_registry_repository.function_images.repository_id
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${data.google_project.current.number}-compute@developer.gserviceaccount.com"
}

resource "google_project_service" "required" {
  for_each = toset([
    "sts.googleapis.com", "apigateway.googleapis.com", "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com",
    "cloudbuild.googleapis.com", "cloudfunctions.googleapis.com", "cloudtasks.googleapis.com", "eventarc.googleapis.com",
    "iam.googleapis.com", "iamcredentials.googleapis.com", "run.googleapis.com", "cloudscheduler.googleapis.com", "servicemanagement.googleapis.com", "servicecontrol.googleapis.com",
    "compute.googleapis.com", "storage.googleapis.com", "secretmanager.googleapis.com", "monitoring.googleapis.com"
  ])
  service            = each.value
  disable_on_destroy = false
}

resource "google_iam_workload_identity_pool" "aws_lambdas" {
  count                     = local.keep_legacy_aws ? 1 : 0
  project                   = var.project_id
  workload_identity_pool_id = "attendance-${var.environment}-aws"
  display_name              = "Attendance ${var.environment} AWS"
  description               = "Short-lived federation for EventBridge Lambda access to GCP Secret Manager."
  depends_on                = [google_project_service.required]
}

resource "google_iam_workload_identity_pool_provider" "aws_lambdas" {
  count                              = local.keep_legacy_aws ? 1 : 0
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.aws_lambdas[0].workload_identity_pool_id
  workload_identity_pool_provider_id = "aws-lambda"
  display_name                       = "Attendance ${var.environment} AWS Lambda"
  attribute_mapping = {
    "google.subject"     = "assertion.arn"
    "attribute.aws_role" = "assertion.arn.extract('assumed-role/{role_name}/')"
  }
  attribute_condition = "assertion.arn.startsWith('arn:aws:sts::${var.aws_account_id}:assumed-role/attendance-${var.environment}-sqs-worker-bridge/') || assertion.arn.startsWith('arn:aws:sts::${var.aws_account_id}:assumed-role/attendance-${var.environment}-eventbridge-schedule-manager/')"
  aws {
    account_id = var.aws_account_id
  }
}

resource "google_secret_manager_secret" "aws_api_gateway_key" {
  count     = local.keep_legacy_aws ? 1 : 0
  project   = var.project_id
  secret_id = var.aws_lambda_secret_env["API_GATEWAY_KEY"]
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret" "aws_schedule_manager_token" {
  count     = local.keep_legacy_aws ? 1 : 0
  project   = var.project_id
  secret_id = var.aws_lambda_secret_env["EVENTBRIDGE_SCHEDULE_MANAGER_TOKEN"]
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "aws_worker_secrets" {
  for_each   = local.keep_legacy_aws ? toset([var.aws_lambda_secret_env["API_GATEWAY_KEY"], var.aws_lambda_secret_env["EVENTBRIDGE_SCHEDULER_TOKEN"]]) : toset([])
  project    = var.project_id
  secret_id  = each.value
  role       = "roles/secretmanager.secretAccessor"
  member     = "principalSet://iam.googleapis.com/projects/${data.google_project.current.number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.aws_lambdas[0].workload_identity_pool_id}/attribute.aws_role/attendance-${var.environment}-sqs-worker-bridge"
  depends_on = [google_secret_manager_secret.aws_api_gateway_key]
}

resource "google_secret_manager_secret_iam_member" "aws_schedule_manager_secret" {
  count      = local.keep_legacy_aws ? 1 : 0
  project    = var.project_id
  secret_id  = google_secret_manager_secret.aws_schedule_manager_token[0].secret_id
  role       = "roles/secretmanager.secretAccessor"
  member     = "principalSet://iam.googleapis.com/projects/${data.google_project.current.number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.aws_lambdas[0].workload_identity_pool_id}/attribute.aws_role/attendance-${var.environment}-eventbridge-schedule-manager"
  depends_on = [google_secret_manager_secret.aws_schedule_manager_token]
}

resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = var.artifact_registry_repository_id
  description   = "Immutable container images for the ${var.environment} Attendance Call Service environment."
  format        = "DOCKER"
  docker_config { immutable_tags = true }
  vulnerability_scanning_config { enablement_config = "INHERITED" }
  depends_on = [google_project_service.required]
}

resource "google_project_service_identity" "cloud_tasks" {
  provider   = google-beta
  project    = var.project_id
  service    = "cloudtasks.googleapis.com"
  depends_on = [google_project_service.required]
}

removed {
  from = google_sql_database_instance.attendance
  lifecycle { destroy = false }
}

removed {
  from = google_sql_database.attendance
  lifecycle { destroy = false }
}

removed {
  from = google_sql_user.attendance
  lifecycle { destroy = false }
}

resource "google_compute_network" "postgres" {
  name                    = "attendance-${var.environment}-postgres-network"
  auto_create_subnetworks = false
  depends_on              = [google_project_service.required]
}

resource "google_compute_subnetwork" "postgres" {
  name                     = "attendance-${var.environment}-postgres-subnet"
  region                   = var.region
  network                  = google_compute_network.postgres.id
  ip_cidr_range            = "10.42.0.0/24"
  private_ip_google_access = true
}

resource "google_compute_router" "postgres" {
  name    = "attendance-${var.environment}-postgres-router"
  region  = var.region
  network = google_compute_network.postgres.id
}

resource "google_compute_router_nat" "postgres" {
  name                               = "attendance-${var.environment}-postgres-nat"
  router                             = google_compute_router.postgres.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}

resource "google_compute_address" "postgres" {
  name         = "attendance-${var.environment}-postgres-internal-ip"
  region       = var.region
  address_type = "INTERNAL"
  address      = "10.42.0.10"
  subnetwork   = google_compute_subnetwork.postgres.id
}

resource "google_compute_firewall" "postgres" {
  name      = "attendance-${var.environment}-postgres-private-access"
  network   = google_compute_network.postgres.name
  direction = "INGRESS"
  allow {
    protocol = "tcp"
    ports    = ["5432"]
  }
  source_ranges = [google_compute_subnetwork.postgres.ip_cidr_range]
  target_tags   = ["attendance-${var.environment}-postgres"]
}

resource "google_compute_firewall" "redis" {
  name      = "attendance-${var.environment}-redis-private-access"
  network   = google_compute_network.postgres.name
  direction = "INGRESS"
  allow {
    protocol = "tcp"
    ports    = ["6379"]
  }
  source_ranges = [google_compute_subnetwork.postgres.ip_cidr_range]
  target_tags   = ["attendance-${var.environment}-postgres"]
}

resource "google_compute_firewall" "postgres_iap_ssh" {
  name      = "attendance-${var.environment}-postgres-iap-ssh"
  network   = google_compute_network.postgres.name
  direction = "INGRESS"
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["attendance-${var.environment}-postgres"]
}

resource "google_service_account" "postgres_vm" {
  account_id   = "attendance-${var.environment}-postgres-vm"
  display_name = "Attendance PostgreSQL and Redis VM"
}

resource "google_compute_disk" "postgres_boot" {
  name  = "attendance-${var.environment}-postgres-boot"
  zone  = "${var.region}-a"
  image = "debian-cloud/debian-12"
  size  = 30
  type  = "pd-balanced"
  lifecycle { prevent_destroy = true }
  depends_on = [google_project_service.required]
}

resource "google_compute_resource_policy" "postgres_snapshots" {
  name       = "attendance-${var.environment}-postgres-daily-snapshots"
  region     = var.region
  depends_on = [google_project_service.required]
  snapshot_schedule_policy {
    schedule {
      daily_schedule {
        days_in_cycle = 1
        start_time    = "20:00"
      }
    }
    retention_policy {
      max_retention_days    = 14
      on_source_disk_delete = "KEEP_AUTO_SNAPSHOTS"
    }
    snapshot_properties {
      guest_flush       = true
      storage_locations = [var.region]
      labels            = { purpose = "attendance-${var.environment}-postgres-backup" }
    }
  }
}

resource "google_compute_disk_resource_policy_attachment" "postgres_snapshots" {
  name = google_compute_resource_policy.postgres_snapshots.name
  disk = google_compute_disk.postgres_boot.name
  zone = google_compute_disk.postgres_boot.zone
}

resource "google_secret_manager_secret_iam_member" "postgres_password" {
  project   = var.project_id
  secret_id = var.database_password_secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_secret_manager_secret_iam_member" "redis_password" {
  project   = var.project_id
  secret_id = var.redis_password_secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_compute_instance" "postgres" {
  name                      = "attendance-${var.environment}-postgres"
  machine_type              = "e2-medium"
  zone                      = "${var.region}-a"
  allow_stopping_for_update = true
  tags                      = ["attendance-${var.environment}-postgres"]
  boot_disk {
    source      = google_compute_disk.postgres_boot.self_link
    auto_delete = false
  }
  network_interface {
    subnetwork = google_compute_subnetwork.postgres.id
    network_ip = google_compute_address.postgres.address
    stack_type = "IPV4_ONLY"
  }
  service_account {
    email  = google_service_account.postgres_vm.email
    scopes = ["https://www.googleapis.com/auth/cloud-platform"]
  }
  metadata_startup_script = templatefile("${path.module}/postgres-startup.sh.tftpl", {
    project_id                  = var.project_id
    database_password_secret_id = var.database_password_secret_id
    redis_password_secret_id    = var.redis_password_secret_id
    database_name               = var.database_name
    database_user               = var.database_user
  })
  labels = local.dev_outbox_listener_managed ? { attendance-outbox = "dev-postgres" } : {}
  metadata = merge({ enable-oslogin = "TRUE" }, local.dev_outbox_listener_managed ? {
    enable-osconfig          = "TRUE"
    attendance-outbox-script = base64encode(local.dev_outbox_listener_script)
  } : {})
  deletion_protection = true
  depends_on = [
    google_project_service.required,
    google_compute_disk_resource_policy_attachment.postgres_snapshots,
    google_secret_manager_secret_iam_member.postgres_password,
    google_secret_manager_secret_iam_member.redis_password,
    google_compute_router_nat.postgres,
  ]
}

resource "google_storage_bucket" "recordings" {
  name                        = var.bucket_name
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  lifecycle_rule {
    action { type = "Delete" }
    condition { age = var.recording_retention_days }
  }
  depends_on = [google_project_service.required]
}

resource "google_service_account" "api_gateway" {
  account_id   = "attendance-${var.environment}-api-gateway"
  display_name = "Attendance API Gateway backend invoker"
}

resource "google_service_account" "api" {
  account_id   = "attendance-${var.environment}-api"
  display_name = "Attendance API runtime"
}

resource "google_service_account" "worker" {
  account_id   = "attendance-${var.environment}-worker"
  display_name = "Attendance queue worker runtime"
}

resource "google_service_account" "recordings_s3" {
  count        = var.object_storage_mode == "s3_compatible" ? 1 : 0
  account_id   = "attendance-${var.environment}-recordings-s3"
  display_name = "Attendance recordings S3-compatible storage"
}

resource "google_service_account" "sarvam_webhook" {
  account_id   = "attendance-${var.environment}-sarvam-webhook"
  display_name = "Attendance Sarvam webhook function"
}

resource "google_service_account" "athulya_sync" {
  account_id   = "attendance-${var.environment}-athulya-sync"
  display_name = "Attendance scheduled Athulya sync function"
}

resource "google_service_account" "cloud_scheduler" {
  account_id   = "attendance-${var.environment}-cloud-scheduler"
  display_name = "Attendance Cloud Scheduler invoker"
}

resource "google_storage_bucket" "function_source" {
  name                        = "${var.project_id}-attendance-${var.environment}-function-source"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  depends_on                  = [google_project_service.required]
}

data "archive_file" "sarvam_webhook" {
  type        = "zip"
  source_dir  = "${path.module}/../../backend"
  output_path = "${path.module}/.terraform/sarvam-webhook-source.zip"
  excludes    = ["node_modules/**", "test/**", ".env", ".env.*", ".git/**"]
}

resource "google_storage_bucket_object" "sarvam_webhook_source" {
  name   = "functions/sarvam-webhook-${data.archive_file.sarvam_webhook.output_sha256}.zip"
  bucket = google_storage_bucket.function_source.name
  source = data.archive_file.sarvam_webhook.output_path
  lifecycle { create_before_destroy = true }
}

resource "google_service_account_iam_member" "cloud_tasks_token_creator" {
  service_account_id = google_service_account.worker.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_project_service_identity.cloud_tasks.email}"
  depends_on         = [google_project_service.required]
}

# Cloud Tasks validates the OIDC service account against the principal creating
# each task. The worker creates tasks using its own runtime identity, so grant
# actAs only on that same worker service account.
resource "google_service_account_iam_member" "worker_can_attach_task_identity" {
  service_account_id = google_service_account.worker.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_storage_bucket_iam_member" "recordings_hmac" {
  count  = var.object_storage_mode == "s3_compatible" ? 1 : 0
  bucket = google_storage_bucket.recordings.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.recordings_s3[0].email}"
}

# Cloud Run uses its attached service identity and OAuth tokens for native GCS.
resource "google_storage_bucket_iam_member" "recordings_gcs_runtime" {
  for_each = var.object_storage_mode == "gcs" ? {
    api    = google_service_account.api.email
    worker = google_service_account.worker.email
  } : {}

  bucket = google_storage_bucket.recordings.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${each.value}"
}

# Keep S3-compatible HMAC credentials only for environments using that storage mode.
resource "google_storage_hmac_key" "recordings" {
  count                 = var.object_storage_mode == "s3_compatible" ? 1 : 0
  service_account_email = google_service_account.recordings_s3[0].email
  deletion_policy       = "PREVENT"
}

resource "google_secret_manager_secret_version" "recordings_access_key" {
  count       = var.object_storage_mode == "s3_compatible" ? 1 : 0
  secret      = var.api_secret_env["OBJECT_STORAGE_ACCESS_KEY"]
  secret_data = google_storage_hmac_key.recordings[0].access_id

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_secret_manager_secret_version" "recordings_secret_key" {
  count       = var.object_storage_mode == "s3_compatible" ? 1 : 0
  secret      = var.api_secret_env["OBJECT_STORAGE_SECRET_KEY"]
  secret_data = google_storage_hmac_key.recordings[0].secret

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_secret_manager_secret_iam_member" "api_secrets" {
  for_each  = toset(values(var.environment == "dev" ? { for name, secret_id in var.api_secret_env : name => secret_id if var.object_storage_mode != "gcs" || !contains(["OBJECT_STORAGE_ACCESS_KEY", "OBJECT_STORAGE_SECRET_KEY"], name) } : local.api_runtime_secret_env))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

resource "google_secret_manager_secret_iam_member" "worker_secrets" {
  for_each  = toset(values(var.environment == "dev" ? { for name, secret_id in var.worker_secret_env : name => secret_id if var.object_storage_mode != "gcs" || !contains(["OBJECT_STORAGE_ACCESS_KEY", "OBJECT_STORAGE_SECRET_KEY"], name) } : local.worker_runtime_secret_env))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.worker.email}"
  depends_on = [
    google_secret_manager_secret.aws_api_gateway_key,
    google_secret_manager_secret.aws_schedule_manager_token
  ]
}

resource "google_secret_manager_secret_iam_member" "sarvam_webhook_secrets" {
  for_each  = toset(concat([var.api_secret_env["DATABASE_URL"], var.api_secret_env["SARVAM_CONTEXT_TOKEN"]], values(local.native_function_secret)))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.sarvam_webhook.email}"
}

resource "google_cloud_tasks_queue" "sarvam_call_dispatch" {
  name     = "attendance-${var.environment}-sarvam-call-dispatch"
  location = var.region
  rate_limits {
    max_dispatches_per_second = var.call_tasks_max_dispatches_per_second
    max_concurrent_dispatches = var.call_tasks_max_concurrent_dispatches
  }
  retry_config {
    max_attempts       = 10
    max_retry_duration = "1800s"
    min_backoff        = "5s"
    max_backoff        = "180s"
    max_doublings      = 5
  }
  depends_on = [google_project_service.required]
}

resource "google_cloud_tasks_queue_iam_member" "worker_enqueues_sarvam_calls" {
  project  = var.project_id
  location = google_cloud_tasks_queue.sarvam_call_dispatch.location
  name     = google_cloud_tasks_queue.sarvam_call_dispatch.name
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_cloudfunctions2_function" "sarvam_webhook" {
  name        = "attendance-${var.environment}-sarvam-webhook"
  location    = var.region
  description = "Validates Sarvam callbacks and persists call outcomes to PostgreSQL."
  build_config {
    runtime           = "nodejs22"
    entry_point       = "sarvamWebhook"
    docker_repository = google_artifact_registry_repository.function_images.id
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.sarvam_webhook_source.name
      }
    }
  }
  service_config {
    service_account_email            = google_service_account.sarvam_webhook.email
    available_memory                 = "512M"
    timeout_seconds                  = 30
    max_instance_count               = var.environment == "dev" ? 3 : 10
    min_instance_count               = var.sarvam_webhook_min_instances
    max_instance_request_concurrency = 1
    ingress_settings                 = "ALLOW_ALL"
    all_traffic_on_latest_revision   = true
    direct_vpc_network_interface {
      network    = google_compute_network.postgres.name
      subnetwork = google_compute_subnetwork.postgres.name
      tags       = ["attendance-${var.environment}-postgres-client"]
    }
    direct_vpc_egress = "VPC_EGRESS_PRIVATE_RANGES_ONLY"
    environment_variables = merge(local.native_function_env, {
      FUNCTION_DB_POOL_MAX  = "1"
      NODE_ENV              = "production"
      ENVIRONMENT           = var.environment
      APP_ENV               = var.environment == "dev" ? "development" : "production"
      DATA_RETENTION_DAYS   = tostring(var.data_retention_days)
      BACKEND_SOURCE_SHA256 = data.archive_file.sarvam_webhook.output_sha256
    })
    dynamic "secret_environment_variables" {
      for_each = local.native_function_secret
      content {
        key        = secret_environment_variables.key
        project_id = var.project_id
        secret     = secret_environment_variables.value
        version    = "latest"
      }
    }
    secret_environment_variables {
      key        = "DATABASE_URL"
      project_id = var.project_id
      secret     = var.api_secret_env["DATABASE_URL"]
      version    = "latest"
    }
    secret_environment_variables {
      key        = "SARVAM_CONTEXT_TOKEN"
      project_id = var.project_id
      secret     = var.api_secret_env["SARVAM_CONTEXT_TOKEN"]
      version    = "latest"
    }
  }
  depends_on = [
    google_cloud_tasks_queue_iam_member.native_publishers,
    google_service_account_iam_member.native_publishers_attach_worker_identity,
    google_project_service.required,
    google_storage_bucket_iam_member.function_build_source_reader,
    google_artifact_registry_repository_iam_member.function_build_image_writer,
    google_storage_bucket_object.sarvam_webhook_source,
    google_secret_manager_secret_iam_member.sarvam_webhook_secrets,
    google_compute_instance.postgres,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "gateway_invokes_sarvam_webhook" {
  project  = var.project_id
  name     = google_cloudfunctions2_function.sarvam_webhook.name
  location = google_cloudfunctions2_function.sarvam_webhook.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.api_gateway.email}"
}

resource "google_cloudfunctions2_function" "athulya_schedule_sync" {
  name        = "attendance-${var.environment}-athulya-schedule-sync"
  location    = var.region
  description = "Fetches Athulya schedules twice daily, upserts them, and atomically writes call jobs to the Postgres scheduling outbox."
  build_config {
    runtime           = "nodejs22"
    entry_point       = "athulyaScheduleSync"
    docker_repository = google_artifact_registry_repository.function_images.id
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.sarvam_webhook_source.name
      }
    }
  }
  service_config {
    service_account_email            = google_service_account.athulya_sync.email
    available_memory                 = "1Gi"
    timeout_seconds                  = 540
    max_instance_count               = var.environment == "dev" ? 1 : 2
    min_instance_count               = 0
    max_instance_request_concurrency = 1
    ingress_settings                 = "ALLOW_ALL"
    all_traffic_on_latest_revision   = true
    environment_variables = merge(local.native_function_env, {
      NODE_ENV              = "production"
      ENVIRONMENT           = var.environment
      APP_ENV               = var.environment == "dev" ? "development" : "production"
      APP_TIMEZONE          = "Asia/Kolkata"
      BACKEND_SOURCE_SHA256 = data.archive_file.sarvam_webhook.output_sha256
      }, contains(["dev", "qa"], var.environment) ? {
      MOCK_PLATFORM_UPSTREAM_URL   = var.environment == "dev" && var.dev_mock_athulya_origin != "" ? var.dev_mock_athulya_origin : google_cloud_run_v2_service.mock_athulya[0].uri
      MOCK_PLATFORM_CLOUD_RUN_AUTH = "true"
    } : {})
    dynamic "secret_environment_variables" {
      for_each = merge(local.native_function_secret, {
        DATABASE_URL                       = var.worker_secret_env["DATABASE_URL"]
        ATHULYA_CREDENTIALS_ENCRYPTION_KEY = var.worker_secret_env["ATHULYA_CREDENTIALS_ENCRYPTION_KEY"]
        }, contains(["dev", "qa"], var.environment) ? {
        ATHULYA_MOCK_API_KEY = google_secret_manager_secret.mock_platform_api_key[0].secret_id
      } : {})
      content {
        key        = secret_environment_variables.key
        project_id = var.project_id
        secret     = secret_environment_variables.value
        version    = "latest"
      }
    }
    direct_vpc_network_interface {
      network    = google_compute_network.postgres.name
      subnetwork = google_compute_subnetwork.postgres.name
      tags       = ["attendance-${var.environment}-postgres-client"]
    }
    direct_vpc_egress = "VPC_EGRESS_PRIVATE_RANGES_ONLY"
  }
  depends_on = [
    google_cloud_tasks_queue_iam_member.native_publishers,
    google_service_account_iam_member.native_publishers_attach_worker_identity,
    google_project_service.required,
    google_storage_bucket_iam_member.function_build_source_reader,
    google_artifact_registry_repository_iam_member.function_build_image_writer,
    google_storage_bucket_object.sarvam_webhook_source,
    google_secret_manager_secret_iam_member.athulya_sync_secrets,
    google_secret_manager_secret_iam_member.mock_platform_api_key_sync,
    google_cloud_run_v2_service_iam_member.mock_athulya_invoker,
    google_compute_instance.postgres,
    google_cloudfunctions2_function.sarvam_webhook,
  ]
}

resource "google_secret_manager_secret_iam_member" "athulya_sync_secrets" {
  for_each  = toset(concat([var.worker_secret_env["DATABASE_URL"], var.worker_secret_env["ATHULYA_CREDENTIALS_ENCRYPTION_KEY"]], values(local.native_function_secret)))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.athulya_sync.email}"
}

resource "google_cloud_run_v2_service_iam_member" "scheduler_invokes_athulya_sync" {
  project  = var.project_id
  name     = google_cloudfunctions2_function.athulya_schedule_sync.name
  location = google_cloudfunctions2_function.athulya_schedule_sync.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.cloud_scheduler.email}"
}

resource "google_cloud_scheduler_job" "athulya_schedule_sync" {
  name             = "attendance-${var.environment}-athulya-twice-daily-sync"
  description      = "Fetch, deduplicate, and persist Athulya schedules for durable outbox dispatch."
  region           = var.region
  schedule         = "0 */12 * * *"
  time_zone        = "Asia/Kolkata"
  attempt_deadline = "600s"
  paused           = (!local.native_tasks_enabled && var.aws_schedule_manager_url == "") || (var.environment == "qa" && !var.qa_enable_auto_sync) || (var.environment == "dev" && local.native_tasks_enabled && !var.dev_enable_native_auto_sync)
  retry_config {
    retry_count          = 3
    max_retry_duration   = "3600s"
    min_backoff_duration = "30s"
    max_backoff_duration = "300s"
    max_doublings        = 3
  }
  http_target {
    http_method = "POST"
    uri         = google_cloudfunctions2_function.athulya_schedule_sync.service_config[0].uri
    body        = base64encode("{}")
    oidc_token {
      service_account_email = google_service_account.cloud_scheduler.email
      audience              = google_cloudfunctions2_function.athulya_schedule_sync.service_config[0].uri
    }
  }
  depends_on = [google_cloud_run_v2_service_iam_member.scheduler_invokes_athulya_sync]
}

# Keep the existing API grant until the legacy queue is drained. The API
# execution flag prevents new placements there after the reviewed cutover.
resource "google_cloud_run_v2_service_iam_member" "cloud_tasks_invokes_api" {
  name     = google_cloud_run_v2_service.api.name
  location = google_cloud_run_v2_service.api.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_cloud_run_v2_service_iam_member" "cloud_tasks_invokes_worker" {
  count    = local.worker_executes_calls ? 1 : 0
  name     = google_cloud_run_v2_service.worker.name
  location = google_cloud_run_v2_service.worker.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_cloud_run_v2_job" "migrate" {
  name     = "attendance-${var.environment}-migrate"
  location = var.region
  template {
    template {
      service_account = google_service_account.api.email
      max_retries     = 0
      containers {
        image   = var.api_image
        command = ["node", "scripts/migrate.js"]
        dynamic "env" {
          for_each = { DATABASE_URL = var.api_secret_env["DATABASE_URL"] }
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }
      }
      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.postgres.name
          subnetwork = google_compute_subnetwork.postgres.name
          tags       = ["attendance-${var.environment}-postgres-client"]
        }
      }
    }
  }
  depends_on = [google_project_service.required, google_compute_instance.postgres]
}


# Dev and QA standalone Athulya mock. IAM authentication is mandatory; the API key is
# retained as application-level authentication and fixture state stays in Postgres.
resource "google_service_account" "mock_athulya" {
  count        = contains(["dev", "qa"], var.environment) ? 1 : 0
  account_id   = "attendance-${var.environment}-mock-athulya"
  display_name = "Attendance ${var.environment} mock Athulya runtime"
}

resource "google_secret_manager_secret_iam_member" "mock_athulya_database" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = var.api_secret_env["DATABASE_URL"]
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.mock_athulya[0].email}"
}

resource "google_secret_manager_secret_iam_member" "mock_athulya_key" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = google_secret_manager_secret.mock_platform_api_key[0].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.mock_athulya[0].email}"
}

resource "google_cloud_run_v2_service" "mock_athulya" {
  count    = contains(["dev", "qa"], var.environment) ? 1 : 0
  name     = "attendance-${var.environment}-mock-athulya"
  project  = var.project_id
  location = var.region
  # Publicly routable HTTPS endpoint, but only explicitly authorized IAM
  # identities can invoke it. No allUsers binding or API Gateway route.
  ingress = "INGRESS_TRAFFIC_ALL"
  template {
    service_account                  = google_service_account.mock_athulya[0].email
    max_instance_request_concurrency = 10
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }
    containers {
      image   = var.api_image
      command = ["node", "src/mock-platform/server.js"]
      ports { container_port = 4000 }
      env {
        name  = "ENVIRONMENT"
        value = var.environment
      }
      env {
        name  = "MOCK_PLATFORM_STATE_KEY"
        value = var.default_organization_id
      }
      env {
        name  = "APP_TIMEZONE"
        value = "Asia/Kolkata"
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = var.api_secret_env["DATABASE_URL"]
            version = "latest"
          }
        }
      }
      env {
        name = "ATHULYA_MOCK_API_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.mock_platform_api_key[0].secret_id
            version = "latest"
          }
        }
      }
      resources {
        limits   = { cpu = "1", memory = "256Mi" }
        cpu_idle = true
      }
      startup_probe {
        tcp_socket { port = 4000 }
        period_seconds    = 5
        timeout_seconds   = 2
        failure_threshold = 12
      }
    }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.postgres.name
        subnetwork = google_compute_subnetwork.postgres.name
        tags       = ["attendance-${var.environment}-postgres-client"]
      }
    }
  }
  depends_on = [
    google_project_service.required,
    google_compute_instance.postgres,
    google_secret_manager_secret_version.mock_platform_api_key,
    google_secret_manager_secret_iam_member.mock_athulya_database,
    google_secret_manager_secret_iam_member.mock_athulya_key,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "mock_athulya_invoker" {
  for_each = contains(["dev", "qa"], var.environment) ? {
    api    = google_service_account.api.email
    worker = google_service_account.worker.email
    sync   = google_service_account.athulya_sync.email
  } : {}
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.mock_athulya[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${each.value}"
}

resource "google_secret_manager_secret_iam_member" "mock_platform_api_key_sync" {
  count     = contains(["dev", "qa"], var.environment) ? 1 : 0
  project   = var.project_id
  secret_id = google_secret_manager_secret.mock_platform_api_key[0].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.athulya_sync.email}"
}

resource "google_cloud_run_v2_service" "api" {
  name     = "attendance-${var.environment}-api"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"
  template {
    service_account = google_service_account.api.email
    scaling { max_instance_count = var.environment == "dev" ? 3 : var.environment == "qa" ? 1 : 10 }
    containers {
      image = var.api_image
      ports { container_port = 3000 }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "ENVIRONMENT"
        value = var.environment
      }
      env {
        name  = "APP_ENV"
        value = var.environment == "dev" ? "development" : "production"
      }
      env {
        name  = "API_BIND_HOST"
        value = "0.0.0.0"
      }
      env {
        name  = "DEFAULT_ORGANIZATION_ID"
        value = var.default_organization_id
      }
      env {
        name  = "OBJECT_STORAGE_MODE"
        value = var.object_storage_mode
      }
      env {
        name  = "OBJECT_STORAGE_ENDPOINT"
        value = "https://storage.googleapis.com"
      }
      env {
        name  = "OBJECT_STORAGE_REGION"
        value = "us-east-1"
      }
      env {
        name  = "OBJECT_STORAGE_BUCKET"
        value = google_storage_bucket.recordings.name
      }
      env {
        name  = "PG_POOL_MAX"
        value = "5"
      }
      env {
        name  = "CALL_PROVIDER"
        value = "sarvam"
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name  = "MOCK_PLATFORM_UPSTREAM_URL"
          value = google_cloud_run_v2_service.mock_athulya[0].uri
        }
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name  = "MOCK_PLATFORM_CLOUD_RUN_AUTH"
          value = "true"
        }
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name = "ATHULYA_MOCK_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.mock_platform_api_key[0].secret_id
              version = "latest"
            }
          }
        }
      }
      env {
        name  = "DATA_RETENTION_DAYS"
        value = tostring(var.data_retention_days)
      }
      env {
        name  = "SARVAM_RECORDING_ALLOWED"
        value = tostring(var.sarvam_recording_allowed)
      }
      env {
        name  = "MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_max_active_calls)
      }
      env {
        name  = "SARVAM_PROVIDER_MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_provider_max_concurrent_calls)
      }
      env {
        name  = "SARVAM_PROVIDER_MAX_CALLS_PER_SECOND"
        value = tostring(var.sarvam_provider_max_calls_per_second)
      }
      env {
        name  = "CALL_TASK_MAX_DISPATCHES_PER_SECOND"
        value = tostring(var.call_tasks_max_dispatches_per_second)
      }
      env {
        name  = "CALL_TASK_MAX_CONCURRENT_DISPATCHES"
        value = tostring(var.call_tasks_max_concurrent_dispatches)
      }
      env {
        name  = "SARVAM_ORG_ID"
        value = var.sarvam_org_id
      }
      env {
        name  = "SARVAM_WORKSPACE_ID"
        value = var.sarvam_workspace_id
      }
      env {
        name  = "SARVAM_APP_ID"
        value = var.sarvam_app_id
      }
      env {
        name  = "SARVAM_APP_VERSION"
        value = tostring(var.sarvam_app_version)
      }
      env {
        name  = "SARVAM_CONNECTION_ID"
        value = var.sarvam_connection_id
      }
      env {
        name  = "SARVAM_AGENT_PHONE_NUMBER"
        value = var.sarvam_agent_phone_number
      }
      env {
        name  = "SARVAM_WEBHOOK_BASE_URL"
        value = var.sarvam_gateway_origin == "" ? "" : "${var.sarvam_gateway_origin}/api/call-service/webhooks/sarvam"
      }
      env {
        name  = "CALL_TASK_QUEUE"
        value = google_cloud_tasks_queue.sarvam_call_dispatch.name
      }
      env {
        name  = "CALL_TASK_LOCATION"
        value = var.region
      }
      env {
        name  = "CALL_TASK_INVOKER_SERVICE_ACCOUNT"
        value = google_service_account.worker.email
      }
      env {
        name  = "CALL_TASK_EXECUTION_OWNER"
        value = local.worker_executes_calls ? "worker" : "api"
      }
      dynamic "env" {
        for_each = local.native_task_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.api_runtime_secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
      resources {
        limits   = { cpu = "1", memory = var.environment == "dev" ? "512Mi" : "1Gi" }
        cpu_idle = true
      }
    }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.postgres.name
        subnetwork = google_compute_subnetwork.postgres.name
        tags       = ["attendance-${var.environment}-postgres-client"]
      }
    }
  }
  depends_on = [
    google_cloud_tasks_queue_iam_member.native_publishers,
    google_service_account_iam_member.native_publishers_attach_worker_identity,
    google_project_service.required,
    google_compute_instance.postgres,
    google_storage_bucket_iam_member.recordings_gcs_runtime,
    google_secret_manager_secret_iam_member.api_secrets,
    google_secret_manager_secret_iam_member.worker_secrets,
    google_secret_manager_secret_version.recordings_access_key,
    google_secret_manager_secret_version.recordings_secret_key,
    google_secret_manager_secret_iam_member.mock_platform_api_key,
    google_secret_manager_secret_version.mock_platform_api_key,
    google_cloud_run_v2_service_iam_member.mock_athulya_invoker,
  ]
}

resource "google_cloud_run_v2_service" "worker" {
  name             = "attendance-${var.environment}-worker"
  location         = var.region
  project          = var.project_id
  ingress          = "INGRESS_TRAFFIC_ALL"
  custom_audiences = local.worker_executes_calls ? [local.worker_task_origin] : []
  template {
    timeout                          = local.native_tasks_enabled ? "540s" : "110s"
    max_instance_request_concurrency = local.native_tasks_enabled ? (var.environment == "dev" ? 10 : 12) : 1
    scaling {
      min_instance_count = 0
      max_instance_count = local.native_tasks_enabled ? 5 : var.environment == "dev" ? 2 : var.environment == "qa" ? 1 : 5
    }
    service_account = google_service_account.worker.email
    containers {
      image   = var.worker_image
      command = ["node", "src/workers/http-worker.js"]
      ports { container_port = 8080 }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "ENVIRONMENT"
        value = var.environment
      }
      env {
        name  = "APP_ENV"
        value = var.environment == "dev" ? "development" : "production"
      }
      env {
        name  = "PG_POOL_MAX"
        value = "5"
      }
      env {
        name  = "WORKER_BATCH_SIZE"
        value = "10"
      }
      dynamic "env" {
        for_each = var.environment == "dev" && local.native_tasks_enabled ? [] : [1]
        content {
          name  = "AWS_SCHEDULE_MANAGER_URL"
          value = local.native_tasks_enabled ? "" : var.aws_schedule_manager_url
        }
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name  = "MOCK_PLATFORM_UPSTREAM_URL"
          value = google_cloud_run_v2_service.mock_athulya[0].uri
        }
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name  = "MOCK_PLATFORM_CLOUD_RUN_AUTH"
          value = "true"
        }
      }
      dynamic "env" {
        for_each = contains(["dev", "qa"], var.environment) ? [1] : []
        content {
          name = "ATHULYA_MOCK_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.mock_platform_api_key[0].secret_id
              version = "latest"
            }
          }
        }
      }
      env {
        name  = "OBJECT_STORAGE_MODE"
        value = var.object_storage_mode
      }
      env {
        name  = "OBJECT_STORAGE_ENDPOINT"
        value = "https://storage.googleapis.com"
      }
      env {
        name  = "OBJECT_STORAGE_REGION"
        value = "us-east-1"
      }
      env {
        name  = "OBJECT_STORAGE_BUCKET"
        value = google_storage_bucket.recordings.name
      }
      env {
        name  = "DEFAULT_ORGANIZATION_ID"
        value = var.default_organization_id
      }
      env {
        name  = "CALL_PROVIDER"
        value = "sarvam"
      }
      env {
        name  = "DATA_RETENTION_DAYS"
        value = tostring(var.data_retention_days)
      }
      env {
        name  = "SARVAM_RECORDING_ALLOWED"
        value = tostring(var.sarvam_recording_allowed)
      }
      env {
        name  = "MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_max_active_calls)
      }
      env {
        name  = "SARVAM_PROVIDER_MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_provider_max_concurrent_calls)
      }
      env {
        name  = "SARVAM_PROVIDER_MAX_CALLS_PER_SECOND"
        value = tostring(var.sarvam_provider_max_calls_per_second)
      }
      env {
        name  = "CALL_TASK_MAX_DISPATCHES_PER_SECOND"
        value = tostring(var.call_tasks_max_dispatches_per_second)
      }
      env {
        name  = "CALL_TASK_MAX_CONCURRENT_DISPATCHES"
        value = tostring(var.call_tasks_max_concurrent_dispatches)
      }
      env {
        name  = "SARVAM_ORG_ID"
        value = var.sarvam_org_id
      }
      env {
        name  = "SARVAM_WORKSPACE_ID"
        value = var.sarvam_workspace_id
      }
      env {
        name  = "SARVAM_APP_ID"
        value = var.sarvam_app_id
      }
      env {
        name  = "SARVAM_APP_VERSION"
        value = tostring(var.sarvam_app_version)
      }
      env {
        name  = "SARVAM_CONNECTION_ID"
        value = var.sarvam_connection_id
      }
      env {
        name  = "SARVAM_AGENT_PHONE_NUMBER"
        value = var.sarvam_agent_phone_number
      }
      env {
        name  = "SARVAM_WEBHOOK_BASE_URL"
        value = var.sarvam_gateway_origin == "" ? "" : "${var.sarvam_gateway_origin}/api/call-service/webhooks/sarvam"
      }
      env {
        name  = "CALL_TASK_LOCATION"
        value = var.region
      }
      env {
        name  = "CALL_TASK_QUEUE"
        value = google_cloud_tasks_queue.sarvam_call_dispatch.name
      }
      env {
        name  = "CALL_TASK_INVOKER_SERVICE_ACCOUNT"
        value = google_service_account.worker.email
      }
      env {
        name  = "CALL_TASK_EXECUTION_OWNER"
        value = local.worker_executes_calls ? "worker" : "api"
      }
      env {
        name  = "CALL_TASK_TARGET_URL"
        value = local.call_task_url
      }
      dynamic "env" {
        for_each = local.native_task_env
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = local.worker_runtime_secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
      resources {
        limits   = { cpu = "1", memory = var.environment == "dev" ? "512Mi" : "1Gi" }
        cpu_idle = true
      }
    }
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.postgres.name
        subnetwork = google_compute_subnetwork.postgres.name
        tags       = ["attendance-${var.environment}-postgres-client"]
      }
    }
  }
  depends_on = [
    google_cloud_tasks_queue_iam_member.native_publishers,
    google_service_account_iam_member.native_publishers_attach_worker_identity,
    google_project_service.required,
    google_compute_instance.postgres,
    google_storage_bucket_iam_member.recordings_gcs_runtime,
    google_secret_manager_secret_iam_member.api_secrets,
    google_secret_manager_secret_iam_member.worker_secrets,
    google_secret_manager_secret_iam_member.mock_platform_api_key_worker,
    google_secret_manager_secret_version.recordings_access_key,
    google_secret_manager_secret_version.recordings_secret_key,
    google_secret_manager_secret_iam_member.mock_platform_api_key,
    google_secret_manager_secret_version.mock_platform_api_key,
    google_cloud_run_v2_service_iam_member.mock_athulya_invoker,
  ]
}

moved {
  from = google_cloud_run_v2_service_iam_member.gateway_invokes_worker
  to   = google_cloud_run_v2_service_iam_member.gateway_invokes_worker[0]
}

resource "google_cloud_run_v2_service_iam_member" "gateway_invokes_worker" {
  count    = var.environment == "dev" && (var.dev_legacy_worker_gateway_fenced || local.native_tasks_enabled) ? 0 : 1
  name     = google_cloud_run_v2_service.worker.name
  location = google_cloud_run_v2_service.worker.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.api_gateway.email}"
}

# Dev/QA manual-import wakeup. No EventBridge dependency and no call dispatch.
resource "google_cloud_run_v2_service_iam_member" "scheduler_invokes_import_worker" {
  count    = contains(["dev", "qa"], var.environment) ? 1 : 0
  project  = var.project_id
  name     = google_cloud_run_v2_service.worker.name
  location = google_cloud_run_v2_service.worker.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.cloud_scheduler.email}"
}

resource "google_cloud_scheduler_job" "import_worker" {
  count            = var.environment == "dev" || (var.environment == "qa" && !local.native_tasks_enabled) ? 1 : 0
  project          = var.project_id
  name             = "attendance-${var.environment}-import-worker"
  description      = "Drain due manual Athulya import jobs without running outbound call dispatch or maintenance."
  paused           = local.native_tasks_enabled
  region           = var.region
  schedule         = var.environment == "dev" && local.native_tasks_enabled ? var.dev_reconcile_cron : "* * * * *"
  time_zone        = "Asia/Kolkata"
  attempt_deadline = "120s"
  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.worker.uri}/api/call-service/internal/worker/import-tick"
    body        = base64encode("{}")
    headers     = { "Content-Type" = "application/json" }
    oidc_token {
      service_account_email = google_service_account.cloud_scheduler.email
      audience              = google_cloud_run_v2_service.worker.uri
    }
  }
  depends_on = [google_cloud_run_v2_service_iam_member.scheduler_invokes_import_worker]
}

resource "google_monitoring_alert_policy" "service_5xx" {
  for_each     = toset(["attendance-${var.environment}-api", "attendance-${var.environment}-worker", "attendance-${var.environment}-sarvam-webhook"])
  display_name = "${each.value} sustained HTTP 5xx responses"
  combiner     = "OR"
  enabled      = true
  conditions {
    display_name = "HTTP 5xx rate above zero"
    condition_threshold {
      filter          = "metric.type=\"run.googleapis.com/request_count\" AND resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${each.value}\" AND metric.labels.response_code_class=\"5xx\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "60s"
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_RATE"
        cross_series_reducer = "REDUCE_SUM"
      }
      trigger { count = 1 }
    }
  }
  documentation {
    content   = "Review Cloud Run and function logs, PostgreSQL connectivity, Task retry counts, and provider/API error rates. Configure project notification channels so this policy reaches on-call responders."
    mime_type = "text/markdown"
  }
  user_labels = { service = replace(each.value, "-", "_") }
  depends_on  = [google_project_service.required]
}

moved {
  from = google_cloud_run_v2_service.frontend
  to   = google_cloud_run_v2_service.frontend[0]
}

moved {
  from = google_cloud_run_v2_service_iam_member.frontend_public
  to   = google_cloud_run_v2_service_iam_member.frontend_public[0]
}

resource "google_cloud_run_v2_service" "frontend" {
  count               = var.frontend_removal_stage ? 1 : 0
  name                = "attendance-${var.environment}-frontend"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  template {
    scaling { max_instance_count = var.environment == "dev" ? 3 : var.environment == "qa" ? 1 : 10 }
    containers {
      image = var.frontend_image
      ports { container_port = 4173 }
      env {
        name  = "API_GATEWAY_URL"
        value = "https://${google_api_gateway_gateway.attendance.default_hostname}"
      }
      resources { limits = { cpu = "1", memory = "512Mi" } }
    }
  }
  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_service_iam_member" "frontend_public" {
  count    = var.frontend_removal_stage ? 1 : 0
  name     = google_cloud_run_v2_service.frontend[0].name
  location = google_cloud_run_v2_service.frontend[0].location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_compute_global_address" "frontend" {
  count        = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name         = "attendance-${var.environment}-frontend-ip"
  address_type = "EXTERNAL"
  ip_version   = "IPV4"
}

resource "google_compute_region_network_endpoint_group" "frontend" {
  count                 = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name                  = "attendance-${var.environment}-frontend-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
  cloud_run { service = google_cloud_run_v2_service.frontend[0].name }
}

resource "google_compute_backend_service" "frontend" {
  count                 = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name                  = "attendance-${var.environment}-frontend-backend"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = "HTTP"
  backend { group = google_compute_region_network_endpoint_group.frontend[0].id }
}

resource "google_compute_url_map" "frontend" {
  count           = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name            = "attendance-${var.environment}-frontend-map"
  default_service = google_compute_backend_service.frontend[0].id
}

resource "google_compute_managed_ssl_certificate" "frontend" {
  count = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name  = "attendance-${var.environment}-frontend-cert"
  managed { domains = [var.frontend_domain] }
}

resource "google_compute_target_https_proxy" "frontend" {
  count            = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name             = "attendance-${var.environment}-frontend-https-proxy"
  url_map          = google_compute_url_map.frontend[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.frontend[0].id]
}

resource "google_compute_global_forwarding_rule" "frontend_https" {
  count                 = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name                  = "attendance-${var.environment}-frontend-https"
  target                = google_compute_target_https_proxy.frontend[0].id
  ip_address            = google_compute_global_address.frontend[0].address
  port_range            = "443"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  network_tier          = "PREMIUM"
}

resource "google_compute_url_map" "frontend_http_redirect" {
  count = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name  = "attendance-${var.environment}-frontend-http-redirect"
  default_url_redirect {
    https_redirect = true
    strip_query    = false
  }
}

resource "google_compute_target_http_proxy" "frontend_redirect" {
  count   = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name    = "attendance-${var.environment}-frontend-http-proxy"
  url_map = google_compute_url_map.frontend_http_redirect[0].id
}

resource "google_compute_global_forwarding_rule" "frontend_http" {
  count                 = var.frontend_removal_stage && var.frontend_domain != "" ? 1 : 0
  name                  = "attendance-${var.environment}-frontend-http"
  target                = google_compute_target_http_proxy.frontend_redirect[0].id
  ip_address            = google_compute_global_address.frontend[0].address
  port_range            = "80"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  network_tier          = "PREMIUM"
}

resource "google_cloud_run_v2_service_iam_member" "gateway_invokes_api" {
  name     = google_cloud_run_v2_service.api.name
  location = google_cloud_run_v2_service.api.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.api_gateway.email}"
}

resource "google_api_gateway_api" "attendance" {
  provider   = google-beta
  api_id     = var.api_gateway_api_id
  project    = var.project_id
  depends_on = [google_project_service.required]
}

resource "google_api_gateway_api_config" "attendance" {
  provider      = google-beta
  api           = google_api_gateway_api.attendance.api_id
  api_config_id = "attendance-${var.environment}-${substr(sha256(local.api_gateway_spec), 0, 8)}"
  project       = var.project_id
  gateway_config {
    backend_config { google_service_account = google_service_account.api_gateway.email }
  }
  openapi_documents {
    document {
      path     = "openapi.yaml"
      contents = base64encode(local.api_gateway_spec)
    }
  }
  lifecycle { create_before_destroy = true }
  depends_on = [
    google_cloud_run_v2_service_iam_member.gateway_invokes_api,
    google_cloud_run_v2_service_iam_member.gateway_invokes_sarvam_webhook,
    google_cloud_run_v2_service_iam_member.gateway_invokes_worker,
  ]
}

resource "google_api_gateway_gateway" "attendance" {
  provider   = google-beta
  api_config = google_api_gateway_api_config.attendance.id
  gateway_id = "attendance-${var.environment}-gateway"
  region     = var.api_gateway_region
  project    = var.project_id
}

output "api_url" { value = google_cloud_run_v2_service.api.uri }
output "frontend_url" { value = var.environment == "dev" ? "https://dev.calls.elvoryx.in" : var.vercel_prod_domain != "" ? "https://${var.vercel_prod_domain}" : "" }
output "frontend_service_url" { value = try(google_cloud_run_v2_service.frontend[0].uri, "") }
output "frontend_domain" { value = var.frontend_domain }
output "frontend_domain_ip" { value = try(google_compute_global_address.frontend[0].address, "") }
output "api_gateway_url" { value = google_api_gateway_gateway.attendance.default_hostname }
output "postgres_private_ip" { value = local.postgres_private_ip }
output "migration_job_name" { value = google_cloud_run_v2_job.migrate.name }
output "artifact_registry_repository" { value = google_artifact_registry_repository.images.repository_id }
output "recordings_bucket" { value = google_storage_bucket.recordings.name }
output "recordings_s3_service_account_email" { value = try(google_service_account.recordings_s3[0].email, "") }
