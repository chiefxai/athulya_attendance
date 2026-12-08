-- Event hints for the Dev listener. No job is created by these triggers.
-- The listener repairs missing verification intents transactionally on wakeup.
CREATE OR REPLACE FUNCTION attendance_notify_native_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.provider='sarvam' AND NEW.ended_at IS NULL
     AND (NEW.provider_call_id IS NOT NULL OR NEW.status IN ('starting','ringing')) THEN
    PERFORM pg_notify('attendance_native_outbox','');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_verification_notify ON attendance_call_attempts;
CREATE TRIGGER attendance_native_verification_notify
 AFTER INSERT OR UPDATE OF provider,provider_call_id,status,ended_at ON attendance_call_attempts
 FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_verification();

CREATE OR REPLACE FUNCTION attendance_notify_native_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('attendance_native_outbox','');
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_slot_notify ON outbound_call_slots;
CREATE TRIGGER attendance_native_slot_notify AFTER INSERT ON outbound_call_slots
 FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_slot();
