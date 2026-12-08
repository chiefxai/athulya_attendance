# Native scheduling is opt-in for isolated QA and for reviewed Dev cutover.
# Retain the Dev AWS federation and secrets until separate retirement.
moved {
  from = google_iam_workload_identity_pool.aws_lambdas
  to   = google_iam_workload_identity_pool.aws_lambdas[0]
}

moved {
  from = google_iam_workload_identity_pool_provider.aws_lambdas
  to   = google_iam_workload_identity_pool_provider.aws_lambdas[0]
}

moved {
  from = google_secret_manager_secret.aws_api_gateway_key
  to   = google_secret_manager_secret.aws_api_gateway_key[0]
}

moved {
  from = google_secret_manager_secret.aws_schedule_manager_token
  to   = google_secret_manager_secret.aws_schedule_manager_token[0]
}

moved {
  from = google_secret_manager_secret_iam_member.aws_schedule_manager_secret
  to   = google_secret_manager_secret_iam_member.aws_schedule_manager_secret[0]
}

locals {
  native_queues_prepared = local.native_tasks_enabled || (var.environment == "dev" && var.dev_native_queues_prepared)

  native_task_env = local.native_tasks_enabled ? {
    NATIVE_TASKS_ENABLED      = "true"
    NATIVE_TASK_WORKER_ORIGIN = local.worker_task_origin
    NATIVE_TASK_CALL_QUEUE    = "attendance-${var.environment}-sarvam-call-dispatch"
    NATIVE_TASK_JOB_QUEUE     = "attendance-${var.environment}-native-jobs"
    NATIVE_TASK_VERIFY_QUEUE  = "attendance-${var.environment}-native-verify"
  } : {}
  native_function_env = local.native_tasks_enabled ? merge(local.native_task_env, {
    GOOGLE_CLOUD_PROJECT              = var.project_id
    CALL_TASK_LOCATION                = var.region
    CALL_TASK_INVOKER_SERVICE_ACCOUNT = "attendance-${var.environment}-worker@${var.project_id}.iam.gserviceaccount.com"
  }) : {}
  native_function_secret = local.native_tasks_enabled ? {
    CALL_TASK_SHARED_SECRET = var.api_secret_env["CALL_TASK_SHARED_SECRET"]
  } : {}
  native_publishers = {
    api     = google_service_account.api.email
    worker  = google_service_account.worker.email
    sync    = google_service_account.athulya_sync.email
    webhook = google_service_account.sarvam_webhook.email
  }
  native_queue_names = local.native_queues_prepared ? {
    calls  = google_cloud_tasks_queue.sarvam_call_dispatch.name
    jobs   = google_cloud_tasks_queue.native_background["jobs"].name
    verify = google_cloud_tasks_queue.native_background["verify"].name
  } : {}
}

resource "google_cloud_tasks_queue" "native_background" {
  for_each = local.native_queues_prepared ? toset(["jobs", "verify"]) : toset([])
  name     = "attendance-${var.environment}-native-${each.key}"
  location = var.region
  rate_limits {
    max_dispatches_per_second = 2
    max_concurrent_dispatches = 2
  }
  retry_config {
    max_attempts       = 10
    max_retry_duration = "3600s"
    min_backoff        = "10s"
    max_backoff        = "300s"
    max_doublings      = 5
  }
  depends_on = [google_project_service.required]
}

resource "google_cloud_tasks_queue_iam_member" "native_publishers" {
  for_each = local.native_queues_prepared ? {
    for pair in setproduct(["calls", "jobs", "verify"], ["api", "worker", "sync", "webhook"]) :
    "${pair[0]}-${pair[1]}" => { queue = pair[0], publisher = pair[1] }
    if !(pair[0] == "calls" && pair[1] == "worker")
  } : {}
  project  = var.project_id
  location = var.region
  name     = local.native_queue_names[each.value.queue]
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${local.native_publishers[each.value.publisher]}"
}

resource "google_service_account_iam_member" "native_publishers_attach_worker_identity" {
  for_each           = local.native_queues_prepared ? toset(["api", "sync", "webhook"]) : toset([])
  service_account_id = google_service_account.worker.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${local.native_publishers[each.key]}"
}

resource "google_cloud_scheduler_job" "native_maintenance" {
  for_each = local.native_tasks_enabled ? {
    reconcile = var.environment == "dev" ? var.dev_reconcile_cron : var.qa_reconcile_cron
    retention = "0 3 * * *"
  } : {}
  project          = var.project_id
  region           = var.region
  name             = "attendance-${var.environment}-native-${each.key}"
  schedule         = each.value
  time_zone        = "Asia/Kolkata"
  attempt_deadline = "300s"
  paused           = var.environment == "dev" ? (each.key == "reconcile" || !var.dev_enable_native_retention) : !var.qa_enable_native_maintenance
  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.worker.uri}/api/call-service/internal/worker/${each.key}"
    body        = base64encode("{}")
    headers     = { "Content-Type" = "application/json" }
    oidc_token {
      service_account_email = google_service_account.cloud_scheduler.email
      audience              = google_cloud_run_v2_service.worker.uri
    }
  }
  depends_on = [google_cloud_run_v2_service_iam_member.scheduler_invokes_import_worker]
}
