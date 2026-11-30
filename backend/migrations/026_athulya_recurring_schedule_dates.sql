DO $$
DECLARE existing_constraint RECORD;
BEGIN
  FOR existing_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'athulya_schedules'::regclass
      AND contype = 'u'
      AND replace(pg_get_constraintdef(oid), ' ', '') =
          'UNIQUE(organization_id,athulya_schedule_id,athulya_schedule_pk)'
  LOOP
    EXECUTE format('ALTER TABLE athulya_schedules DROP CONSTRAINT %I', existing_constraint.conname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS athulya_schedules_recurring_identity_idx
  ON athulya_schedules (organization_id, athulya_schedule_id, athulya_schedule_pk, schedule_date);
