import unittest
import subprocess
from unittest.mock import patch
from resume_dev_native_queues import QUEUES, token, resume, gcloud, ROOT

class QueueResumeTests(unittest.TestCase):
    def test_safe_gcloud_diagnostic(self):
        err=subprocess.CalledProcessError(1, ["gcloud"], stderr="PERMISSION_DENIED: osconfig.osPolicyAssignmentReports.get; sensitive-value")
        with patch("resume_dev_native_queues.subprocess.run",side_effect=err):
            with self.assertRaisesRegex(ValueError,"os-policy-assignment-reports describe.*permission denied.*osconfig.osPolicyAssignmentReports.get") as captured:
                gcloud("compute","os-config","os-policy-assignment-reports","describe","attendance-dev-outbox-listener")
            self.assertNotIn("sensitive-value",str(captured.exception))
    def test_review_token_binds_inventory_and_commit(self):
        base={"queues":{"calls":{"tasks":["one"]}}}
        self.assertEqual(token(base,"abc"),token(base,"abc"))
        self.assertNotEqual(token(base,"abc"),token(base,"def"))
        self.assertNotEqual(token(base,"abc"),token({"queues":{}},"abc"))
    def test_only_three_ordered_resume_commands(self):
        states={name:"PAUSED" for name in QUEUES}
        def change(*args):
            self.assertEqual(args[:3],("tasks","queues","resume"))
            states[args[3]]="RUNNING"
        with patch("resume_dev_native_queues.verify_schedulers"), patch("resume_dev_native_queues.queue_info",side_effect=lambda name:{"state":states[name]}), patch("resume_dev_native_queues.gcloud",side_effect=change) as call:
            resume({})
            self.assertEqual([c.args[3] for c in call.call_args_list],list(QUEUES))
    def test_nonpaused_queue_stops_before_mutation(self):
        with patch("resume_dev_native_queues.verify_schedulers"), patch("resume_dev_native_queues.queue_info",return_value={"state":"RUNNING"}), patch("resume_dev_native_queues.gcloud") as call:
            with self.assertRaises(ValueError):
                resume({})
            call.assert_not_called()
    def test_workflow_manual_only(self):
        w=(ROOT/".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn("workflow_dispatch:",w)
        self.assertIn('if [[ "$phase" == queues-resume && "$operation" == apply ]]',w)
        self.assertIn('[[ "$EVENT" == workflow_dispatch && "$confirmed" == true ]]',w)
        self.assertIn("environment: dev-approval",w)
        self.assertIn("needs.request.outputs.phase == 'queues-resume'",w)
        self.assertIn("needs.request.outputs.phase != 'queues-resume'",w)
        delivery=w.split("  delivery:\n",1)[1].split("  cutover:\n",1)[0]
        self.assertIn("group: attendance-dev-terraform-state",delivery)
        self.assertIn("verify_dev_worker_fence.sh",delivery)
        self.assertNotIn("terraform",delivery.replace("attendance-dev-terraform-state",""))
