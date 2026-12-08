import base64
import json
import unittest
from verify_dev_listener_plan import check_listener_plan, PROJECT, REGION, VM, MEMBER
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

def resource(address, before, after, actions):
    return {"address": address, "mode": "managed", "change": {"before": before, "after": after, "actions": actions}}

class DevListenerPlanTests(unittest.TestCase):
    def test_metadata_only_vm_preparation(self):
        config = {"enabled": False, "image": "", "env": {"ENVIRONMENT": "dev", "GOOGLE_CLOUD_PROJECT": PROJECT}}
        encoded = base64.b64encode(json.dumps(config).encode()).decode()
        script = (ROOT / "infra/gcp/native-outbox-vm.sh.tftpl").read_text().replace("${config_b64}", encoded)
        before = {"name": "attendance-dev-postgres", "zone": REGION + "-a",
                  "deletion_protection": True, "machine_type": "e2-medium",
                  "metadata": {"enable-oslogin": "TRUE"}, "labels": {}, "metadata_startup_script": "unchanged"}
        after = {**before, "labels": {"attendance-outbox": "dev-postgres"},
                 "metadata": {**before["metadata"], "enable-osconfig": "TRUE",
                              "attendance-outbox-script": base64.b64encode(script.encode()).decode()}}
        self.assertEqual(check_listener_plan({"resource_changes": [resource(VM,before,after,["update"])]},PROJECT),
                         [(VM,["update"])])
        with self.assertRaisesRegex(ValueError,"Unexpected database VM attribute"):
            check_listener_plan({"resource_changes":[resource(VM,before,{**after,"machine_type":"e2-standard-4"},["update"])]},PROJECT)
        with self.assertRaises(ValueError):
            check_listener_plan({"resource_changes":[resource(VM,before,after,["delete","create"])]},PROJECT)
    def test_does_not_allow_queue_changes(self):
        for address in ["google_cloud_tasks_queue.sarvam_call_dispatch","google_compute_disk.postgres_boot",
                        "google_cloud_run_v2_service.worker","google_cloud_scheduler_job.athulya_schedule_sync"]:
            with self.assertRaises(ValueError):
                check_listener_plan({"resource_changes":[resource(address,{},{"paused":False},["update"])]},PROJECT)
    def test_scope_of_task_reader(self):
        address='google_cloud_tasks_queue_iam_member.dev_outbox_delivery_reader["calls"]'
        after={"project":PROJECT,"name":"attendance-dev-sarvam-call-dispatch","location":REGION,
               "role":f"projects/{PROJECT}/roles/attendanceDevOutboxDeliveryReader","member":MEMBER}
        self.assertEqual(len(check_listener_plan({"resource_changes":[resource(address,None,after,["create"])]},PROJECT)),1)
        with self.assertRaises(ValueError):
            check_listener_plan({"resource_changes":[resource(address,None,{**after,"role":"roles/cloudtasks.admin"},["create"])]},PROJECT)
    def test_only_exact_unchanged_admin_role_import_allowed(self):
        address = "google_project_iam_custom_role.dev_outbox_delivery_reader[0]"
        role = {"project": PROJECT, "role_id": "attendanceDevOutboxDeliveryReader",
                "title": "Attendance Dev outbox delivery reader", "stage": "GA",
                "permissions": ["cloudtasks.tasks.get"]}
        expected_id = f"projects/{PROJECT}/roles/attendanceDevOutboxDeliveryReader"
        def plan(values, role_id=expected_id, actions=None, target=address):
            change = resource(target, None, values, actions or ["no-op"])
            change["change"]["importing"] = {"id": role_id}
            return {"resource_changes": [change]}
        self.assertEqual(check_listener_plan(plan(role), PROJECT), [(address, ["import"])])
        for invalid in (plan({**role, "permissions": ["cloudtasks.tasks.get", "cloudtasks.tasks.delete"]}),
                        plan(role, role_id="projects/another-project/roles/attendanceDevOutboxDeliveryReader"),
                        plan(role, actions=["update"]),
                        plan(role, target=VM)):
            with self.assertRaises(ValueError):
                check_listener_plan(invalid, PROJECT)
        with self.assertRaisesRegex(ValueError, "administrator bootstrap"):
            check_listener_plan({"resource_changes": [resource(address, None, role, ["create"])]}, PROJECT)

    def test_settings_and_manual_apply_guard(self):
        settings=json.loads((ROOT/"infra/environments/dev/native-listener-settings.json").read_text())
        self.assertTrue(settings["dev_outbox_listener_managed"])
        # The shared desired state advances to enabled only for the protected
        # activation release. The prepare phase still requires disabled inputs.
        release=json.loads((ROOT/"infra/environments/dev/native-listener-release.json").read_text())
        self.assertEqual(settings["dev_outbox_listener_image"],release["image_digest"])
        workflow=(ROOT/".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn('if [[ "$phase" == listener-prepare && "$operation" == apply ]]',workflow)
        self.assertIn('[[ "$EVENT" == workflow_dispatch && "$confirmed" == true ]]',workflow)
        self.assertIn('environment: dev-approval',workflow)
        self.assertIn('test "$token" = "$REVIEW"',workflow)
        self.assertIn('Verify disabled listener preparation without activating delivery',workflow)
        request=json.loads((ROOT/"infra/environments/dev/native-cutover-request.json").read_text())
        self.assertEqual(request["operation"],"plan")
        backend=(ROOT/".github/workflows/deploy-dev-backend.yml").read_text()
        self.assertIn('native-listener-settings.json',backend)
        self.assertIn('google_compute_instance.postgres',backend)
