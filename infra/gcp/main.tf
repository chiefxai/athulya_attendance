terraform {
  required_version = ">= 1.5"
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

variable "project_id" { type = string }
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
variable "database_password" {
  type      = string
  sensitive = true
}
variable "api_image" { type = string }
variable "worker_image" { type = string }
variable "frontend_image" { type = string }
variable "default_organization_id" { type = string }
variable "api_secret_env" {
  type        = map(string)
  description = "Environment variable name to Secret Manager secret ID. Include DATABASE_URL, API_KEY_ADMIN_TOKEN, ATHULYA_CREDENTIALS_ENCRYPTION_KEY, SARVAM_API_KEY, SARVAM_CONTEXT_TOKEN, CALL_TASK_SHARED_SECRET, EVENTBRIDGE_SCHEDULER_TOKEN, OBJECT_STORAGE_ACCESS_KEY, and OBJECT_STORAGE_SECRET_KEY."
}
variable "worker_secret_env" {
  type        = map(string)
  description = "Environment variable name to Secret Manager secret ID. Include DATABASE_URL, SARVAM_API_KEY, CALL_TASK_SHARED_SECRET, and any configured integration/storage secrets used by the worker."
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
variable "api_gateway_api_id" {
  type    = string
  default = "attendance-call-api"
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
variable "sarvam_webhook_min_instances" {
  type        = number
  default     = 0
  description = "Use 0 for lowest cost; set to 1 if webhook cold-start latency is unacceptable."
}

locals {
  cloud_sql_connection = google_sql_database_instance.attendance.connection_name
  api_gateway_host     = "${var.api_gateway_api_id}.apigateway.${var.project_id}.cloud.goog"
  api_gateway_spec = templatefile("${path.module}/openapi.yaml.template", {
    api_gateway_host = local.api_gateway_host
    api_backend_url  = google_cloud_run_v2_service.api.uri
    sarvam_function_url = google_cloudfunctions2_function.sarvam_webhook.service_config[0].uri
  })
  call_task_url = "${google_cloud_run_v2_service.api.uri}/api/call-service/internal/tasks/place-call"
}

resource "google_project_service" "required" {
  for_each = toset([
    "apigateway.googleapis.com", "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com",
    "cloudbuild.googleapis.com", "cloudfunctions.googleapis.com", "cloudtasks.googleapis.com", "eventarc.googleapis.com",
    "iam.googleapis.com", "iamcredentials.googleapis.com", "run.googleapis.com", "servicemanagement.googleapis.com", "servicecontrol.googleapis.com",
    "sqladmin.googleapis.com", "storage.googleapis.com", "secretmanager.googleapis.com"
  ])
  service            = each.value
  disable_on_destroy = false
}

resource "google_project_service_identity" "cloud_tasks" {
  provider = google-beta
  project  = var.project_id
  service  = "cloudtasks.googleapis.com"
  depends_on = [google_project_service.required]
}

resource "google_sql_database_instance" "attendance" {
  name                = "attendance-postgres"
  region              = var.region
  database_version    = "POSTGRES_16"
  deletion_protection = true
  settings {
    tier              = "db-custom-2-7680"
    availability_type = "REGIONAL"
    disk_type         = "PD_SSD"
    disk_size         = 50
    disk_autoresize   = true
    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7
      backup_retention_settings { retained_backups = 14 }
    }
    ip_configuration { ipv4_enabled = true }
  }
  depends_on = [google_project_service.required]
}

resource "google_sql_database" "attendance" {
  name     = var.database_name
  instance = google_sql_database_instance.attendance.name
}

resource "google_sql_user" "attendance" {
  name     = var.database_user
  instance = google_sql_database_instance.attendance.name
  password = var.database_password
}

resource "google_storage_bucket" "recordings" {
  name                        = var.bucket_name
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  depends_on                  = [google_project_service.required]
}

resource "google_service_account" "api_gateway" {
  account_id   = "attendance-api-gateway"
  display_name = "Attendance API Gateway backend invoker"
}

resource "google_service_account" "api" {
  account_id   = "attendance-api"
  display_name = "Attendance API runtime"
}

resource "google_service_account" "worker" {
  account_id   = "attendance-worker"
  display_name = "Attendance queue worker runtime"
}

resource "google_service_account" "recordings_s3" {
  account_id   = "attendance-recordings-s3"
  display_name = "Attendance recordings S3-compatible storage"
}

resource "google_service_account" "sarvam_webhook" {
  account_id   = "attendance-sarvam-webhook"
  display_name = "Attendance Sarvam webhook function"
}

resource "google_storage_bucket" "function_source" {
  name                        = "${var.project_id}-attendance-function-source"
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
}

resource "google_project_iam_member" "api_cloudsql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.api.email}"
}

resource "google_project_iam_member" "worker_cloudsql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_project_iam_member" "sarvam_webhook_cloudsql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.sarvam_webhook.email}"
}

resource "google_service_account_iam_member" "cloud_tasks_token_creator" {
  service_account_id = google_service_account.worker.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_project_service_identity.cloud_tasks.email}"
  depends_on         = [google_project_service.required]
}

resource "google_storage_bucket_iam_member" "recordings_hmac" {
  bucket = google_storage_bucket.recordings.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.recordings_s3.email}"
}

resource "google_secret_manager_secret_iam_member" "api_secrets" {
  for_each  = toset(values(var.api_secret_env))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

resource "google_secret_manager_secret_iam_member" "worker_secrets" {
  for_each  = toset(values(var.worker_secret_env))
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_secret_manager_secret_iam_member" "sarvam_webhook_secrets" {
  for_each  = toset([var.api_secret_env["DATABASE_URL"], var.api_secret_env["SARVAM_CONTEXT_TOKEN"]])
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.sarvam_webhook.email}"
}

resource "google_cloud_tasks_queue" "sarvam_call_dispatch" {
  name     = "sarvam-call-dispatch"
  location = var.region
  rate_limits {
    max_dispatches_per_second = 0.25
    max_concurrent_dispatches = 4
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
  name        = "attendance-sarvam-webhook"
  location    = var.region
  description = "Validates Sarvam callbacks and persists call outcomes through Cloud SQL."
  build_config {
    runtime     = "nodejs22"
    entry_point = "sarvamWebhook"
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.sarvam_webhook_source.name
      }
    }
  }
  service_config {
    service_account_email            = google_service_account.sarvam_webhook.email
    available_memory                  = "512M"
    timeout_seconds                   = 30
    max_instance_count                = 10
    min_instance_count                = var.sarvam_webhook_min_instances
    max_instance_request_concurrency  = 1
    ingress_settings                  = "ALLOW_ALL"
    all_traffic_on_latest_revision    = true
    environment_variables = {
      INSTANCE_CONNECTION_NAME = local.cloud_sql_connection
      FUNCTION_DB_POOL_MAX     = "1"
      NODE_ENV                 = "production"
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
    google_project_service.required,
    google_storage_bucket_object.sarvam_webhook_source,
    google_secret_manager_secret_iam_member.sarvam_webhook_secrets,
    google_project_iam_member.sarvam_webhook_cloudsql_client,
    google_sql_database.attendance,
    google_sql_user.attendance,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "gateway_invokes_sarvam_webhook" {
  project  = var.project_id
  name     = google_cloudfunctions2_function.sarvam_webhook.name
  location = google_cloudfunctions2_function.sarvam_webhook.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.api_gateway.email}"
}

resource "google_cloud_run_v2_service_iam_member" "cloud_tasks_invokes_api" {
  name     = google_cloud_run_v2_service.api.name
  location = google_cloud_run_v2_service.api.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_cloud_run_v2_job" "migrate" {
  name     = "attendance-migrate"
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
        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }
      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [local.cloud_sql_connection]
        }
      }
    }
  }
  depends_on = [google_project_service.required, google_sql_database.attendance, google_sql_user.attendance]
}

resource "google_cloud_run_v2_service" "api" {
  name     = "attendance-api"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"
  template {
    service_account = google_service_account.api.email
    scaling { max_instance_count = 10 }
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
        name  = "API_BIND_HOST"
        value = "0.0.0.0"
      }
      env {
        name  = "DEFAULT_ORGANIZATION_ID"
        value = var.default_organization_id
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
      env {
        name  = "MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_max_active_calls)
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
        name  = "CALL_TASK_TARGET_URL"
        value = local.call_task_url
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
      dynamic "env" {
        for_each = var.api_secret_env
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
      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }
      resources { limits = { cpu = "1", memory = "1Gi" } }
    }
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [local.cloud_sql_connection]
      }
    }
  }
  depends_on = [google_project_service.required, google_sql_database.attendance, google_sql_user.attendance]
}

resource "google_cloud_run_v2_worker_pool" "worker" {
  name         = "attendance-worker"
  location     = var.region
  project      = var.project_id
  launch_stage = "GA"
  scaling {
    manual_instance_count = 1
  }
  template {
    service_account = google_service_account.worker.email
    containers {
      image   = var.worker_image
      command = ["node", "src/workers/start-worker.js"]
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "NODE_ENV"
        value = "production"
      }
      env {
        name  = "PG_POOL_MAX"
        value = "5"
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
        name  = "MAX_CONCURRENT_CALLS"
        value = tostring(var.sarvam_max_active_calls)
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
        value = "https://${google_api_gateway_gateway.attendance.default_hostname}/api/call-service/webhooks/sarvam"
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
        name  = "CALL_TASK_TARGET_URL"
        value = local.call_task_url
      }
      dynamic "env" {
        for_each = var.worker_secret_env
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
      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }
      resources { limits = { cpu = "1", memory = "1Gi" } }
    }
    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [local.cloud_sql_connection]
      }
    }
  }
  depends_on = [google_project_service.required, google_sql_database.attendance, google_sql_user.attendance]
}

resource "google_cloud_run_v2_service" "frontend" {
  name     = "attendance-frontend"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"
  template {
    scaling { max_instance_count = 10 }
    containers {
      image = var.frontend_image
      ports { container_port = 4173 }
      env {
        name  = "API_GATEWAY_URL"
        value = "https://${google_api_gateway_gateway.attendance.default_hostname}"
      }
      resources { limits = { cpu = "1", memory = "256Mi" } }
    }
  }
  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_service_iam_member" "frontend_public" {
  name     = google_cloud_run_v2_service.frontend.name
  location = google_cloud_run_v2_service.frontend.location
  role     = "roles/run.invoker"
  member   = "allUsers"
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
  api_config_id = "attendance-config"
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
  ]
}

resource "google_api_gateway_gateway" "attendance" {
  provider   = google-beta
  api_config = google_api_gateway_api_config.attendance.id
  gateway_id = "attendance-gateway"
  region     = var.region
  project    = var.project_id
}

output "api_url" { value = google_cloud_run_v2_service.api.uri }
output "frontend_url" { value = google_cloud_run_v2_service.frontend.uri }
output "api_gateway_url" { value = google_api_gateway_gateway.attendance.default_hostname }
output "cloud_sql_connection_name" { value = local.cloud_sql_connection }
output "migration_job_name" { value = google_cloud_run_v2_job.migrate.name }
output "recordings_bucket" { value = google_storage_bucket.recordings.name }
output "recordings_s3_service_account_email" { value = google_service_account.recordings_s3.email }
