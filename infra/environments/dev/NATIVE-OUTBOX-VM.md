# Dev native outbox VM deployment (opt-in; not yet approved)

The listener is a publisher only: it cannot execute calls. Cloud Run remains at
zero minimum instances. VM Manager maintains the systemd configuration; its
periodic OS compliance check does not query attendance jobs or invoke Cloud Run.

## Controlled rollout

- Keep all queues and worker schedulers paused and retain the PR #116 activation
  hold. Confirm current job/task identities, backup, and migration 036.
- Review the existing VM's OS Config agent, API permissions, private Google
  access/NAT, available memory/disk and exact image digest. Docker installation
  is a new package/network change on the database host; review and test it
  separately. The policy does not run the PostgreSQL startup script or restart
  PostgreSQL/Redis. Do not accept VM replacement, stop or disk changes.
- Use a new guarded Terraform review for this scope, not the existing scheduler
  enable workflow. With native Dev tfvars, set
  `dev_outbox_listener_managed=true`, `dev_outbox_listener_enabled=false`.
  Review only the exact VM label/metadata update, OS Config API/assignment,
  repository reader, two secret accessors, three queue enqueuer grants and
  worker service account attachment. No database restart or queue activation.
  Use the dedicated listener-prepare plan guard.
- Inspect compliance of the disabled policy. Build/test an immutable Dev
  backend image from the reviewed commit. A separate plan can set
  `dev_outbox_listener_enabled=true` and the exact digest in
  `dev_outbox_listener_image`. The policy installs Docker if needed and
  supervises a bounded, non-root publisher. This does not resume any queues.
- Verify the systemd service, notification trigger, startup/reconnect catch-up,
  publication deadlines, process restart and absence of idle job polling in
  a controlled Dev test. Credentials are retrieved at runtime using the VM
  service account; Terraform stores only secret identifiers. Host root and
  Docker administrators remain trusted. Review the additional VM IAM exposure
  before activation.
- To stop the publisher, set enabled=false while leaving managed=true and apply
  a reviewed plan. Confirm the policy is compliant and service stopped/disabled.
  The assignment has deletion protection because deleting the policy alone
  does not remove a previously installed service.

Do not remove the scheduler activation hold until missing/exhausted delivery,
capacity recovery, stale calls and due follow-up recovery are implemented and
validated. The Terraform workflow must also persist these opt-in settings
before any live use. This change is deliberately disabled by default.

## Guarded preparation plan

The repository now tracks the three listener settings in `native-listener-settings.json`.
Ordinary Dev backend deployments and the native cutover workflow read that file.
The `listener-prepare` phase constructs a prospective managed-but-disabled configuration;
it checks paused queues/schedulers and the exact existing VM, and allows only scoped
metadata, OS policy and IAM changes. The push-triggered request remains plan-only. Manual apply requires explicit readiness confirmation, a fresh matching review token, and the protected Dev approval environment. The plan token is not authorization to start the listener. No secret changes or queue activation.

Before implementing a protected apply: inspect the actual plan, verify OS Config
agent and API, database/VM capacity, backup, migration 040 and fresh IAM evidence;
confirm job/task identities again (past snapshots are insufficient). The managed flag now records the intended disabled configuration in Git; the enabled flag remains false. Routine backend plans that would modify the database VM are blocked until preparation has been applied. Test the listener against a disposable PostgreSQL and Cloud Tasks
fixture, including expired running delivery races, ambiguous call reservation handling,
notification loss, and shutdown/reconnect. Existing active dispatch can race lease
recovery; do not enable queues until the native claim path and listener use a consistent
fence. Confirm slot release for definitively rejected placement, and operator handling
of ambiguous placement. The scheduler enable hold remains in force.

## Protected disabled preparation apply

1. Review the new `listener-prepare` plan from the current code. Old plan tokens are invalid after workflow, code, input or state changes.
2. Confirm fresh database backup, no running jobs or slots, no ambiguous active calls, paused queues and schedulers, VM readiness, and effective ingress isolation. This is operator evidence, not inferred from passing CI.
3. Manually dispatch `Dev native GCP cutover` on `dev`, phase `listener-prepare`, operation `apply`, supply the fresh review token and set `cutover_confirmed=true` only if the prerequisites are actually met. Approve the protected `dev-approval` environment. The workflow rechecks state, paused queues and the guarded plan and applies only the saved plan. Nonempty paused call queues are allowed; no tasks are purged.
4. Confirm VM Manager policy compliance and that the service is stopped/disabled on the host. No Docker package installation or listener startup is intended by this phase. A separate activation phase remains required.

If the workflow fails after applying, inspect actual Terraform state and guest policy before retrying. Do not roll back by deleting the OS policy or VM. Do not resume delivery merely because preparation succeeded. If a call deadline approaches before activation is validated, separately review restoring the previously working delivery mode with the listener still disabled.

## IAM role bootstrap after a partial apply

If the deployment account receives iam.roles.create denied, do not grant it Role Admin. Inspect actual state and the VM; do not repeat an obsolete review token. An authorized GCP administrator must create only the exact role below if it does not already exist:

```bash
gcloud iam roles create attendanceDevOutboxDeliveryReader \
  --project=chief-voice-515315 \
  --title='Attendance Dev outbox delivery reader' \
  --permissions=cloudtasks.tasks.get \
  --stage=GA
```

Inspect any pre-existing role before proceeding. Do not overwrite, expand or delete a conflicting role. The Dev-only import block adopts this role in the guarded plan; CI is prohibited from creating or changing it. The plan must explicitly report the exact import and no modifications to the role. Queue-scoped grants remain Terraform-managed. The checked-in request remains plan-only, and an administrator must manually dispatch a fresh listener-prepare plan after bootstrapping the role. Refresh administrator fence evidence and recheck paused queues before approved apply. Verify live state after a failed apply; already-created resources are retained, never purged or recreated blindly.

## Listener activation preview

The prepared disabled VM policy is compliant. The pinned release manifest `native-listener-release.json` records the tested backend image, database regression run and deployment run. The `listener-activate` phase is deliberately plan-only. It checks the current backend image tag against the manifest and the registry digest, keeps all queues and schedulers paused, and allows only updates to the existing VM metadata script and existing OS policy (adding `docker.io` and enabling the exact pinned listener). It rejects IAM, scheduler, queue, VM replacement, and other changes. The shared settings remain disabled, so routine deployments do not activate anything. A separate reviewed change is required to persist enabled settings and permit approved apply; do not reuse this preview token after that change. Before actual activation confirm VM network/apt access, Docker networking impact, fresh backup, zero active work, and actual scheduled call deadlines. Preserve queued tasks. Recheck policy, container and DB listener health before any delivery activation.

## Protected listener activation apply

The activation preview succeeded and the operator reported a compliant disabled guest, 3.3 GiB available memory, 26 GB free disk, an apt simulation with no package upgrades or removals, and successful HTTPS connectivity to Artifact Registry, Secret Manager, Cloud Tasks and the Debian mirror. The package simulation includes 30 new packages including Docker, containerd and needrestart; this is not proof that service restarts or Docker firewall changes cannot occur. Use a controlled maintenance window and verified backup. Check actual queue deadlines and database idle state again. Endpoint root HTTP responses prove connectivity only, not application authorization.

The checked-in desired state now records enabled=true and the exact tested release digest. The automatically dispatched request is still plan-only. Routine backend deployments reject VM and listener resource changes, so any such deployment before successful activation fails closed rather than enabling or reverting the listener. Do not run a legacy/full infrastructure apply. The `listener-activate` apply is allowed only through manual workflow_dispatch with explicit confirmation, a freshly reviewed token, dev-approval, revalidated backend digest, paused queues/schedulers, a completed prepared policy rollout and the existing IAM fence checks. The plan guard permits exactly the two non-destructive updates. The token from the previous preview is obsolete. Use a current administrator evidence document and an authorized time-limited OS policy update grant. The workflow verifies rollout success and that delivery is still paused; guest revision compliance and actual running container health are separate checks.

After apply verify the current policy revision and compliance, PostgreSQL and Redis health, Docker network effects, listener startup log, successful DB LISTEN registration and no unexpected task generation changes. Do not resume the queues until controlled validation and explicit approval. If activation fails or the VM is unhealthy, keep delivery paused and inspect actual state. Do not delete the VM or OS policy; use a separately reviewed disable/rollback change. If scheduled calls approach, make a separate operational decision to restore known-good delivery safely instead of waiting indefinitely.

## Controlled queue resumption

The listener was deployed successfully in workflow 48138424933. The operator reported current compliance, active PostgreSQL/Redis/Docker/listener, zero listener restarts, idle PostgreSQL listener connection, 0.01% CPU and 36.79 MiB container memory. Eight queued call jobs match eight published task identities. One extra task belongs to a done/cancelled job with no outbox generation; the native worker returns 204 without executing obsolete generations. Keep that task; do not purge it.

Use the registered `deploy-dev-native.yml` workflow with phase=queues-resume and operation=plan. A pushed request may only plan; apply requires manual dispatch, matching review_token, cutover_confirmed=true and the existing approval. Verify inventory and refresh administrator fence evidence before apply. The separate workflow was not dispatchable because it did not exist on the default branch. The existing dev-approval environment protects live delivery. The operator must independently recheck the database/outbox, guest process, backup, absence of active calls/slots, and block manual imports/retries. The workflow binds the review token to the exact commit, current OS policy revision and compliance, backend release/revisions and undispatched future task inventory. It resumes only verify, jobs, calls in that order and checks all four schedulers remain paused. Cloud Tasks pause/resume is a runtime operation, not a Terraform queue replacement. If it fails partially, inspect actual queue states immediately, do not blindly retry; a separate controlled pause may be needed and cannot undo calls already started. If the earliest scheduled time passes, review overdue work separately. The scheduler enable hold remains in place until a separately reviewed change.

## Athulya automatic business synchronization

Queue activation workflow 48143965325 succeeded; all three queues RUNNING and four schedulers PAUSED. This does not establish a successful live provider call. The next protected phase, sync-enable, permits only updating the existing Athulya scheduler paused flag. It preserves the Terraform schedule 0 */12 * * * in Asia/Kolkata (midnight and noon IST), HTTP target, OIDC, and retry settings. Native retention, legacy import and native reconciliation remain paused. Shared Dev desired settings now persist sync=true and maintenance/retention=false; normal backend deployments target backend resources only. Plan automatically; apply manually with fresh fence evidence, exact review token and dev-approval after verifying listener and queue health. No forced manual sync or call is part of this phase. The scheduler may run according to Cloud Scheduler semantics once enabled; authorize live sync effects before approval. End-to-end call delivery still requires separate observation and any remaining recovery edge cases must be audited. No QA or production changes.
