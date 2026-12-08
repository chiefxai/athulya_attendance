-- Notification hints only; no automatic job processing in database triggers.
CREATE OR REPLACE FUNCTION attendance_notify_native_job_lease() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status IN ('queued','running') THEN
      PERFORM pg_notify('attendance_native_outbox','');
    END IF;
  ELSIF OLD.status IS DISTINCT FROM NEW.status OR OLD.lease_until IS DISTINCT FROM NEW.lease_until
     OR OLD.dispatch_lease_until IS DISTINCT FROM NEW.dispatch_lease_until
     OR OLD.dispatch_owner IS DISTINCT FROM NEW.dispatch_owner
     OR OLD.native_wait_provider IS DISTINCT FROM NEW.native_wait_provider
     OR OLD.run_at IS DISTINCT FROM NEW.run_at THEN
    PERFORM pg_notify('attendance_native_outbox','');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_job_lease_notify ON attendance_jobs;
CREATE TRIGGER attendance_native_job_lease_notify
 AFTER INSERT OR UPDATE OF status,lease_until,dispatch_lease_until,dispatch_owner,native_wait_provider,run_at
 ON attendance_jobs FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_job_lease();

CREATE OR REPLACE FUNCTION attendance_notify_native_slot_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('attendance_native_outbox','');
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS attendance_native_slot_release_notify ON outbound_call_slots;
CREATE TRIGGER attendance_native_slot_release_notify AFTER DELETE ON outbound_call_slots
 FOR EACH ROW EXECUTE FUNCTION attendance_notify_native_slot_release();
