terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

variable "aws_region" {
  type = string
}
variable "api_gateway_url" {
  type = string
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

resource "aws_cloudwatch_event_connection" "attendance_gateway" {
  name               = "attendance-google-api-gateway"
  authorization_type = "API_KEY"
  auth_parameters {
    api_key {
      key   = "x-api-key"
      value = var.api_gateway_key
    }
    invocation_http_parameters {
      header {
        key             = "X-EventBridge-Token"
        value           = "Bearer ${var.scheduler_token}"
        is_value_secret = true
      }
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "attendance_tick" {
  name                             = "attendance-scheduled-tick"
  description                      = "Enqueue attendance periodic maintenance in Cloud Run"
  invocation_endpoint              = var.api_gateway_url
  http_method                      = "POST"
  invocation_rate_limit_per_second = 1
  connection_arn                   = aws_cloudwatch_event_connection.attendance_gateway.arn
}

resource "aws_cloudwatch_event_rule" "attendance_tick" {
  name                = "attendance-scheduled-maintenance"
  description         = "Trigger durable attendance reconciliation once per minute"
  schedule_expression = "rate(1 minute)"
}

resource "aws_cloudwatch_event_target" "attendance_tick" {
  rule      = aws_cloudwatch_event_rule.attendance_tick.name
  target_id = "attendance-api-gateway"
  arn       = aws_cloudwatch_event_api_destination.attendance_tick.arn
  role_arn  = aws_iam_role.eventbridge_invoke.arn
  retry_policy {
    maximum_event_age_in_seconds = 3600
    maximum_retry_attempts       = 12
  }
  dead_letter_config { arn = aws_sqs_queue.scheduler_dlq.arn }
}

resource "aws_iam_role" "eventbridge_invoke" {
  name = "attendance-eventbridge-api-destination"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "events.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "eventbridge_invoke" {
  role = aws_iam_role.eventbridge_invoke.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["events:InvokeApiDestination"], Resource = aws_cloudwatch_event_api_destination.attendance_tick.arn }]
  })
}

resource "aws_sqs_queue" "scheduler_dlq" {
  name                      = "attendance-scheduler-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue_policy" "scheduler_dlq" {
  queue_url = aws_sqs_queue.scheduler_dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow", Principal = { Service = "events.amazonaws.com" }, Action = "sqs:SendMessage"
      Resource  = aws_sqs_queue.scheduler_dlq.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.attendance_tick.arn } }
    }]
  })
}

output "event_rule_arn" { value = aws_cloudwatch_event_rule.attendance_tick.arn }
output "dead_letter_queue_url" { value = aws_sqs_queue.scheduler_dlq.url }
