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
variable "api_gateway_url" {
  type        = string
  description = "HTTPS base URL of the Google API Gateway, without a trailing slash."
}
variable "api_gateway_key" {
  type      = string
  sensitive = true
}
variable "scheduler_token" {
  type      = string
  sensitive = true
}
variable "schedule_manager_token" {
  type      = string
  sensitive = true
  validation {
    condition     = length(var.schedule_manager_token) >= 32
    error_message = "schedule_manager_token must contain at least 32 characters."
  }
}

provider "aws" { region = var.aws_region }

locals {
  worker_api_url = "${trimsuffix(var.api_gateway_url, "/")}/api/call-service/internal/worker/tick"
}

data "archive_file" "worker_bridge" {
  type        = "zip"
  source_file = "${path.module}/../../backend/src/aws/sqs-worker.js"
  output_path = "${path.module}/.terraform/sqs-worker.zip"
}

data "archive_file" "schedule_manager" {
  type        = "zip"
  source_file = "${path.module}/schedule_manager.py"
  output_path = "${path.module}/.terraform/schedule-manager.zip"
}

resource "aws_cloudwatch_event_rule" "attendance_tick" {
  name                = "attendance-scheduled-maintenance"
  description         = "Wake the durable attendance job queue once per minute"
  schedule_expression = "rate(1 minute)"
}

resource "aws_sqs_queue" "scheduler_dlq" {
  name                      = "attendance-scheduler-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "schedule_delivery_dlq" {
  name                      = "attendance-schedule-delivery-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "worker_dlq" {
  name                      = "attendance-worker-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "worker_wake" {
  name                       = "attendance-worker-wake"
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
  target_id = "attendance-worker-wake-queue"
  arn       = aws_sqs_queue.worker_wake.arn
  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 12
  }
  dead_letter_config { arn = aws_sqs_queue.scheduler_dlq.arn }
  depends_on = [aws_sqs_queue_policy.worker_wake, aws_sqs_queue_policy.scheduler_dlq]
}

resource "aws_iam_role" "worker_bridge" {
  name = "attendance-sqs-worker-bridge"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "worker_bridge" {
  role = aws_iam_role.worker_bridge.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource = aws_sqs_queue.worker_wake.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:*:log-group:/aws/lambda/attendance-sqs-worker-bridge:*"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "worker_bridge" {
  name              = "/aws/lambda/attendance-sqs-worker-bridge"
  retention_in_days = 30
}

resource "aws_lambda_function" "worker_bridge" {
  function_name                  = "attendance-sqs-worker-bridge"
  role                           = aws_iam_role.worker_bridge.arn
  runtime                        = "nodejs22.x"
  handler                        = "sqs-worker.handler"
  filename                       = data.archive_file.worker_bridge.output_path
  source_code_hash               = data.archive_file.worker_bridge.output_base64sha256
  memory_size                    = 256
  timeout                        = 120
  reserved_concurrent_executions = 5
  environment {
    variables = {
      WORKER_API_URL              = local.worker_api_url
      API_GATEWAY_KEY             = var.api_gateway_key
      EVENTBRIDGE_SCHEDULER_TOKEN = var.scheduler_token
    }
  }
  depends_on = [aws_cloudwatch_log_group.worker_bridge]
}

resource "aws_lambda_event_source_mapping" "worker_wake" {
  event_source_arn                   = aws_sqs_queue.worker_wake.arn
  function_name                      = aws_lambda_function.worker_bridge.arn
  enabled                            = true
  batch_size                         = 1
  function_response_types            = ["ReportBatchItemFailures"]
  scaling_config { maximum_concurrency = 5 }
}

resource "aws_scheduler_schedule_group" "call_jobs" {
  name = "attendance-call-jobs"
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
  name = "attendance-eventbridge-call-target"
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
  name = "attendance-eventbridge-schedule-manager"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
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
        Effect   = "Allow"
        Action   = ["iam:PassRole"]
        Resource = aws_iam_role.scheduler_target.arn
        Condition = { StringEquals = { "iam:PassedToService" = "scheduler.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/attendance-eventbridge-schedule-manager:*"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "schedule_manager" {
  name              = "/aws/lambda/attendance-eventbridge-schedule-manager"
  retention_in_days = 30
}

resource "aws_lambda_function" "schedule_manager" {
  function_name                  = "attendance-eventbridge-schedule-manager"
  role                           = aws_iam_role.schedule_manager.arn
  runtime                        = "python3.13"
  handler                        = "schedule_manager.handler"
  filename                       = data.archive_file.schedule_manager.output_path
  source_code_hash               = data.archive_file.schedule_manager.output_base64sha256
  memory_size                    = 256
  timeout                        = 15
  reserved_concurrent_executions = 5
  environment {
    variables = {
      SCHEDULE_MANAGER_TOKEN   = var.schedule_manager_token
      SCHEDULE_GROUP           = aws_scheduler_schedule_group.call_jobs.name
      WAKE_QUEUE_ARN           = aws_sqs_queue.worker_wake.arn
      SCHEDULE_DELIVERY_DLQ_ARN = aws_sqs_queue.schedule_delivery_dlq.arn
      SCHEDULER_TARGET_ROLE_ARN = aws_iam_role.scheduler_target.arn
    }
  }
  depends_on = [aws_cloudwatch_log_group.schedule_manager]
}

resource "aws_cloudwatch_metric_alarm" "schedule_delivery_dlq_messages" {
  alarm_name          = "attendance-schedule-delivery-dlq-nonempty"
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

resource "aws_lambda_function_url" "schedule_manager" {
  function_name      = aws_lambda_function.schedule_manager.function_name
  authorization_type = "NONE"
}

resource "aws_cloudwatch_metric_alarm" "worker_dlq_messages" {
  alarm_name          = "attendance-worker-dlq-nonempty"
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
  alarm_name          = "attendance-worker-queue-age-high"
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
  alarm_name          = "attendance-worker-bridge-errors"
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
output "schedule_manager_url" { value = aws_lambda_function_url.schedule_manager.function_url }
