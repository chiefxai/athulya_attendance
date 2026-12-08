"""Plan-only guard for starting the already-prepared Dev listener.

Only the metadata script and the matching OS policy update may change.
Never output Terraform values or decoded configuration.
"""
import base64
import copy
import hashlib
import json
import re
import textwrap
from pathlib import Path

from verify_dev_listener_plan import PROJECT, REGION, VM, POLICY, require, vm_update

ROOT = Path(__file__).resolve().parents[2]
POLICY_ADDRESS = POLICY + "[0]"
VM_COMPUTED = {"label_fingerprint", "metadata_fingerprint", "terraform_labels", "effective_labels"}
POLICY_COMPUTED = {"revision_id", "revision_create_time", "rollout_state", "uid", "reconciling", "baseline", "etag", "deleted"}

def unknown(value):
    if isinstance(value, dict):
        return any(unknown(v) for v in value.values())
    if isinstance(value, list):
        return any(unknown(v) for v in value)
    return value is True

def script_config(values):
    try:
        script = base64.b64decode(values["metadata"]["attendance-outbox-script"], validate=True).decode()
        match = re.search(r"printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d > /etc/attendance-outbox/config.json.new", script)
        if match is None:
            raise ValueError
        config = json.loads(base64.b64decode(match.group(1), validate=True))
        template = (ROOT / "infra/gcp/native-outbox-vm.sh.tftpl").read_text()
        require(script == template.replace("${config_b64}", match.group(1)), "Unexpected listener script body")
        return script, config
    except (KeyError, TypeError, ValueError, UnicodeError):
        raise ValueError("Listener script/configuration does not match reviewed template") from None

def expected_policy_scripts(digest, enabled):
    """Render the two actual HCL heredocs, not a synthetic JSON replacement."""
    source = (ROOT / "infra/gcp/native-outbox-listener.tf").read_text()
    result = {}
    for name in ("validate", "enforce"):
        match = re.search(r"(?m)^\s*" + name + r"\s*\{\s*interpreter\s*=\s*\"SHELL\"\s*script\s*=\s*<<-EOT\n([\s\S]*?)^[ \t]*EOT[ \t]*$", source)
        require(match is not None, "Missing reviewed OS policy " + name + " template")
        script = textwrap.dedent(match.group(1))
        script = script.replace("${sha256(local.dev_outbox_listener_script)}", digest)
        script = script.replace("${var.dev_outbox_listener_enabled}", str(enabled).lower())
        require("${" not in script, "Unexpected OS policy template interpolation")
        result[name] = script.strip()
    return result

def normalize_optional(value):
    # API refresh may materialize unset optional fields as empty collections
    # or empty strings while the plan uses null. Preserve all nonempty fields.
    if isinstance(value, dict):
        result = {k: normalize_optional(v) for k, v in value.items()}
        return {k: v for k, v in result.items()
                if v is not None and v != "" and v != [] and v != {}}
    if isinstance(value, list):
        return [normalize_optional(v) for v in value]
    return value

def validated_listener_shape(resource, digest, enabled):
    expected = expected_policy_scripts(digest, enabled)
    result = copy.deepcopy(resource)
    require(result.get("id") == "supervised-listener"
            and len(result.get("exec") or []) == 1, "Unexpected listener exec resource")
    exec_block = result["exec"][0]
    for name in ("validate", "enforce"):
        blocks = exec_block.get(name) or []
        require(len(blocks) == 1 and blocks[0].get("interpreter") == "SHELL",
                "Unexpected listener " + name + " interpreter")
        script = blocks[0].get("script")
        require(isinstance(script, str) and script.strip() == expected[name],
                ("Planned" if enabled else "Existing") + " listener " + name + " script differs from reviewed Terraform template")
        blocks[0]["script"] = "reviewed-script"
    return normalize_optional(result)

def check_policy(before, after, old_hash, new_hash):
    require(before.get("name") == after.get("name") == "attendance-dev-outbox-listener"
            and before.get("location") == after.get("location") == REGION + "-a"
            and before.get("project") == after.get("project") == PROJECT
            and before.get("deletion_policy") == after.get("deletion_policy") == "PREVENT",
            "Wrong prepared policy identity")
    require(before.get("instance_filter") == after.get("instance_filter"), "OS policy target changed")
    filters = after.get("instance_filter") or []
    require(len(filters) == 1 and filters[0].get("all") is False
            and filters[0].get("inclusion_labels") == [{"labels": {"attendance-outbox": "dev-postgres"}}],
            "Wrong listener target")
    require(all(before.get(k) == after.get(k) for k in before.keys() | after.keys()
                if k not in POLICY_COMPUTED | {"os_policies"}), "Unexpected OS policy property change")
    old_policies, new_policies = before.get("os_policies") or [], after.get("os_policies") or []
    require(len(old_policies) == len(new_policies) == 1, "Expected exactly one policy")
    old, new = old_policies[0], new_policies[0]
    require(old.get("id") == new.get("id") == "native-outbox-listener"
            and old.get("mode") == new.get("mode") == "ENFORCEMENT"
            and all(old.get(k) == new.get(k) for k in old.keys() | new.keys() if k != "resource_groups"),
            "Unexpected listener policy change")
    groups_old, groups_new = old.get("resource_groups") or [], new.get("resource_groups") or []
    require(len(groups_old) == len(groups_new) == 1, "Expected one policy resource group")
    g0, g1 = groups_old[0], groups_new[0]
    require(all(g0.get(k) == g1.get(k) for k in g0.keys() | g1.keys() if k != "resources"),
            "Policy inventory filter changed")
    prior, planned = g0.get("resources") or [], g1.get("resources") or []
    require(len(prior) == 1 and len(planned) == 2
            and prior[0].get("id") == "supervised-listener"
            and [r.get("id") for r in planned] == ["docker-runtime", "supervised-listener"],
            "Only Docker and the existing listener are permitted")
    docker, listener = planned
    require(not any(docker.get(k) for k in ("exec", "file", "repository"))
            and len(docker.get("pkg") or []) == 1, "Unexpected Docker policy resource")
    pkg = docker["pkg"][0]
    require(pkg.get("desired_state") == "INSTALLED" and pkg.get("apt") == [{"name": "docker.io"}]
            and not any(pkg.get(k) for k in ("deb", "rpm", "yum", "zypper", "msi", "googet")),
            "Only docker.io installation is permitted")
    # Validate both scripts independently against their exact rendered HCL.
    # Compare every remaining nonempty field, including interpreter, args,
    # files and output paths; no unexpected executable is accepted.
    old_shape = validated_listener_shape(prior[0], old_hash, False)
    new_shape = validated_listener_shape(listener, new_hash, True)
    require(old_shape == new_shape, "Unexpected listener non-script policy fields")

def check_listener_activation_plan(plan, project, image=None):
    require(project == PROJECT, "Wrong Dev activation project")
    image = image or json.loads((ROOT / "infra/environments/dev/native-listener-release.json").read_text())["image_digest"]
    require(re.fullmatch(r"asia-south1-docker\.pkg\.dev/chief-voice-515315/attendance-dev-images/attendance-api@sha256:[a-f0-9]{64}", image),
            "Invalid reviewed image")
    changes = {}
    for resource in plan.get("resource_changes", []):
        if resource.get("mode", "managed") != "managed":
            continue
        address, change = resource["address"], resource["change"]
        require(not resource.get("deposed") and change.get("importing") is None, "Unexpected deposed resource or import")
        if change["actions"] in (["no-op"], ["read"]):
            continue
        require(address in {VM, POLICY_ADDRESS} and change["actions"] == ["update"],
                "Unexpected activation resource: " + address)
        require(address not in changes, "Duplicate activation resource")
        computed = VM_COMPUTED if address == VM else POLICY_COMPUTED
        require(not unknown({k:v for k,v in (change.get("after_unknown") or {}).items() if k not in computed}),
                "Unexpected unknown activation value")
        changes[address] = change
    require(set(changes) == {VM, POLICY_ADDRESS}, "Activation must update exactly the prepared VM and policy")
    old_vm, new_vm = changes[VM]["before"], changes[VM]["after"]
    vm_update(old_vm, new_vm, ["update"], enabled=True, image=image)
    require(old_vm.get("labels") == new_vm.get("labels"), "Activation must not change VM labels")
    old_script, old_config = script_config(old_vm)
    new_script, new_config = script_config(new_vm)
    require(old_config.get("enabled") is False and old_config.get("image") == ""
            and new_config == {**old_config, "enabled": True, "image": image},
            "Only enabled flag and immutable image may change")
    old_hash = hashlib.sha256(old_script.encode()).hexdigest()
    new_hash = hashlib.sha256(new_script.encode()).hexdigest()
    check_policy(changes[POLICY_ADDRESS]["before"], changes[POLICY_ADDRESS]["after"], old_hash, new_hash)
    return sorted((address, ["update"]) for address in changes)
