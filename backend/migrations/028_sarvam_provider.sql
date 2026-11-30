ALTER TABLE attendance_call_attempts ALTER COLUMN provider SET DEFAULT 'sarvam';
ALTER TABLE attendance_sessions ALTER COLUMN call_provider SET DEFAULT 'sarvam';
ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS sarvam_webhook_token_hash TEXT;
ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS target_phone_e164 TEXT;
ALTER TABLE attendance_call_attempts ADD COLUMN IF NOT EXISTS sarvam_agent_variables JSONB;
CREATE INDEX IF NOT EXISTS attendance_call_attempts_sarvam_context_idx
  ON attendance_call_attempts(target_phone_e164, updated_at DESC)
  WHERE status IN ('placing','starting') AND target_phone_e164 IS NOT NULL;
