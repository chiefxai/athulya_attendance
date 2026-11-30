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

provider "aws" { region = var.aws_region }

locals {
  worker_api_url = "${trimsuffix(var.api_gateway_url, "/")}/api/call-service/internal/worker/tick"
}

data "archive_file" "worker_bridge" {
  type        = "zip"
  source_file = "${path.module}/../../backend/src/aws/sqs-worker.js"
  output_path = "${path.module}/.terraform/sqs-worker.zip"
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

output "event_rule_arn" { value = aws_cloudwatch_event_rule.attendance_tick.arn }
output "worker_queue_url" { value = aws_sqs_queue.worker_wake.url }
output "worker_dlq_url" { value = aws_sqs_queue.worker_dlq.url }
output "scheduler_delivery_dlq_url" { value = aws_sqs_queue.scheduler_dlq.url }
