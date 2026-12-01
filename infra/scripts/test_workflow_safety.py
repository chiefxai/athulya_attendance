import unittest
from pathlib import Path
from verify_plan_resources import validate

ROOT = Path(__file__).resolve().parents[2]


class WorkflowSafetyTests(unittest.TestCase):
    def test_dev_deployment_is_approval_gated_and_checks_identity_before_plans(self):
        workflow = (ROOT / ".github/workflows/deploy-dev-cloud.yml").read_text()
        self.assertIn("environment: dev-approval", workflow)
        self.assertIn("needs: approve-dev-deployment", workflow)
        self.assertGreaterEqual(workflow.count("verify_dev_env.sh"), 8)

    def test_production_plan_approval_and_apply_are_separate_and_exact(self):
        workflow = (ROOT / ".github/workflows/production-cloud-release.yml").read_text()
        self.assertIn("plan-prod:", workflow)
        self.assertIn("approve-prod:", workflow)
        self.assertIn("apply-prod:", workflow)
        self.assertIn("needs: plan-prod", workflow)
        self.assertIn("needs: approve-prod", workflow)
        apply_stage = workflow.split("  apply-prod:", 1)[1]
        self.assertIn("terraform -chdir=infra/gcp apply", apply_stage)
        self.assertIn("terraform -chdir=infra/aws apply", apply_stage)
        self.assertNotIn("terraform -chdir=infra/gcp plan", apply_stage)
        self.assertNotIn("terraform -chdir=infra/aws plan", apply_stage)
        self.assertIn("actions/download-artifact@v4", apply_stage)
        self.assertIn("state changed after plan", apply_stage)

    def test_provider_validation_runs_for_both_roots_and_is_versioned(self):
        workflow = (ROOT / ".github/workflows/production-validation.yml").read_text()
        self.assertIn("terraform_version: 1.10.5", workflow)
        self.assertIn("directory: [infra/gcp, infra/aws]", workflow)
        for expected in ("terraform fmt -check", "terraform init -backend=false", "terraform validate"):
            self.assertIn(expected, workflow)

    def test_structured_plan_rejects_production_resource_in_dev_plan(self):
        with self.assertRaisesRegex(ValueError, "namespace"):
            validate({"resource_changes": [{"address": "aws_sqs_queue.wake", "type": "aws_sqs_queue", "change": {"actions": ["create"], "after": {"name": "attendance-prod-worker-wake"}}}]}, "aws", "dev")

    def test_structured_plan_accepts_environment_scoped_resources(self):
        self.assertTrue(validate({"resource_changes": [{"address": "google_storage_bucket.recordings", "type": "google_storage_bucket", "change": {"actions": ["create"], "after": {"name": "attendance-dev-recordings-unique"}}}]}, "gcp", "dev"))

    def test_schedule_manager_uses_throttled_gateway_and_constant_time_token(self):
        terraform = (ROOT / "infra/aws/eventbridge.tf").read_text()
        handler = (ROOT / "infra/aws/lambda_src/schedule_manager.py").read_text()
        self.assertIn('resource "aws_apigatewayv2_api" "schedule_manager"', terraform)
        self.assertIn("throttling_rate_limit  = 5", terraform)
        self.assertIn("throttling_burst_limit = 10", terraform)
        self.assertNotIn("reserved_concurrent_executions", terraform)
        self.assertIn("scaling_config { maximum_concurrency = 5 }", terraform)
        self.assertNotIn('resource "aws_lambda_function_url"', terraform)
        self.assertIn("hmac.compare_digest(expected, supplied)", handler)
        self.assertIn('output "schedule_manager_url" { value = aws_apigatewayv2_api.schedule_manager.api_endpoint }', terraform)


if __name__ == "__main__":
    unittest.main()
