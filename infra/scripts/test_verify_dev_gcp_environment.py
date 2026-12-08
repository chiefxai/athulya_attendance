#!/usr/bin/env python3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_dev_gcp_environment import validate


def config():
    return {
        "environment": "dev",
        "project_id": "chief-voice-515315",
        "region": "asia-south1",
        "bucket_name": "attendance-dev-recordings",
        "artifact_registry_repository_id": "attendance-dev-images",
        "api_gateway_api_id": "attendance-dev-call-api",
        "frontend_domain": "dev.calls.elvoryx.in",
        "object_storage_mode": "gcs",
        "api_secret_env": {"CALL_TASK_SHARED_SECRET": "attendance-dev-call-task"},
        "worker_secret_env": {"CALL_TASK_SHARED_SECRET": "attendance-dev-call-task"},
        "dev_native_tasks_enabled": True,
        "dev_native_queues_prepared": True,
        "dev_legacy_worker_gateway_fenced": True,
    }


class VerifyDevGcpEnvironmentTests(unittest.TestCase):
    def test_accepts_gcp_only_dev_inputs(self):
        validate(config(), "chief-voice-515315", "asia-south1", "chief-voice-515315-attendance-dev-tfstate")

    def test_rejects_wrong_project(self):
        with self.assertRaisesRegex(ValueError, "project_id"):
            validate(config(), "another-project", "asia-south1", "chief-voice-515315-attendance-dev-tfstate")

    def test_rejects_non_gcs_storage(self):
        values = config()
        values["object_storage_mode"] = "s3_compatible"
        with self.assertRaisesRegex(ValueError, "GCS"):
            validate(values, "chief-voice-515315", "asia-south1", "chief-voice-515315-attendance-dev-tfstate")

    def test_rejects_unfenced_worker(self):
        values = config()
        values["dev_legacy_worker_gateway_fenced"] = False
        with self.assertRaisesRegex(ValueError, "fenced"):
            validate(values, "chief-voice-515315", "asia-south1", "chief-voice-515315-attendance-dev-tfstate")


if __name__ == "__main__":
    unittest.main()
