
import json
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path

from verify_environment import check


class EnvironmentCheckTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.gcp_path = root / "gcp.json"
        self.aws_path = root / "aws.json"
        self.gcp_path.write_text(json.dumps({
            "environment": "dev", "project_id": "dev-project", "aws_account_id": "111122223333", "bucket_name": "attendance-dev-recordings-unique",
            "artifact_registry_repository_id": "attendance-dev-images", "api_gateway_api_id": "attendance-dev-call-api",
            "frontend_domain": "dev.calls.elvoryx.in",
            "api_secret_env": {"DATABASE_URL": "attendance-dev-database"},
            "worker_secret_env": {"DATABASE_URL": "attendance-dev-database"},
            "aws_lambda_secret_env": {
                "API_GATEWAY_KEY": "attendance-dev-api-key",
                "EVENTBRIDGE_SCHEDULER_TOKEN": "attendance-dev-scheduler-token",
                "EVENTBRIDGE_SCHEDULE_MANAGER_TOKEN": "attendance-dev-schedule-manager-token",
            },
        }))
        self.aws_path.write_text(json.dumps({
            "environment": "dev", "api_gateway_url": "https://gateway.example", "aws_region": "ap-south-1",
            "gcp_project_id": "dev-project", "gcp_project_number": "123456789012",
            "schedule_manager_token_secret_id": "attendance-dev-schedule-manager-token",
            "api_gateway_key_secret_id": "attendance-dev-api-key",
            "scheduler_token_secret_id": "attendance-dev-scheduler-token",
        }))
        self.args = Namespace(
            environment="dev", gcp_project_id="dev-project", aws_account_id="111122223333",
            skip_aws_identity=False,
            gcp_state_bucket="attendance-dev-gcp-state", gcp_state_prefix="attendance/dev/gcp",
            aws_state_bucket="attendance-dev-aws-state", aws_state_key="attendance/dev/aws-eventbridge.tfstate",
            expected_gcp_state_bucket="attendance-dev-gcp-state", expected_aws_state_bucket="attendance-dev-aws-state",
            gcp_tfvars=str(self.gcp_path), aws_tfvars=str(self.aws_path),
        )

    def tearDown(self):
        self.temp.cleanup()

    def run_ok(self, command, text=True):
        if command[0] == "gcloud":
            return "dev-project\n"
        return '{"Account":"111122223333"}'

    def test_accepts_matching_environment_and_identities(self):
        check(self.args, self.run_ok)

    def test_rejects_project_mismatch(self):
        self.args.gcp_project_id = "prod-project"
        with self.assertRaisesRegex(ValueError, "project_id"):
            check(self.args, self.run_ok)

    def test_rejects_production_secret_in_dev(self):
        data = json.loads(self.aws_path.read_text())
        data["schedule_manager_token_secret_id"] = data["schedule_manager_token_secret_id"].replace("attendance-dev-", "attendance-prod-")
        self.aws_path.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "namespace"):
            check(self.args, self.run_ok)

    def test_rejects_wrong_state_prefix(self):
        self.args.gcp_state_prefix = "attendance/prod/gcp"
        with self.assertRaisesRegex(ValueError, "backend"):
            check(self.args, self.run_ok)

    def test_rejects_wrong_sts_account(self):
        def wrong_account(command, text=True):
            return "dev-project\n" if command[0] == "gcloud" else '{"Account":"999900001111"}'
        with self.assertRaisesRegex(ValueError, "STS"):
            check(self.args, wrong_account)


if __name__ == "__main__":
    unittest.main()
