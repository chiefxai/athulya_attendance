import json
import unittest
from report_dev_native_tf_failure import summarize

class NativeFailureTests(unittest.TestCase):
    def test_recognized_error_reports_only_fixed_fields(self):
        resource = 'google_cloud_tasks_queue_iam_member.dev_outbox_delivery_reader["calls"]'
        event = {"type": "diagnostic", "diagnostic": {"severity": "error",
                 "address": resource, "summary": "secret-marker",
                 "detail": "googleapi: Error 403: Permission denied cloudtasks.queues.setIamPolicy secret-marker"}}
        report = "\n".join(summarize([json.dumps(event)]))
        self.assertIn(resource, report)
        self.assertIn("permission denied", report)
        self.assertIn("403", report)
        self.assertIn("cloudtasks.queues.setIamPolicy", report)
        self.assertNotIn("secret-marker", report)

    def test_no_arbitrary_output(self):
        lines = ["raw-secret", json.dumps({"type":"apply_errored","hook":{"resource":{"addr":"injected-secret"}}}),
                 json.dumps({"diagnostic":{"severity":"error","address":"injected-secret",
                    "detail":"unknown-secret-data"}})]
        report = "\n".join(summarize(lines))
        self.assertNotIn("secret", report)
        self.assertIn("unidentified resource", report)
        self.assertIn("unclassified", report)

    def test_malformed_logs_are_not_printed(self):
        self.assertEqual(summarize(["sensitive-string", "null", "[]"]),
                         ["No recognized structured Terraform error; raw logs withheld."])
