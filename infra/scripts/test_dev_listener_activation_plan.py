import base64
import copy
import hashlib
import json
import unittest

from verify_dev_listener_activation_plan import check_listener_activation_plan, expected_policy_scripts, ROOT, VM, POLICY_ADDRESS, PROJECT, REGION

IMAGE = "asia-south1-docker.pkg.dev/chief-voice-515315/attendance-dev-images/attendance-api@sha256:" + "a"*64

def fixture():
    template = (ROOT/"infra/gcp/native-outbox-vm.sh.tftpl").read_text()
    config = {"enabled":False, "image":"", "env":{"ENVIRONMENT":"dev","GOOGLE_CLOUD_PROJECT":PROJECT}}
    def script(value):
        return template.replace("${config_b64}",base64.b64encode(json.dumps(value).encode()).decode())
    def vm(value):
        return {"name":"attendance-dev-postgres","zone":REGION+"-a","deletion_protection":True,
                "labels":{"attendance-outbox":"dev-postgres"},"metadata":{"enable-osconfig":"TRUE",
                "attendance-outbox-script":base64.b64encode(script(value).encode()).decode()}}
    def policy(value):
        digest=hashlib.sha256(script(value).encode()).hexdigest()
        scripts=expected_policy_scripts(digest,value["enabled"])
        resource={"id":"supervised-listener","exec":[{"validate":[{"script":scripts["validate"]+"\n","interpreter":"SHELL"}],"enforce":[{"script":scripts["enforce"],"interpreter":"SHELL"}]}]}
        resources=[resource]
        if value["enabled"]:
            resources.insert(0,{"id":"docker-runtime","pkg":[{"desired_state":"INSTALLED","apt":[{"name":"docker.io"}]}]})
        return {"name":"attendance-dev-outbox-listener","project":PROJECT,"location":REGION+"-a","deletion_policy":"PREVENT",
                "instance_filter":[{"all":False,"inclusion_labels":[{"labels":{"attendance-outbox":"dev-postgres"}}]}],
                "os_policies":[{"id":"native-outbox-listener","mode":"ENFORCEMENT","resource_groups":[{"resources":resources}]}]}
    new={**config,"enabled":True,"image":IMAGE}
    return {"resource_changes":[{"address":addr,"change":{"actions":["update"],"before":a,"after":b}}
        for addr,a,b in [(VM,vm(config),vm(new)),(POLICY_ADDRESS,policy(config),policy(new))]]}

class ListenerActivationTests(unittest.TestCase):
    def test_exact_activation(self):
        self.assertEqual(len(check_listener_activation_plan(fixture(),PROJECT,IMAGE)),2)
    def test_provider_optional_fields_and_trailing_newline(self):
        p=fixture()
        old=p["resource_changes"][1]["change"]["before"]["os_policies"][0]["resource_groups"][0]["resources"][0]
        new=p["resource_changes"][1]["change"]["after"]["os_policies"][0]["resource_groups"][0]["resources"][1]
        old["pkg"]=[]
        new["pkg"]=None
        old["exec"][0]["validate"][0]["args"]=[]
        new["exec"][0]["validate"][0]["args"]=None
        new["exec"][0]["validate"][0]["script"]=new["exec"][0]["validate"][0]["script"].strip()
        self.assertEqual(len(check_listener_activation_plan(p,PROJECT,IMAGE)),2)
        new["exec"][0]["validate"][0]["args"]=["unexpected"]
        with self.assertRaisesRegex(ValueError,"non-script"):
            check_listener_activation_plan(p,PROJECT,IMAGE)
    def test_rejects_unrelated_changes(self):
        for edit in ("label","package","image","unknown","queue","replace","policy_script"):
            p=fixture()
            vm,policy=[r["change"] for r in p["resource_changes"]]
            if edit=="label": vm["after"]["labels"]["extra"]="bad"
            elif edit=="package": policy["after"]["os_policies"][0]["resource_groups"][0]["resources"][0]["pkg"][0]["apt"][0]["name"]="unreviewed"
            elif edit=="image": vm["after"]["metadata"]["attendance-outbox-script"]="bad"
            elif edit=="unknown": vm["after_unknown"]={"machine_type":True}
            elif edit=="queue": p["resource_changes"].append({"address":"google_cloud_tasks_queue.sarvam_call_dispatch","change":{"actions":["update"]}})
            elif edit=="replace": vm["actions"]=["delete","create"]
            elif edit=="policy_script": policy["after"]["os_policies"][0]["resource_groups"][0]["resources"][1]["exec"][0]["enforce"][0]["script"]="unreviewed"
            with self.subTest(edit=edit),self.assertRaises(ValueError):
                check_listener_activation_plan(p,PROJECT,IMAGE)
    def test_activation_requires_manual_review(self):
        workflow=(ROOT/".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn('if [[ "$phase" == listener-activate && "$operation" == apply ]]',workflow)
        self.assertIn('[[ "$EVENT" == workflow_dispatch && "$confirmed" == true ]]',workflow)
        self.assertIn("environment: dev-approval",workflow)
        self.assertIn('test "$token" = "$REVIEW"',workflow)
        self.assertIn("Verify listener policy rollout without resuming delivery",workflow)
        self.assertIn('if [[ "$PHASE" == listener-prepare || "$PHASE" == listener-activate ]]',workflow)
        self.assertIn('test "$api" = "$expected_tag"',workflow)
        settings=json.loads((ROOT/"infra/environments/dev/native-listener-settings.json").read_text())
        release=json.loads((ROOT/"infra/environments/dev/native-listener-release.json").read_text())
        self.assertTrue(settings["dev_outbox_listener_enabled"])
        self.assertEqual(settings["dev_outbox_listener_image"],release["image_digest"])
        request=json.loads((ROOT/"infra/environments/dev/native-cutover-request.json").read_text())
        self.assertEqual(request["operation"],"plan")
        self.assertFalse(request["cutover_confirmed"])
