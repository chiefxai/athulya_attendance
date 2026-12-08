# Optional, Dev-only deployment of the outbox listener to the existing VM.
# VM Manager checks service configuration, not attendance jobs. No Cloud
# Scheduler or continuously allocated Cloud Run container is introduced.
variable "dev_outbox_listener_managed" {
  type        = bool
  default     = false
  description = "Manage the Dev PostgreSQL VM listener with a separately reviewed OS policy."
}

variable "dev_outbox_listener_enabled" {
  type        = bool
  default     = false
  description = "Start the publisher only after migration and recovery readiness checks."
  validation {
    condition     = !var.dev_outbox_listener_enabled || (var.environment == "dev" && var.dev_native_tasks_enabled && var.dev_outbox_listener_managed)
    error_message = "The listener can only be enabled in explicitly managed native Dev."
  }
}

variable "dev_outbox_listener_image" {
  type        = string
  default     = ""
  description = "Immutable digest of the tested Dev backend image containing the listener."
  validation {
    condition     = !var.dev_outbox_listener_enabled || can(regex("^asia-south1-docker\\.pkg\\.dev/chief-voice-515315/attendance-dev-images/attendance-api@sha256:[a-f0-9]{64}$", var.dev_outbox_listener_image))
    error_message = "An enabled listener requires a pinned Dev backend image digest."
  }
}

locals {
  dev_outbox_listener_managed = var.environment == "dev" && var.dev_outbox_listener_managed
  dev_outbox_listener_config = local.dev_outbox_listener_managed ? {
    enabled = var.dev_outbox_listener_enabled
    image   = var.dev_outbox_listener_image
    env = merge(local.native_task_env, {
      ENVIRONMENT                       = "dev"
      DEV_OUTBOX_LISTENER_ENABLED       = "true"
      GOOGLE_CLOUD_PROJECT              = var.project_id
      CALL_TASK_LOCATION                = var.region
      MAX_CONCURRENT_CALLS              = tostring(var.sarvam_max_active_calls)
      CALL_TASK_INVOKER_SERVICE_ACCOUNT = google_service_account.worker.email
    })
    secrets = {
      DATABASE_URL            = var.worker_secret_env["DATABASE_URL"]
      CALL_TASK_SHARED_SECRET = var.worker_secret_env["CALL_TASK_SHARED_SECRET"]
    }
  } : null
  dev_outbox_listener_script = local.dev_outbox_listener_managed ? templatefile("${path.module}/native-outbox-vm.sh.tftpl", {
    config_b64 = base64encode(jsonencode(local.dev_outbox_listener_config))
  }) : ""
}

resource "google_project_service" "dev_outbox_osconfig" {
  count              = local.dev_outbox_listener_managed ? 1 : 0
  project            = var.project_id
  service            = "osconfig.googleapis.com"
  disable_on_destroy = false
}

resource "google_artifact_registry_repository_iam_member" "dev_outbox_image_reader" {
  count      = local.dev_outbox_listener_managed ? 1 : 0
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.repository_id
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_secret_manager_secret_iam_member" "dev_outbox_secrets" {
  for_each  = local.dev_outbox_listener_managed ? toset(values(local.dev_outbox_listener_config.secrets)) : toset([])
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_cloud_tasks_queue_iam_member" "dev_outbox_publisher" {
  for_each = local.dev_outbox_listener_managed ? local.native_queue_names : {}
  project  = var.project_id
  location = var.region
  name     = each.value
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${google_service_account.postgres_vm.email}"
}

# An authorized administrator bootstraps this exact one-permission role.
# Import it through the reviewed Terraform plan; CI does not need iam.roles.create.
import {
  for_each = local.dev_outbox_listener_managed ? {
    dev = { index = 0, id = "projects/${var.project_id}/roles/attendanceDevOutboxDeliveryReader" }
  } : {}
  to = google_project_iam_custom_role.dev_outbox_delivery_reader[each.value.index]
  id = each.value.id
}

# BASIC task inspection only; no access to request bodies or task execution.
resource "google_project_iam_custom_role" "dev_outbox_delivery_reader" {
  count       = local.dev_outbox_listener_managed ? 1 : 0
  project     = var.project_id
  role_id     = "attendanceDevOutboxDeliveryReader"
  title       = "Attendance Dev outbox delivery reader"
  stage       = "GA"
  permissions = ["cloudtasks.tasks.get"]

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_cloud_tasks_queue_iam_member" "dev_outbox_delivery_reader" {
  for_each = local.dev_outbox_listener_managed ? local.native_queue_names : {}
  project  = var.project_id
  location = var.region
  name     = each.value
  role     = "projects/${var.project_id}/roles/${google_project_iam_custom_role.dev_outbox_delivery_reader[0].role_id}"
  member   = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_service_account_iam_member" "dev_outbox_attach_worker" {
  count              = local.dev_outbox_listener_managed ? 1 : 0
  service_account_id = google_service_account.worker.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.postgres_vm.email}"
}

resource "google_os_config_os_policy_assignment" "dev_outbox_listener" {
  count           = local.dev_outbox_listener_managed ? 1 : 0
  project         = var.project_id
  location        = "${var.region}-a"
  name            = "attendance-dev-outbox-listener"
  deletion_policy = "PREVENT"

  instance_filter {
    all = false
    inclusion_labels {
      labels = { attendance-outbox = "dev-postgres" }
    }
  }

  os_policies {
    id   = "native-outbox-listener"
    mode = "ENFORCEMENT"
    resource_groups {
      dynamic "resources" {
        for_each = var.dev_outbox_listener_enabled ? [1] : []
        content {
          id = "docker-runtime"
          pkg {
            desired_state = "INSTALLED"
            apt {
              name = "docker.io"
            }
          }
        }
      }
      resources {
        id = "supervised-listener"
        exec {
          validate {
            interpreter = "SHELL"
            script      = <<-EOT
              #!/bin/sh
              test "$(cat /var/lib/attendance-outbox/config.sha256 2>/dev/null)" = "${sha256(local.dev_outbox_listener_script)}" || exit 101
              if [ "${var.dev_outbox_listener_enabled}" = true ]; then
                systemctl is-enabled --quiet attendance-native-outbox.service && systemctl is-active --quiet attendance-native-outbox.service || exit 101
              else
                if systemctl is-active --quiet attendance-native-outbox.service || systemctl is-enabled --quiet attendance-native-outbox.service; then exit 101; fi
              fi
              exit 100
            EOT
          }
          enforce {
            interpreter = "SHELL"
            script      = <<-EOT
              #!/bin/sh
              set -eu
              umask 077
              tmp=$(mktemp)
              trap 'rm -f "$tmp" "$tmp.b64"' EXIT
              curl -fsS -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/attributes/attendance-outbox-script > "$tmp.b64"
              base64 -d "$tmp.b64" > "$tmp"
              echo "${sha256(local.dev_outbox_listener_script)}  $tmp" | sha256sum -c -
              bash "$tmp"
              printf '%s\n' "${sha256(local.dev_outbox_listener_script)}" > /var/lib/attendance-outbox/config.sha256
              exit 100
            EOT
          }
        }
      }
    }
  }

  rollout {
    disruption_budget {
      fixed = 1
    }
    min_wait_duration = "0s"
  }

  lifecycle {
    precondition {
      condition     = var.dev_native_tasks_enabled && var.project_id == "chief-voice-515315" && var.region == "asia-south1"
      error_message = "The listener policy must target the existing native Dev VM only."
    }
  }

  depends_on = [
    google_project_service.dev_outbox_osconfig,
    google_compute_instance.postgres,
    google_artifact_registry_repository_iam_member.dev_outbox_image_reader,
    google_secret_manager_secret_iam_member.dev_outbox_secrets,
    google_cloud_tasks_queue_iam_member.dev_outbox_publisher,
    google_cloud_tasks_queue_iam_member.dev_outbox_delivery_reader,
    google_service_account_iam_member.dev_outbox_attach_worker,
  ]
}
