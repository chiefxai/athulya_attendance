-- Additive: notifications are hints, and the listener is disabled by default.
-- Ignore malformed or absent historic callback timestamps rather than
-- preventing valid jobs from being recovered.
CREATE OR REPLACE FUNCTION attendance_native_followup_time(value TEXT) RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF value IS NULL OR value = '' THEN RETURN NULL; END IF;
  RETURN value::timestamptz;
EXCEPTION WHEN data_exception THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION attendance_notify_native_followup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('attendance_native_outbox','');
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_followup_notify ON attendance_stage_tasks;
CREATE TRIGGER attendance_native_followup_notify
 AFTER INSERT OR UPDATE OF status,active_context,dispatch_generation ON attendance_stage_tasks
 FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_followup();

-- A terminal attempt may unblock a previously ineligible follow-up.
DROP TRIGGER IF EXISTS attendance_native_followup_attempt_notify ON attendance_call_attempts;
CREATE TRIGGER attendance_native_followup_attempt_notify
 AFTER UPDATE OF status,ended_at ON attendance_call_attempts
 FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.ended_at IS DISTINCT FROM NEW.ended_at)
 EXECUTE FUNCTION attendance_notify_native_followup();
