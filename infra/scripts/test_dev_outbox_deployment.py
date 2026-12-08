import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class DevOutboxDeploymentTests(unittest.TestCase):
    def test_opt_in_and_immutable_dev_image(self):
        tf = (ROOT / "infra/gcp/native-outbox-listener.tf").read_text()
        self.assertIn('variable "dev_outbox_listener_managed"', tf)
        self.assertIn('variable "dev_outbox_listener_enabled"', tf)
        self.assertIn('var.environment == "dev" && var.dev_outbox_listener_managed', tf)
        self.assertIn('attendance-api@sha256:[a-f0-9]{64}', tf)
        self.assertIn('deletion_policy = "PREVENT"', tf)
        self.assertNotIn("google_cloud_scheduler_job", tf)

    def test_vm_policy_only_targets_existing_dev_database_host(self):
        tf = (ROOT / "infra/gcp/native-outbox-listener.tf").read_text()
        script = (ROOT / "infra/gcp/native-outbox-vm.sh.tftpl").read_text()
        self.assertIn('labels = { attendance-outbox = "dev-postgres" }', tf)
        self.assertIn('attendance-dev-postgres', script)
        self.assertIn('systemctl disable --now attendance-native-outbox.service', script)
        self.assertIn('src/workers/start-native-outbox-listener.js', script)
        self.assertNotIn("systemctl restart postgresql", script)
        self.assertNotIn("systemctl restart redis", script)
        self.assertIn('"--cap-drop", "ALL"', script)
        self.assertIn('"--pull", "never"', script)
