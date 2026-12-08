terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }
}

variable "aws_region" { type = string }
variable "environment" {
  type        = string
  description = "Isolated deployment name; use dev or prod."
  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment must be dev or prod."
  }
}
variable "aws_legacy_scheduling_enabled" {
  type        = bool
  default     = true
  description = "Dev-only legacy scheduling switch; leave AWS resources intact for rollback."
}
variable "api_gateway_url" {
  type        = string
  description = "HTTPS base URL of the Google API Gateway, without a trailing slash."
}
variable "gcp_project_id" { type = string }
variable "gcp_project_number" { type = string }
variable "api_gateway_key_secret_id" { type = string }
variable "scheduler_token_secret_id" { type = string }
variable "schedule_manager_token_secret_id" { type = string }

provider "aws" { region = var.aws_region }

locals {
  worker_api_url = "${trimsuffix(var.api_gateway_url, "/")}/api/call-service/internal/worker/tick"
  wif_pool_id    = "attendance-${var.environment}-aws"
  wif_provider   = "aws-lambda"
  wif_audience   = "//iam.googleapis.com/projects/${var.gcp_project_number}/locations/global/workloadIdentityPools/${local.wif_pool_id}/providers/${local.wif_provider}"
}

data "archive_file" "worker_bridge" {
  type        = "zip"
  source_dir  = "${path.module}/lambda_src"
  output_path = "${path.module}/.terraform/sqs-worker.zip"
}

data "archive_file" "schedule_manager" {
  type        = "zip"
  source_dir  = "${path.module}/lambda_src"
  output_path = "${path.module}/.terraform/schedule-manager.zip"
}

resource "aws_cloudwatch_event_rule" "attendance_tick" {
  name                = "attendance-${var.environment}-scheduled-maintenance"
  description         = "Wake the durable attendance job queue once per minute"
  schedule_expression = "rate(1 minute)"
  is_enabled          = var.environment != "dev" || var.aws_legacy_scheduling_enabled
}

resource "aws_sqs_queue" "scheduler_dlq" {
  name                      = "attendance-${var.environment}-scheduler-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "schedule_delivery_dlq" {
  name                      = "attendance-${var.environment}-schedule-delivery-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "worker_dlq" {
  name                      = "attendance-${var.environment}-worker-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "worker_wake" {
  name                       = "attendance-${var.environment}-worker-wake"
  visibility_timeout_seconds = 900
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.worker_dlq.arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue_policy" "worker_wake" {
  queue_url = aws_sqs_queue.worker_wake.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowScheduledRuleToWakeWorker"
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.worker_wake.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.attendance_tick.arn } }
    }]
  })
}

resource "aws_sqs_queue_policy" "scheduler_dlq" {
  queue_url = aws_sqs_queue.scheduler_dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowScheduledRuleFailureDelivery"
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.scheduler_dlq.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.attendance_tick.arn } }
    }]
  })
}

resource "aws_cloudwatch_event_target" "attendance_tick" {
  rule      = aws_cloudwatch_event_rule.attendance_tick.name
  target_id = "attendance-${var.environment}-worker-wake-queue"
  arn       = aws_sqs_queue.worker_wake.arn
  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 12
  }
  dead_letter_config { arn = aws_sqs_queue.scheduler_dlq.arn }
  depends_on = [aws_sqs_queue_policy.worker_wake, aws_sqs_queue_policy.scheduler_dlq]
}

resource "aws_iam_role" "worker_bridge" {
  name = "attendance-${var.environment}-sqs-worker-bridge"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "worker_bridge" {
  role = aws_iam_role.worker_bridge.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource = aws_sqs_queue.worker_wake.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:*:log-group:/aws/lambda/attendance-${var.environment}-sqs-worker-bridge:*"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "worker_bridge" {
  name              = "/aws/lambda/attendance-${var.environment}-sqs-worker-bridge"
  retention_in_days = 30
}

resource "aws_lambda_function" "worker_bridge" {
  function_name    = "attendance-${var.environment}-sqs-worker-bridge"
  role             = aws_iam_role.worker_bridge.arn
  runtime          = "python3.13"
  handler          = "sqs_worker.handler"
  filename         = data.archive_file.worker_bridge.output_path
  source_code_hash = data.archive_file.worker_bridge.output_base64sha256
  memory_size      = 256
  timeout          = 120
  environment {
    variables = {
      WORKER_API_URL                        = local.worker_api_url
      GCP_PROJECT_ID                        = var.gcp_project_id
      GCP_WIF_AUDIENCE                      = local.wif_audience
      API_GATEWAY_KEY_SECRET_ID             = var.api_gateway_key_secret_id
      EVENTBRIDGE_SCHEDULER_TOKEN_SECRET_ID = var.scheduler_token_secret_id
    }
  }
  depends_on = [aws_cloudwatch_log_group.worker_bridge]
}

resource "aws_lambda_event_source_mapping" "worker_wake" {
  event_source_arn        = aws_sqs_queue.worker_wake.arn
  function_name           = aws_lambda_function.worker_bridge.arn
  enabled                 = var.environment != "dev" || var.aws_legacy_scheduling_enabled
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]
  scaling_config { maximum_concurrency = 5 }
}

resource "aws_scheduler_schedule_group" "call_jobs" {
  name = "attendance-${var.environment}-call-jobs"
}

resource "aws_sqs_queue_policy" "schedule_delivery_dlq" {
  queue_url = aws_sqs_queue.schedule_delivery_dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowSchedulerDeliveryFailures"
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.schedule_delivery_dlq.arn
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/${aws_scheduler_schedule_group.call_jobs.name}/*" }
      }
    }]
  })
}

data "aws_caller_identity" "current" {}

resource "aws_iam_role" "scheduler_target" {
  name = "attendance-${var.environment}-eventbridge-call-target"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/${aws_scheduler_schedule_group.call_jobs.name}/*" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler_target" {
  role = aws_iam_role.scheduler_target.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:SendMessage"]
      Resource = [aws_sqs_queue.worker_wake.arn, aws_sqs_queue.schedule_delivery_dlq.arn]
    }]
  })
}

resource "aws_iam_role" "schedule_manager" {
  name = "attendance-${var.environment}-eventbridge-schedule-manager"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "schedule_manager" {
  role = aws_iam_role.schedule_manager.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["scheduler:CreateSchedule", "scheduler:UpdateSchedule", "scheduler:DeleteSchedule"]
        Resource = "arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/${aws_scheduler_schedule_group.call_jobs.name}/*"
      },
      {
        Effect    = "Allow"
        Action    = ["iam:PassRole"]
        Resource  = aws_iam_role.scheduler_target.arn
        Condition = { StringEquals = { "iam:PassedToService" = "scheduler.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/attendance-${var.environment}-eventbridge-schedule-manager:*"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "schedule_manager" {
  name              = "/aws/lambda/attendance-${var.environment}-eventbridge-schedule-manager"
  retention_in_days = 30
}

resource "aws_lambda_function" "schedule_manager" {
  function_name    = "attendance-${var.environment}-eventbridge-schedule-manager"
  role             = aws_iam_role.schedule_manager.arn
  runtime          = "python3.13"
  handler          = "schedule_manager.handler"
  filename         = data.archive_file.schedule_manager.output_path
  source_code_hash = data.archive_file.schedule_manager.output_base64sha256
  memory_size      = 256
  timeout          = 15
  environment {
    variables = {
      GCP_PROJECT_ID                   = var.gcp_project_id
      GCP_WIF_AUDIENCE                 = local.wif_audience
      SCHEDULE_MANAGER_TOKEN_SECRET_ID = var.schedule_manager_token_secret_id
      SCHEDULE_GROUP                   = aws_scheduler_schedule_group.call_jobs.name
      WAKE_QUEUE_ARN                   = aws_sqs_queue.worker_wake.arn
      SCHEDULE_DELIVERY_DLQ_ARN        = aws_sqs_queue.schedule_delivery_dlq.arn
      SCHEDULER_TARGET_ROLE_ARN        = aws_iam_role.scheduler_target.arn
    }
  }
  depends_on = [aws_cloudwatch_log_group.schedule_manager]
}

resource "aws_cloudwatch_metric_alarm" "schedule_delivery_dlq_messages" {
  alarm_name          = "attendance-${var.environment}-schedule-delivery-dlq-nonempty"
  alarm_description   = "An EventBridge one-time call schedule could not deliver to SQS after retries."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { QueueName = aws_sqs_queue.schedule_delivery_dlq.name }
}

resource "aws_apigatewayv2_api" "schedule_manager" {
  name          = "attendance-${var.environment}-schedule-manager"
  protocol_type = "HTTP"
  description   = "Throttled HTTPS ingress for the cross-cloud schedule manager."
}

resource "aws_apigatewayv2_integration" "schedule_manager" {
  api_id                 = aws_apigatewayv2_api.schedule_manager.id
  integration_type       = "AWS_PROXY"
  integration_method     = "POST"
  integration_uri        = aws_lambda_function.schedule_manager.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

resource "aws_apigatewayv2_route" "schedule_manager" {
  api_id    = aws_apigatewayv2_api.schedule_manager.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.schedule_manager.id}"
}

resource "aws_cloudwatch_log_group" "schedule_manager_api" {
  name              = "/aws/apigateway/attendance-${var.environment}-schedule-manager"
  retention_in_days = 30
}

resource "aws_apigatewayv2_stage" "schedule_manager" {
  api_id      = aws_apigatewayv2_api.schedule_manager.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 10
    throttling_rate_limit  = 5
  }
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.schedule_manager_api.arn
    format = jsonencode({
      requestId = "$context.requestId"
      sourceIp  = "$context.identity.sourceIp"
      routeKey  = "$context.routeKey"
      status    = "$context.status"
    })
  }
}

resource "aws_lambda_permission" "schedule_manager_api_gateway" {
  statement_id  = "AllowAttendanceScheduleManagerApiGateway"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.schedule_manager.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.schedule_manager.execution_arn}/*/*"
}

resource "aws_cloudwatch_metric_alarm" "schedule_manager_throttles" {
  alarm_name          = "attendance-${var.environment}-schedule-manager-throttles"
  alarm_description   = "Schedule manager reached its Lambda concurrency cap; investigate abusive or excessive requests."
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { FunctionName = aws_lambda_function.schedule_manager.function_name }
}

resource "aws_cloudwatch_metric_alarm" "schedule_manager_api_4xx" {
  alarm_name          = "attendance-${var.environment}-schedule-manager-api-4xx"
  alarm_description   = "Elevated rejected requests at the throttled schedule-manager API."
  namespace           = "AWS/ApiGateway"
  metric_name         = "4xx"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 100
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { ApiId = aws_apigatewayv2_api.schedule_manager.id, Stage = aws_apigatewayv2_stage.schedule_manager.name }
}

resource "aws_cloudwatch_metric_alarm" "worker_dlq_messages" {
  alarm_name          = "attendance-${var.environment}-worker-dlq-nonempty"
  alarm_description   = "One or more worker wake messages exhausted retries and need inspection."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { QueueName = aws_sqs_queue.worker_dlq.name }
}

resource "aws_cloudwatch_metric_alarm" "worker_queue_age" {
  alarm_name          = "attendance-${var.environment}-worker-queue-age-high"
  alarm_description   = "Worker wake messages are waiting in SQS for more than five minutes."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 300
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { QueueName = aws_sqs_queue.worker_wake.name }
}

resource "aws_cloudwatch_metric_alarm" "worker_bridge_errors" {
  alarm_name          = "attendance-${var.environment}-worker-bridge-errors"
  alarm_description   = "The AWS bridge Lambda is failing while waking the GCP worker."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { FunctionName = aws_lambda_function.worker_bridge.function_name }
}

output "event_rule_arn" { value = aws_cloudwatch_event_rule.attendance_tick.arn }
output "worker_queue_url" { value = aws_sqs_queue.worker_wake.url }
output "worker_dlq_url" { value = aws_sqs_queue.worker_dlq.url }
output "scheduler_delivery_dlq_url" { value = aws_sqs_queue.scheduler_dlq.url }
output "schedule_delivery_dlq_url" { value = aws_sqs_queue.schedule_delivery_dlq.url }
output "aws_account_id" { value = data.aws_caller_identity.current.account_id }
output "schedule_manager_url" { value = aws_apigatewayv2_api.schedule_manager.api_endpoint }
