-- Additive, inert unless a separate listener is deployed. NOTIFY is a hint;
-- the committed outbox rows remain the durable publication intents.
CREATE OR REPLACE FUNCTION attendance_notify_native_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('attendance_native_outbox', '');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS attendance_native_outbox_notify_trigger ON attendance_native_task_outbox;
CREATE TRIGGER attendance_native_outbox_notify_trigger
AFTER INSERT OR UPDATE OR DELETE ON attendance_native_task_outbox
FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_outbox();
