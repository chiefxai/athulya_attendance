import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/scripts/check_dev_listener_prerequisites.sh"

class ListenerPrerequisitesTests(unittest.TestCase):
    def run_fixture(self, queue_state, scheduler_state, protection=True):
        with tempfile.TemporaryDirectory() as directory:
            mock = Path(directory) / "gcloud"
            mock.write_text("""#!/bin/bash
case "$1 $2" in
  "tasks queues") echo "$QUEUE_STATE" ;;
  "scheduler jobs") echo "$SCHEDULER_STATE" ;;
  "compute instances") printf '{"status":"RUNNING","deletionProtection":%s}\\n' "$PROTECTION" ;;
  *) exit 99 ;;
esac
""")
            mock.chmod(0o755)
            env = {**os.environ, "PATH": directory + ":" + os.environ["PATH"],
                   "QUEUE_STATE": queue_state, "SCHEDULER_STATE": scheduler_state,
                   "PROTECTION": "true" if protection else "false"}
            return subprocess.run(["bash", str(SCRIPT), "chief-voice-515315", "asia-south1"],
                                  env=env, text=True, capture_output=True)
    def test_paused_resources_pass(self):
        result = self.run_fixture("PAUSED", "PAUSED")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("prerequisites passed", result.stdout)
    def test_active_resource_reports_all_checks_and_blocks(self):
        result = self.run_fixture("RUNNING", "ENABLED", False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("queue attendance-dev-native-jobs: RUNNING", result.stdout)
        self.assertIn("scheduler attendance-dev-native-reconcile: ENABLED", result.stdout)
        self.assertIn("deletion protection: false", result.stdout)
        self.assertIn("no infrastructure was modified", result.stderr)
    def test_unknown_state_is_not_echoed(self):
        result = self.run_fixture("unexpected-data", "PAUSED")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("unexpected-data", result.stdout)
