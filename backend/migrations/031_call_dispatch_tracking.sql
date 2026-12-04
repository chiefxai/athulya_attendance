-- PostgreSQL job completion and Cloud Tasks execution are separate events.
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS dispatch_state TEXT
  CHECK (dispatch_state IN ('pending','consumed','legacy_unverified','cancelled'));
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS dispatch_started_at TIMESTAMPTZ;
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS dispatch_finished_at TIMESTAMPTZ;
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS dispatch_owner TEXT;
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS dispatch_lease_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS attendance_jobs_pending_dispatch_idx
  ON attendance_jobs ((payload->>'sessionId'),(payload->>'stage'))
  WHERE job_type='place_call' AND dispatch_state IN ('pending','legacy_unverified');

-- Old done jobs lacking a matching executed attempt may be present in Cloud
-- Tasks, expired, deleted or never dispatched. Do not infer a provider outcome
-- or replay them. An operator must reconcile them against the paused queue.
UPDATE attendance_jobs j SET dispatch_state='legacy_unverified'
WHERE j.job_type='place_call' AND j.status='done' AND j.dispatch_state IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM attendance_call_attempts a
    WHERE a.session_id::text=j.payload->>'sessionId'
      AND a.stage=j.payload->>'stage'
      AND a.attempt_number::text=j.payload->>'attemptNumber'
      AND a.call_target_role=COALESCE(j.payload->>'callTargetRole','employee')
      AND (a.provider_call_id IS NOT NULL OR a.status NOT IN ('scheduled','placing'))
  );

-- Only one newly dispatched task may be awaiting execution per stage.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_jobs_one_pending_dispatch_idx
  ON attendance_jobs ((payload->>'sessionId'),(payload->>'stage'))
  WHERE job_type='place_call' AND dispatch_state='pending';
