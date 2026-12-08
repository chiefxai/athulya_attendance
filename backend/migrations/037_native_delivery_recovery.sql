-- Additive and inert until the standalone Dev listener is explicitly enabled.
-- Preserve generation, publication state and all existing scheduled calls.
ALTER TABLE attendance_native_task_outbox
 ADD COLUMN IF NOT EXISTS delivery_recoveries INTEGER NOT NULL DEFAULT 0
 CHECK (delivery_recoveries >= 0);
