import unittest
from pathlib import Path
from verify_plan_resources import validate, requires_frontend_cutover
from verify_dev_native_plan import check as check_native_plan

ROOT = Path(__file__).resolve().parents[2]


class WorkflowSafetyTests(unittest.TestCase):
    def test_dev_deployment_is_approval_gated_and_checks_identity_before_plans(self):
        workflow = (ROOT / ".github/workflows/deploy-dev-cloud.yml").read_text()
        self.assertIn("environment: dev-approval", workflow)
        self.assertIn("needs: approve-dev-deployment", workflow)
        self.assertGreaterEqual(workflow.count("verify_dev_env.sh"), 8)

    def test_dev_terraform_deployments_share_lock_and_full_release_is_manual(self):
        workflows = {
            "deploy-dev-backend.yml": "deploy",
            "deploy-dev-cloud.yml": "deploy-dev",
            "deploy-dev-infra.yml": "apply",
        }
        for name, job in workflows.items():
            with self.subTest(workflow=name):
                workflow = (ROOT / ".github/workflows" / name).read_text()
                deployment = workflow.split(f"  {job}:\n", 1)[1]
                self.assertIn("    concurrency:\n      group: attendance-dev-terraform-state\n      cancel-in-progress: false", deployment)
                for line in deployment.splitlines():
                    if "terraform -chdir=infra/" in line and (" plan " in line or " apply " in line):
                        self.assertIn("-lock-timeout=10m", line)
        full = (ROOT / ".github/workflows/deploy-dev-cloud.yml").read_text()
        triggers = full.split("on:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertIn("workflow_dispatch:", triggers)
        self.assertNotIn("push:", triggers)
        backend = (ROOT / ".github/workflows/deploy-dev-backend.yml").read_text()
        self.assertNotIn('"infra/gcp/**"', backend)
        self.assertIn('"infra/scripts/verify_dev_gcp_environment.py"', backend)
        self.assertNotIn('"infra/aws/**"', backend)
        self.assertNotIn("aws-actions/configure-aws-credentials", backend)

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

    def test_dev_native_scheduler_uses_tasks_and_stops_minute_import_polling(self):
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        native = (ROOT / "infra/gcp/native-tasks.tf").read_text()
        self.assertIn('default     = "*/15 * * * *"', infra)
        self.assertIn('schedule         = var.environment == "dev" && local.native_tasks_enabled ? var.dev_reconcile_cron : "* * * * *"', infra)
        self.assertIn('paused           = local.native_tasks_enabled', infra)
        self.assertIn('reconcile = var.environment == "dev" ? var.dev_reconcile_cron : var.qa_reconcile_cron', native)
        self.assertIn('max_dispatches_per_second = 2', native)
        self.assertIn('max_concurrent_dispatches = 2', native)

    def test_dev_reconcile_cannot_be_enabled(self):
        address = 'google_cloud_scheduler_job.native_maintenance["reconcile"]'
        for actions in (["update"], ["no-op"]):
            with self.subTest(actions=actions):
                resource = {"address": address, "type": "google_cloud_scheduler_job",
                            "change": {"actions": actions,
                                       "before": {"name": "attendance-dev-native-reconcile", "paused": True},
                                       "after": {"name": "attendance-dev-native-reconcile", "paused": False}}}
                with self.assertRaisesRegex(ValueError, "reconciliation must remain paused"):
                    check_native_plan({"resource_changes": [resource]}, "enable", "chief-voice-515315")

    def test_dev_retention_has_separate_flag_and_enable_apply_is_blocked(self):
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        native = (ROOT / "infra/gcp/native-tasks.tf").read_text()
        workflow = (ROOT / ".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn('variable "dev_enable_native_retention"', infra)
        self.assertIn('each.key == "reconcile" || !var.dev_enable_native_retention', native)
        self.assertIn('.dev_enable_native_maintenance=false | .dev_enable_native_retention=$enable', workflow)
        self.assertIn('if [[ "$phase" == enable && "$operation" == apply ]]; then', workflow)
        self.assertIn('Dev scheduler activation blocked until event-driven recovery', workflow)
        self.assertIn('for_each = var.environment == "dev" && local.native_tasks_enabled ? [] : [1]\n        content {\n          name  = "AWS_SCHEDULE_MANAGER_URL"', infra)

    def test_native_activation_only_slows_paused_import_worker_scheduler(self):
        base = {
            "mode": "managed",
            "address": "google_cloud_scheduler_job.import_worker[0]",
            "type": "google_cloud_scheduler_job",
            "change": {
                "actions": ["update"],
                "before": {"name": "attendance-dev-import-worker", "paused": True, "schedule": "* * * * *"},
                "after": {"name": "attendance-dev-import-worker", "paused": True, "schedule": "*/15 * * * *"},
            },
        }
        self.assertEqual(
            check_native_plan({"resource_changes": [base]}, "activate", "chief-voice-515315"),
            [("google_cloud_scheduler_job.import_worker[0]", ["update"])],
        )
        unsafe = {**base, "change": {**base["change"], "after": {**base["change"]["after"], "paused": False}}}
        with self.assertRaisesRegex(ValueError, "15-minute fallback cadence"):
            check_native_plan({"resource_changes": [unsafe]}, "activate", "chief-voice-515315")
        wrong_cadence = {**base, "change": {**base["change"], "after": {**base["change"]["after"], "schedule": "* * * * *"}}}
        with self.assertRaisesRegex(ValueError, "15-minute fallback cadence"):
            check_native_plan({"resource_changes": [wrong_cadence]}, "activate", "chief-voice-515315")

    def test_structured_plan_rejects_production_resource_in_dev_plan(self):
        with self.assertRaisesRegex(ValueError, "namespace"):
            validate({"resource_changes": [{"address": "aws_sqs_queue.wake", "type": "aws_sqs_queue", "change": {"actions": ["create"], "after": {"name": "attendance-prod-worker-wake"}}}]}, "aws", "dev")

    def test_structured_plan_accepts_environment_scoped_resources(self):
        self.assertTrue(validate({"resource_changes": [{"address": "google_storage_bucket.recordings", "type": "google_storage_bucket", "change": {"actions": ["create"], "after": {"name": "attendance-dev-recordings-unique"}}}]}, "gcp", "dev"))

    def test_frontend_retirement_requires_cutover_and_rejects_unrelated_deletes(self):
        frontend = {"address": "google_cloud_run_v2_service.frontend[0]", "change": {"actions": ["delete"]}}
        self.assertTrue(requires_frontend_cutover({"resource_changes": [frontend]}, "gcp", "dev"))
        self.assertTrue(requires_frontend_cutover({"resource_changes": [frontend]}, "gcp", "prod"))
        with self.assertRaisesRegex(ValueError, "unrelated"):
            requires_frontend_cutover({"resource_changes": [frontend, {"address": "google_storage_bucket.recordings", "change": {"actions": ["delete"]}}]}, "gcp", "dev")

    def test_dev_native_activation_is_opt_in_and_preserves_legacy_resources(self):
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        native = (ROOT / "infra/gcp/native-tasks.tf").read_text()
        self.assertIn('var.environment == "dev" && var.dev_native_tasks_enabled', infra)
        self.assertIn('keep_legacy_aws      = local.legacy_aws || var.environment == "dev"', infra)
        self.assertIn('paused           = local.native_tasks_enabled', infra)
        self.assertIn('var.environment == "dev" ? (each.key == "reconcile" || !var.dev_enable_native_retention)', native)
        migrations = ROOT / "backend/migrations"
        for name in ("032_partial_athulya_stage_timings", "033_authoritative_athulya_snapshots",
                     "034_native_task_outbox", "035_native_capacity_wait"):
            self.assertTrue((migrations / (name + ".sql")).exists())

    def test_native_cutover_guard_rejects_database_and_secret_changes(self):
        from verify_dev_native_plan import check
        for address in ("google_compute_instance.postgres", "google_compute_disk.postgres",
                        "google_secret_manager_secret.aws_api_gateway_key[0]",
                        "google_cloud_run_v2_service.frontend[0]", "aws_cloudwatch_event_rule.attendance_tick"):
            with self.subTest(address=address):
                resource = {"address": address, "type": address.split(".")[0],
                            "change": {"actions": ["delete"], "before": {}, "after": None}}
                with self.assertRaises(ValueError):
                    check({"resource_changes": [resource]}, "activate", "dev-project")

    def test_native_cutover_guard_accepts_queue_create_only_in_prepare(self):
        from verify_dev_native_plan import check
        resource = {"address": 'google_cloud_tasks_queue.native_background["jobs"]',
                    "type": "google_cloud_tasks_queue",
                    "change": {"actions": ["create"], "before": None,
                               "after": {"name": "attendance-dev-native-jobs", "project": "dev-project"}}}
        self.assertEqual(len(check({"resource_changes": [resource]}, "prepare", "dev-project")), 1)
        with self.assertRaises(ValueError):
            check({"resource_changes": [resource]}, "enable", "dev-project")
        resource["change"]["actions"] = ["delete"]
        with self.assertRaises(ValueError):
            check({"resource_changes": [resource]}, "prepare", "dev-project")

    def test_native_cutover_guard_only_cleans_obsolete_deposed_function_archive(self):
        from verify_dev_native_plan import check, SOURCE_ADDRESS, FUNCTION_ADDRESSES
        project = "dev-project"
        bucket = project + "-attendance-dev-function-source"
        old = "functions/sarvam-webhook-" + "a" * 64 + ".zip"
        new = "functions/sarvam-webhook-" + "b" * 64 + ".zip"
        resource = {"address": SOURCE_ADDRESS, "type": "google_storage_bucket_object",
                    "deposed": "deadbeef",
                    "change": {"actions": ["delete"], "before": {"bucket": bucket, "name": old}, "after": None}}
        current = {"address": SOURCE_ADDRESS, "values": {"bucket": bucket, "name": new}}
        functions = [
            {"address": address, "values": {"build_config": [{"source": [{"storage_source": [{"bucket": bucket, "object": new}]}]}]}}
            for address in FUNCTION_ADDRESSES
        ]
        plan = {"resource_changes": [resource], "planned_values": {"root_module": {"resources": [current] + functions}}}
        self.assertEqual(len(check(plan, "activate", project)), 1)
        for phase in ("prepare", "enable"):
            with self.assertRaises(ValueError):
                check(plan, phase, project)
        del resource["deposed"]
        with self.assertRaises(ValueError):
            check(plan, "activate", project)
        resource["deposed"] = "deadbeef"
        functions[0]["values"]["build_config"][0]["source"][0]["storage_source"][0]["object"] = old
        with self.assertRaises(ValueError):
            check(plan, "activate", project)
        functions[0]["values"]["build_config"][0]["source"][0]["storage_source"][0]["object"] = new
        resource["change"]["before"]["bucket"] = "attendance-dev-recordings"
        with self.assertRaises(ValueError):
            check(plan, "activate", project)

    def test_aws_pause_guard_rejects_delete_or_unrelated_changes(self):
        from verify_dev_aws_pause_plan import check
        account, region = "123456789012", "ap-south-1"
        rule = "aws_cloudwatch_event_rule.attendance_tick"
        mapping = "aws_lambda_event_source_mapping.worker_wake"
        old = {"name": "attendance-dev-scheduled-maintenance",
               "arn": f"arn:aws:events:{region}:{account}:rule/attendance-dev-scheduled-maintenance",
               "is_enabled": True}
        new = dict(old, is_enabled=False)
        plan = {"planned_values": {"root_module": {"resources": [
            {"address": rule, "values": new},
            {"address": mapping, "values": {"enabled": False,
                "event_source_arn": f"arn:aws:sqs:{region}:{account}:attendance-dev-worker-wake",
                "function_name": "attendance-dev-sqs-worker-bridge"}}]}},
            "resource_changes": [{"address": rule, "type": "aws_cloudwatch_event_rule",
                                  "change": {"actions": ["update"], "before": old, "after": new}}]}
        self.assertEqual(len(check(plan, account, region)), 1)
        plan["resource_changes"][0]["change"]["actions"] = ["delete"]
        with self.assertRaises(ValueError):
            check(plan, account, region)
        plan["resource_changes"][0]["change"]["actions"] = ["update"]
        plan["resource_changes"].append({"address": "aws_sqs_queue.worker_wake", "type": "aws_sqs_queue",
                                          "change": {"actions": ["update"], "before": {}, "after": {}}})
        with self.assertRaises(ValueError):
            check(plan, account, region)

    def test_aws_pause_reports_error_code_without_raw_response(self):
        from unittest.mock import patch
        from subprocess import CompletedProcess
        from dev_aws_pause_schedules import aws
        result = CompletedProcess([], 254, stdout="", stderr=(
            "An error occurred (AccessDeniedException) when calling the ListSchedules operation: private detail"))
        with patch("dev_aws_pause_schedules.subprocess.run", return_value=result):
            with self.assertRaises(ValueError) as exc:
                aws("ap-south-1", "scheduler", "list-schedules", "--group-name", "attendance-dev-call-jobs")
        self.assertIn("AccessDeniedException", str(exc.exception))
        self.assertIn("scheduler:ListSchedules", str(exc.exception))
        self.assertNotIn("private detail", str(exc.exception))

    def test_aws_pause_is_dev_only_and_approval_gated(self):
        import json
        workflow = (ROOT / ".github/workflows/pause-dev-aws.yml").read_text()
        request = json.loads((ROOT / "infra/environments/dev/aws-pause-request.json").read_text())
        self.assertIn(request["operation"], ("plan", "apply"))
        if request["operation"] == "apply":
            self.assertRegex(request["review_token"], r"^[a-f0-9]{64}$")
            self.assertTrue(request["cutover_confirmed"])
        self.assertIn("environment: dev-approval", workflow)
        self.assertIn("group: attendance-dev-terraform-state", workflow)
        self.assertIn('test "$token" = "$REVIEW"', workflow)
        self.assertNotIn("terraform -chdir=infra/gcp apply", workflow)
        self.assertNotIn("terraform destroy", workflow)
        terraform = (ROOT / "infra/aws/eventbridge.tf").read_text()
        self.assertEqual(terraform.count('var.environment != "dev" || var.aws_legacy_scheduling_enabled'), 2)

    def test_native_queue_preparation_does_not_activate_runtime(self):
        native = (ROOT / "infra/gcp/native-tasks.tf").read_text()
        workflow = (ROOT / ".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn('local.native_tasks_enabled || (var.environment == "dev" && var.dev_native_queues_prepared)', native)
        self.assertIn('native_task_env = local.native_tasks_enabled ?', native)
        self.assertIn('native_queue_names = local.native_queues_prepared ?', native)
        self.assertIn('for_each = local.native_queues_prepared ? toset(["jobs", "verify"])', native)
        self.assertIn('for_each = local.native_queues_prepared ?', native)
        self.assertIn('for_each           = local.native_queues_prepared ? toset(["api", "sync", "webhook"])', native)
        self.assertIn('if [[ "$PHASE" == fence || "$PHASE" == prepare ]]; then native=false; fi', workflow)
        self.assertIn('.dev_native_queues_prepared=true | .dev_native_tasks_enabled=$native', workflow)

    def test_native_fence_only_revokes_exact_dev_worker_gateway_grant(self):
        from verify_dev_native_plan import check, FENCE
        project = "chief-voice-515315"
        before = {"project": project, "location": "asia-south1", "name": "attendance-dev-worker",
                  "role": "roles/run.invoker",
                  "member": f"serviceAccount:attendance-dev-api-gateway@{project}.iam.gserviceaccount.com"}
        resource = {"address": FENCE + "[0]", "type": "google_cloud_run_v2_service_iam_member",
                    "change": {"actions": ["delete"], "before": before, "after": None}}
        plan = {"resource_changes": [resource]}
        self.assertEqual(len(check(plan, "fence", project)), 1)
        before["name"] = f"projects/{project}/locations/asia-south1/services/attendance-dev-worker"
        before["project"] = None
        self.assertEqual(len(check(plan, "fence", project)), 1)
        before["name"] = "projects/wrong-project/locations/asia-south1/services/attendance-dev-worker"
        with self.assertRaises(ValueError):
            check(plan, "fence", project)
        before["name"] = "attendance-dev-worker"
        before["project"] = project
        plan["resource_changes"].append({"address": 'google_cloud_tasks_queue.native_background["jobs"]',
                                         "type": "google_cloud_tasks_queue",
                                         "change": {"actions": ["delete"], "before": {}, "after": None}})
        with self.assertRaises(ValueError):
            check(plan, "fence", project)
        plan["resource_changes"].pop()
        for phase in ("prepare", "activate", "enable"):
            with self.assertRaises(ValueError):
                check(plan, phase, project)
        before["name"] = "attendance-dev-api"
        with self.assertRaises(ValueError):
            check(plan, "fence", project)
        before["name"] = "attendance-dev-worker"
        before["member"] = "allUsers"
        with self.assertRaises(ValueError):
            check(plan, "fence", project)

    def test_native_cutover_guard_only_unpauses_existing_schedulers(self):
        from verify_dev_native_plan import check
        resource = {"address": "google_cloud_scheduler_job.athulya_schedule_sync",
                    "type": "google_cloud_scheduler_job",
                    "change": {"actions": ["update"], "before": {"paused": True, "schedule": "0 */12 * * *"},
                               "after": {"paused": False, "schedule": "0 */12 * * *"}}}
        self.assertEqual(len(check({"resource_changes": [resource]}, "enable", "dev-project")), 1)
        resource["change"]["after"]["schedule"] = "* * * * *"
        with self.assertRaises(ValueError):
            check({"resource_changes": [resource]}, "enable", "dev-project")

    def test_native_fence_requires_effective_iam_denial_before_http_acceptance(self):
        script = (ROOT / "infra/scripts/verify_dev_worker_fence.sh").read_text()
        workflow = (ROOT / ".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn("gcloud api-gateway gateways describe", script)
        self.assertIn(".gatewayConfig.backendConfig.googleServiceAccount", script)
        self.assertIn(".gatewayServiceAccount", script)
        self.assertIn('"$principal"|"projects/-/serviceAccounts/$principal"', script)
        self.assertIn('"$observed_id" == "$expected_id"', script)
        self.assertIn("Worker fence failed during:", script)
        self.assertIn("gcloud policy-intelligence troubleshoot-policy iam", script)
        self.assertIn('.allowPolicyExplanation.allowAccessState=="ALLOW_ACCESS_STATE_NOT_GRANTED"', script)
        self.assertIn('.overallAccessState=="CANNOT_ACCESS"', script)
        self.assertLess(script.index('exit 1'), script.index('case "$status" in 401|403)'))
        self.assertIn('for origin in "https://$gateway" "$worker"', script)
        self.assertIn('"$worker/health-check"', script)
        self.assertIn('test "$failed" = 0', script)
        self.assertNotIn("gcloud services enable", script)
        self.assertIn("Verify effective GCP worker isolation before activation plan is accepted", workflow)

    def test_native_fence_administrator_evidence_is_required_for_unknown_apply(self):
        script = (ROOT / "infra/scripts/verify_dev_worker_fence.sh").read_text()
        workflow = (ROOT / ".github/workflows/deploy-dev-native.yml").read_text()
        evidence = (ROOT / "infra/scripts/create_dev_worker_fence_admin_evidence.sh").read_text()
        self.assertIn('.allowPolicyExplanation.allowAccessState=="ALLOW_ACCESS_STATE_UNKNOWN_INFO" and .overallAccessState=="UNKNOWN_INFO"', script)
        self.assertIn("Provisional plan only", script)
        self.assertIn('test -n "$evidence" || fail', script)
        self.assertIn('.projectEtag==$project_etag', script)
        self.assertIn('.workerEtag==$worker_etag', script)
        self.assertIn('.gatewayConfig==$config', script)
        self.assertIn('now-.checkedAt <= 3600', script)
        self.assertIn('unexpected worker IAM policy change after apply', script)
        self.assertIn('secrets.DEV_WORKER_FENCE_ADMIN_EVIDENCE', workflow)
        self.assertIn(' pre-apply', workflow)
        self.assertIn(' post-apply', workflow)
        self.assertIn('.overallAccessState=="CANNOT_ACCESS"', evidence)

    def test_native_fence_gateway_account_matching(self):
        import subprocess
        script = (ROOT / "infra/scripts/verify_dev_worker_fence.sh").read_text()
        # Execute the actual account-matching loop, without cloud access.
        loop = script[script.index('while IFS= read -r account; do'):script.index('echo "Active API config backend service account verified."')]
        prelude = '''set -eu
project=chief-voice-515315
principal=attendance-dev-api-gateway@$project.iam.gserviceaccount.com
accounts="$1"
fail() { exit 1; }
gcloud() { printf '123456789012345678901\\n'; }
'''
        principal = "attendance-dev-api-gateway@chief-voice-515315.iam.gserviceaccount.com"
        for value in (principal, "projects/-/serviceAccounts/" + principal,
                      "projects/chief-voice-515315/serviceAccounts/" + principal,
                      "projects/10968317962/accounts/123456789012345678901",
                      "projects/-/serviceAccounts/123456789012345678901"):
            with self.subTest(value=value):
                self.assertEqual(subprocess.run(["bash", "-c", prelude + loop, "test", value], capture_output=True).returncode, 0)
        for value in ("projects/wrong-project/serviceAccounts/" + principal,
                      "projects/-/serviceAccounts/" + principal.replace("dev", "qa"),
                      "projects/-/serviceAccounts/999", principal + ".invalid",
                      principal + "\\nprojects/-/serviceAccounts/999"):
            with self.subTest(value=value):
                self.assertNotEqual(subprocess.run(["bash", "-c", prelude + loop, "test", value], capture_output=True).returncode, 0)

    def test_dev_native_workflow_requires_review_and_starts_plan_only(self):
        import json
        workflow = (ROOT / ".github/workflows/deploy-dev-native.yml").read_text()
        request = json.loads((ROOT / "infra/environments/dev/native-cutover-request.json").read_text())
        self.assertIn(request["operation"], ("plan", "apply"))
        self.assertIn(request["phase"], ("prepare", "fence", "activate", "enable", "listener-prepare", "listener-activate", "queues-resume", "sync-enable"))
        self.assertIn("default: plan", workflow)
        if request["operation"] == "apply":
            self.assertRegex(request["review_token"], r"^[a-f0-9]{64}$")
        self.assertIn("environment: dev-approval", workflow)
        self.assertIn("group: attendance-dev-terraform-state", workflow)
        self.assertIn('test "$token" = "$REVIEW"', workflow)
        self.assertIn("verify_dev_worker_fence.sh", workflow)
        self.assertNotIn("aws scheduler list-schedules", workflow)
        self.assertNotIn("aws-actions/configure-aws-credentials", workflow)
        self.assertNotIn("terraform -chdir=infra/aws apply", workflow)

    def test_qa_worker_request_concurrency_preserves_scale_to_zero(self):
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        worker = infra.split('resource "google_cloud_run_v2_service" "worker" {', 1)[1].split('resource "google_cloud_run_v2_service_iam_member" "gateway_invokes_worker"', 1)[0]
        self.assertIn('max_instance_request_concurrency = local.native_tasks_enabled ? (var.environment == "dev" ? 10 : 12) : 1', worker)
        self.assertIn("min_instance_count = 0", worker)
        self.assertIn('max_instance_count = local.native_tasks_enabled ? 5 : var.environment == "dev" ? 2 : var.environment == "qa" ? 1 : 5', worker)
        self.assertIn('limits   = { cpu = "1", memory = var.environment == "dev" ? "512Mi" : "1Gi" }', worker)
        self.assertIn("cpu_idle = true", worker)

    def test_qa_release_verifies_both_functions_without_legacy_dispatch(self):
        qa = (ROOT / ".github/workflows/deploy-qa.yml").read_text()
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        self.assertIn("attendance-qa-sarvam-webhook attendance-qa-athulya-schedule-sync", qa)
        self.assertIn("serviceConfig.environmentVariables.BACKEND_SOURCE_SHA256", qa)
        self.assertIn("serviceConfig.allTrafficOnLatestRevision == true", qa)
        self.assertIn('test "$OPERATION" = apply', qa)
        self.assertLess(qa.index('test "$OPERATION" = apply'), qa.index('expected="$(sha256sum'))
        self.assertIn(".qa_native_tasks_enabled==true", qa)
        self.assertIn('(.aws_schedule_manager_url // "")==""', qa)
        self.assertEqual(infra.count("BACKEND_SOURCE_SHA256"), 2)
        self.assertIn("merge(local.native_function_env, {", infra)

    def test_dev_terraform_paths_use_four_call_application_ceiling(self):
        # Older protected tfvars secrets can contain a two-call ceiling.
        # Every Dev Terraform entry point must normalize that value identically.
        for name in ("deploy-dev-backend.yml", "deploy-dev-infra.yml", "deploy-dev-cloud.yml"):
            with self.subTest(workflow=name):
                workflow = (ROOT / ".github/workflows" / name).read_text()
                if name == "deploy-dev-backend.yml":
                    normalization = next(line for line in workflow.splitlines() if ".sarvam_max_active_calls=4" in line)
                    verification = "python infra/scripts/verify_dev_gcp_environment.py"
                else:
                    normalization = next(line for line in workflow.splitlines()
                                         if "jq --arg environment" in line and ".object_storage_mode" in line)
                    verification = "verify_dev_env.sh"
                self.assertIn(".sarvam_max_active_calls=4", normalization)
                self.assertLess(workflow.index(normalization), workflow.index(verification))
        terraform = (ROOT / "infra/gcp/main.tf").read_text()
        self.assertEqual(terraform.count("value = tostring(var.sarvam_max_active_calls)"), 2)


    def test_dev_backend_release_updates_automatic_schedule_sync(self):
        backend = (ROOT / ".github/workflows/deploy-dev-backend.yml").read_text()
        self.assertIn("-target=google_cloudfunctions2_function.sarvam_webhook", backend)
        self.assertIn("-target=google_cloudfunctions2_function.athulya_schedule_sync", backend)
        self.assertIn("attendance-dev-athulya-schedule-sync", backend)
        self.assertIn("serviceConfig.environmentVariables.BACKEND_SOURCE_SHA256", backend)
        self.assertIn("serviceConfig.allTrafficOnLatestRevision == true", backend)
        infra = (ROOT / "infra/gcp/main.tf").read_text()
        self.assertEqual(infra.count("BACKEND_SOURCE_SHA256"), 2)
        self.assertLess(backend.index("Plan and apply only backend services"), backend.index("Verify both backend functions use the released source"))


    def test_targeted_dev_backend_migrates_addresses_without_frontend_changes(self):
        backend = (ROOT / ".github/workflows/deploy-dev-backend.yml").read_text()
        self.assertLess(backend.index("verify_dev_gcp_environment.py"), backend.index("migrate_frontend_state_addresses.sh"))
        self.assertLess(backend.index("migrate_frontend_state_addresses.sh"), backend.index("Plan and apply only backend services"))
        self.assertIn("Backend releases must never update, create or delete a legacy frontend", backend)
        script = (ROOT / "infra/scripts/migrate_frontend_state_addresses.sh").read_text()
        self.assertIn("state mv -lock-timeout=10m", script)
        self.assertNotIn("terraform -chdir=infra/gcp apply", script)

    def test_ordered_frontend_retirement_is_exact_and_resumable(self):
        from verify_frontend_retirement_plan import verify
        script = (ROOT / "infra/scripts/retire_dev_frontend.sh").read_text()
        order = script.split("<<'ORDER'\n", 1)[1].split("\nORDER", 1)[0].splitlines()
        from verify_plan_resources import FRONTEND_ADDRESSES
        self.assertEqual({line.split("|")[0] for line in order}, FRONTEND_ADDRESSES)
        self.assertEqual(len(order), len(FRONTEND_ADDRESSES))
        self.assertLess(script.index("google_compute_global_forwarding_rule.frontend_https|"), script.index("google_compute_target_https_proxy.frontend|"))
        self.assertLess(script.index("google_compute_target_https_proxy.frontend|"), script.index("google_compute_url_map.frontend|"))
        self.assertLess(script.index("google_compute_url_map.frontend|"), script.index("google_compute_backend_service.frontend|"))
        self.assertLess(script.index("google_compute_backend_service.frontend|"), script.index("google_compute_region_network_endpoint_group.frontend|"))
        self.assertLess(script.index("google_compute_region_network_endpoint_group.frontend|"), script.index("google_cloud_run_v2_service.frontend|"))
        self.assertIn("Already absent:", script)
        address = "google_compute_target_https_proxy.frontend[0]"
        deletion = {"address": address, "change": {"actions": ["delete"], "before": {"name": "attendance-dev-frontend-https-proxy", "project": "dev-project"}}}
        self.assertTrue(verify({"resource_changes": [deletion]}, address, "https-proxy", "dev-project"))
        with self.assertRaises(ValueError):
            verify({"resource_changes": [deletion, {"address": "google_cloud_run_v2_service.api", "change": {"actions": ["delete"]}}]}, address, "https-proxy", "dev-project")
        with self.assertRaises(ValueError):
            verify({"resource_changes": [deletion]}, address, "https-proxy", "prod-project")
        for workflow in ("deploy-dev-infra.yml", "deploy-dev-cloud.yml"):
            source = (ROOT / ".github/workflows" / workflow).read_text()
            self.assertLess(source.index("prepare_frontend_removal.sh"), source.index("retire_dev_frontend.sh"))

    def test_dev_vercel_rewrites_and_smoke_checks(self):
        from unittest.mock import patch
        from verify_vercel_frontend import verify
        workflow = (ROOT / ".github/workflows/deploy-dev-frontend.yml").read_text()
        self.assertIn('"destination":"/index.html"', workflow)
        self.assertLess(workflow.index('"source":"/api/:path*"'), workflow.index('"destination":"/index.html"'))
        self.assertIn("Verify preview deep links and API before approval", workflow)
        self.assertIn("Verify public Dev deep links and API after promotion", workflow)
        self.assertIn("for host in dev.calls.elvoryx.in athulya.elvoryx.in; do", workflow)
        self.assertIn('.gitBranch == "dev"', workflow)
        def response(url, bypass=None):
            if url.endswith("/api/auth/me"):
                return 401, {"Content-Type": "application/json"}, b'{"error":"Sign-in required."}'
            if url.endswith(".js"):
                return 404, {}, b"not found"
            return 200, {"x-vercel-id": "test"}, b'<script src="/assets/index.js"></script>'
        with patch("verify_vercel_frontend.fetch", side_effect=response) as fetch:
            verify("dev", dev_host_scope="public")
            self.assertEqual({call.args[0].split("/")[2] for call in fetch.call_args_list},
                             {"dev.calls.elvoryx.in", "athulya.elvoryx.in"})
            self.assertTrue(all(call.args[1] is None for call in fetch.call_args_list))
            self.assertTrue(any(call.args[0].endswith("/attendance") for call in fetch.call_args_list))
        def broken(url, bypass=None):
            if url.endswith("/attendance"):
                return 404, {}, b"not found"
            return response(url, bypass)
        with patch("verify_vercel_frontend.fetch", side_effect=broken):
            with self.assertRaisesRegex(ValueError, "SPA route verification failed"):
                verify("dev", dev_host_scope="public")

    def test_frontend_is_vercel_only_by_default(self):
        terraform = (ROOT / "infra/gcp/main.tf").read_text()
        self.assertIn('count               = var.frontend_removal_stage ? 1 : 0', terraform)
        self.assertFalse((ROOT / ".github/workflows/deploy-dev-frontend-cloud.yml").exists())
        full = (ROOT / ".github/workflows/deploy-dev-cloud.yml").read_text()
        self.assertNotIn('docker build -t "$FRONTEND_IMAGE"', full)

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
