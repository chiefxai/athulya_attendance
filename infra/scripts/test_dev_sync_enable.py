import copy
import json
import unittest
import shutil
import subprocess
from verify_dev_native_plan import check
from verify_dev_listener_activation_plan import ROOT

PROJECT = "chief-voice-515315"
ADDRESS = "google_cloud_scheduler_job.athulya_schedule_sync"

def fixture():
    before={"name":"attendance-dev-athulya-twice-daily-sync","project":PROJECT,"region":"asia-south1","schedule":"0 */12 * * *","time_zone":"Asia/Kolkata","paused":True,"http_target":[{"uri":"https://sync.example","http_method":"POST"}]}
    return {"resource_changes":[{"address":ADDRESS,"type":"google_cloud_scheduler_job","change":{"actions":["update"],"before":before,"after":{**copy.deepcopy(before),"paused":False}}}]}

class SyncEnableTests(unittest.TestCase):
    def test_exact_sync_update(self):
        self.assertEqual(check(fixture(),"sync-enable",PROJECT),[(ADDRESS,["update"])])
    def test_reject_other_changes(self):
        for edit in ("schedule","time_zone","target","retention","replace","import","unknown","wrong_project","empty"):
            p=fixture(); r=p["resource_changes"][0]; c=r["change"]
            if edit=="schedule": c["after"]["schedule"]="* * * * *"
            elif edit=="time_zone": c["after"]["time_zone"]="UTC"
            elif edit=="target": c["after"]["http_target"][0]["uri"]="https://other.example"
            elif edit=="retention": r["address"]='google_cloud_scheduler_job.native_maintenance["retention"]'
            elif edit=="replace": c["actions"]=["delete","create"]
            elif edit=="import": c["importing"]={"id":"other"}
            elif edit=="unknown": c["after_unknown"]={"http_target":True}
            elif edit=="wrong_project": c["after"]["project"]="other"
            elif edit=="empty": p["resource_changes"]=[]
            with self.subTest(edit=edit),self.assertRaises(ValueError): check(p,"sync-enable",PROJECT)
    @unittest.skipUnless(shutil.which("jq"), "jq is required for scheduler URL verification")
    def test_scheduler_target_root_slash(self):
        script=(ROOT/"infra/scripts/check_dev_sync_readiness.sh").read_text()
        expression=script.split("target_matches:",1)[1].split(", audience_matches:",1)[0]
        uri="https://attendance-dev-athulya-schedule-sync.example.run.app"
        for target, expected in ((uri,True),(uri+"/",True),(uri+"/other",False),(uri+"//",False),(uri+"?test=1",False),(uri+".other.example",False)):
            with self.subTest(target=target):
                result=subprocess.run(["jq","--arg","uri",uri,expression],input=json.dumps({"httpTarget":{"uri":target}}),capture_output=True,text=True,check=True)
                self.assertEqual(json.loads(result.stdout),expected)

    def test_persisted_desired_state_and_approval(self):
        s=json.loads((ROOT/"infra/environments/dev/native-listener-settings.json").read_text())
        self.assertTrue(s["dev_enable_native_auto_sync"])
        self.assertFalse(s["dev_enable_native_retention"])
        self.assertFalse(s["dev_enable_native_maintenance"])
        w=(ROOT/".github/workflows/deploy-dev-native.yml").read_text()
        self.assertIn('if [[ "$phase" == sync-enable && "$operation" == apply ]]',w)
        self.assertIn("environment: dev-approval",w)
        self.assertIn('extra=(-target=google_cloud_scheduler_job.athulya_schedule_sync)',w)
        self.assertIn('check_dev_sync_readiness.sh "$PROJECT" "$REGION" ENABLED',w)
