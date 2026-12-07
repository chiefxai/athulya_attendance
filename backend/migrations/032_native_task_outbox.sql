-- Additive migration. Legacy schedulers remain unchanged unless the
-- native-task transaction flag is set by a future opt-in deployment.
CREATE TABLE IF NOT EXISTS attendance_native_task_outbox (
  job_id UUID PRIMARY KEY REFERENCES attendance_jobs(id) ON DELETE CASCADE,
  generation UUID NOT NULL DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL,
  run_at TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','publishing','published')),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_until TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  published_at TIMESTAMPTZ,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS attendance_native_task_ready_idx
 ON attendance_native_task_outbox(state, available_at, run_at);
CREATE OR REPLACE FUNCTION attendance_native_task_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('attendance.native_tasks', true) IS DISTINCT FROM 'on' THEN RETURN NEW; END IF;
  IF NEW.status = 'queued' THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.status = NEW.status AND OLD.run_at = NEW.run_at THEN RETURN NEW; END IF;
    END IF;
    INSERT INTO attendance_native_task_outbox(job_id,job_type,run_at)
      VALUES(NEW.id,NEW.job_type,NEW.run_at)
    ON CONFLICT(job_id) DO UPDATE SET generation=gen_random_uuid(),job_type=EXCLUDED.job_type,
      run_at=EXCLUDED.run_at,state='pending',available_at=NOW(),lease_until=NULL,
      attempts=0,published_at=NULL,last_error=NULL;
  ELSIF NEW.status IN ('done','dead') THEN
    DELETE FROM attendance_native_task_outbox WHERE job_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_task_intent_trigger ON attendance_jobs;
CREATE TRIGGER attendance_native_task_intent_trigger AFTER INSERT OR UPDATE OF status,run_at
 ON attendance_jobs FOR EACH ROW EXECUTE FUNCTION attendance_native_task_intent();
