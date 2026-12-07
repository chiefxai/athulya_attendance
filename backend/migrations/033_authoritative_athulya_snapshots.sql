ALTER TABLE athulya_schedules ADD COLUMN IF NOT EXISTS source_present BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE IF NOT EXISTS athulya_snapshot_watermarks (
  organization_id TEXT PRIMARY KEY,
  observed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS athulya_schedules_present_date_idx
  ON athulya_schedules (organization_id,schedule_date) WHERE source_present;
