-- Native capacity waiting is independent from the retry budget and task delivery.
ALTER TABLE attendance_jobs ADD COLUMN IF NOT EXISTS native_wait_provider TEXT;
CREATE INDEX IF NOT EXISTS attendance_jobs_native_wait_idx
 ON attendance_jobs(native_wait_provider,run_at,created_at) WHERE native_wait_provider IS NOT NULL AND status='queued';

CREATE OR REPLACE FUNCTION attendance_native_task_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('attendance.native_tasks', true) IS DISTINCT FROM 'on' THEN
    -- A confirmed slot release may wake a parked job inside a repository transaction.
    IF TG_OP <> 'UPDATE' THEN RETURN NEW; END IF;
    IF OLD.native_wait_provider IS NULL THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status='queued' AND NEW.native_wait_provider IS NULL THEN
    IF TG_OP='UPDATE' THEN
      IF OLD.status=NEW.status AND OLD.run_at=NEW.run_at
         AND OLD.native_wait_provider IS NOT DISTINCT FROM NEW.native_wait_provider THEN RETURN NEW; END IF;
    END IF;
    INSERT INTO attendance_native_task_outbox(job_id,job_type,run_at)
      VALUES(NEW.id,NEW.job_type,NEW.run_at)
    ON CONFLICT(job_id) DO UPDATE SET generation=gen_random_uuid(),job_type=EXCLUDED.job_type,
      run_at=EXCLUDED.run_at,state='pending',available_at=NOW(),lease_until=NULL,
      attempts=0,published_at=NULL,last_error=NULL;
  ELSIF NEW.status IN ('done','dead') OR NEW.native_wait_provider IS NOT NULL THEN
    DELETE FROM attendance_native_task_outbox WHERE job_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_task_intent_trigger ON attendance_jobs;
CREATE TRIGGER attendance_native_task_intent_trigger AFTER INSERT OR UPDATE OF status,run_at,native_wait_provider
 ON attendance_jobs FOR EACH ROW EXECUTE FUNCTION attendance_native_task_intent();

-- A separate advisory lock serializes parking with release notification. Parking
-- reads slot counts without taking row locks; wakeup skips locked job rows.
CREATE OR REPLACE FUNCTION attendance_wake_native_call() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('attendance-native-capacity:' || OLD.provider_key,0));
  UPDATE attendance_jobs SET native_wait_provider=NULL,run_at=NOW(),updated_at=NOW()
  WHERE id=(SELECT id FROM attendance_jobs WHERE status='queued' AND native_wait_provider=OLD.provider_key
    ORDER BY run_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1);
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS attendance_wake_native_call_trigger ON outbound_call_slots;
CREATE TRIGGER attendance_wake_native_call_trigger AFTER DELETE ON outbound_call_slots
 FOR EACH ROW EXECUTE FUNCTION attendance_wake_native_call();
