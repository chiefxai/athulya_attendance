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
  description = "Environment variable name to Secret Manager secret ID. Must include DATABASE_URL, API_KEY_ADMIN_TOKEN, ATHULYA_CREDENTIALS_ENCRYPTION_KEY, CHIEFVOICE_API_KEY, CHIEFVOICE_WEBHOOK_SECRET, EVENTBRIDGE_SCHEDULER_TOKEN, OBJECT_STORAGE_ACCESS_KEY, and OBJECT_STORAGE_SECRET_KEY."
}
variable "worker_secret_env" {
  type        = map(string)
  description = "Environment variable name to Secret Manager secret ID for worker-only dependencies."
}
variable "bucket_name" { type = string }
variable "storage_hmac_service_account_email" {
  type        = string
  description = "Dedicated service account whose Cloud Storage HMAC key is supplied via Secret Manager."
}
variable "api_gateway_api_id" {
  type    = string
  default = "attendance-call-api"
}

locals {
  cloud_sql_connection = google_sql_database_instance.attendance.connection_name
  api_gateway_host     = "${var.api_gateway_api_id}.apigateway.${var.project_id}.cloud.goog"
  api_gateway_spec = templatefile("${path.module}/openapi.yaml.template", {
    api_gateway_host = local.api_gateway_host
    api_backend_url  = google_cloud_run_v2_service.api.uri
  })
}

resource "google_project_service" "required" {
  for_each = toset([
    "apigateway.googleapis.com", "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com", "run.googleapis.com", "servicemanagement.googleapis.com", "servicecontrol.googleapis.com",
    "sqladmin.googleapis.com", "storage.googleapis.com", "secretmanager.googleapis.com"
  ])
  service            = each.value
  disable_on_destroy = false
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

resource "google_storage_bucket_iam_member" "recordings_hmac" {
  bucket = google_storage_bucket.recordings.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${var.storage_hmac_service_account_email}"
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
  depends_on = [google_cloud_run_v2_service_iam_member.gateway_invokes_api]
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
