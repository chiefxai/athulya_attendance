-- Durable bridge between PostgreSQL jobs and one-time EventBridge schedules.
-- Job state remains authoritative; this outbox can be replayed after AWS/API failures.
CREATE TABLE IF NOT EXISTS attendance_schedule_outbox (
  job_id UUID PRIMARY KEY REFERENCES attendance_jobs(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('upsert','delete')),
  run_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','delivered')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_until TIMESTAMPTZ,
  reconciled_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((action = 'upsert' AND run_at IS NOT NULL) OR (action = 'delete' AND run_at IS NULL))
);
CREATE INDEX IF NOT EXISTS attendance_schedule_outbox_ready_idx
  ON attendance_schedule_outbox(status, available_at, lease_until);
INSERT INTO attendance_schedule_outbox(job_id, action, run_at, status, available_at)
SELECT id, 'upsert', run_at, 'pending', NOW()
FROM attendance_jobs
WHERE status='queued' AND run_at>NOW()+INTERVAL '60 seconds'
ON CONFLICT(job_id) DO NOTHING;

ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS sarvam_interaction_id TEXT;
ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS sarvam_recording_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS sarvam_recording_last_error TEXT;
ALTER TABLE outbound_call_slots ADD COLUMN IF NOT EXISTS provider_key TEXT NOT NULL DEFAULT 'chiefvoice';
CREATE INDEX IF NOT EXISTS attendance_call_attempts_interaction_idx
  ON attendance_call_attempts(provider, sarvam_interaction_id) WHERE sarvam_interaction_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS provider_dispatch_buckets (
  provider_key TEXT PRIMARY KEY,
  available_tokens NUMERIC NOT NULL CHECK (available_tokens >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS provider_dispatch_leases (
  call_attempt_id UUID PRIMARY KEY REFERENCES attendance_call_attempts(id) ON DELETE CASCADE,
  provider_key TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS provider_dispatch_leases_active_idx
  ON provider_dispatch_leases(provider_key, expires_at);
CREATE INDEX IF NOT EXISTS attendance_transcripts_retention_idx
  ON attendance_transcripts(retention_expires_at) WHERE retention_expires_at IS NOT NULL;
