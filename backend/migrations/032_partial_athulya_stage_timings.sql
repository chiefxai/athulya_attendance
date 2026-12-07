-- Missing caregiver stages are not scheduled, not missed, and not fabricated.
ALTER TABLE attendance_sessions ALTER COLUMN scheduled_start_at DROP NOT NULL;
ALTER TABLE attendance_sessions ALTER COLUMN scheduled_end_at DROP NOT NULL;
ALTER TABLE attendance_stage_tasks ALTER COLUMN scheduled_at DROP NOT NULL;
ALTER TABLE attendance_sessions DROP CONSTRAINT IF EXISTS attendance_sessions_check_in_status_check;
ALTER TABLE attendance_sessions ADD CONSTRAINT attendance_sessions_check_in_status_check CHECK (check_in_status IN ('scheduled','calling','processing','retry','follow_up','escalated','unresolved','confirmed','missed','not_answered','review','not_assigned'));
ALTER TABLE attendance_sessions DROP CONSTRAINT IF EXISTS attendance_sessions_check_out_status_check;
ALTER TABLE attendance_sessions ADD CONSTRAINT attendance_sessions_check_out_status_check CHECK (check_out_status IN ('scheduled','calling','processing','retry','follow_up','escalated','unresolved','confirmed','missed','not_answered','review','not_assigned'));
ALTER TABLE attendance_stage_tasks DROP CONSTRAINT IF EXISTS attendance_stage_tasks_status_check;
ALTER TABLE attendance_stage_tasks ADD CONSTRAINT attendance_stage_tasks_status_check CHECK (status IN ('scheduled','calling','processing','retry','follow_up','escalated','unresolved','confirmed','missed','not_answered','review','not_assigned'));
ALTER TABLE athulya_schedule_caregivers
 ADD COLUMN IF NOT EXISTS caregiver_schedule_id TEXT,
 ADD COLUMN IF NOT EXISTS raw_start_time TEXT,
 ADD COLUMN IF NOT EXISTS raw_end_time TEXT,
 ADD COLUMN IF NOT EXISTS effective_start_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS effective_end_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS timing_source TEXT,
 ADD COLUMN IF NOT EXISTS timing_reason TEXT,
 ADD COLUMN IF NOT EXISTS start_reason TEXT,
 ADD COLUMN IF NOT EXISTS end_reason TEXT;

ALTER TABLE attendance_stage_tasks ADD COLUMN IF NOT EXISTS dispatch_generation INTEGER NOT NULL DEFAULT 0;
