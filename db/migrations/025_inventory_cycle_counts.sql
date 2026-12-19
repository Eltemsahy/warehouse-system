CREATE TABLE inventory.cycle_count (
  id              uuid        PRIMARY KEY,
  warehouse_id    uuid        NOT NULL,
  location_id     text        NOT NULL,
  status          text        NOT NULL DEFAULT 'COUNTING',
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  submitted_at    timestamptz,
  submitted_by    uuid,
  approved_at     timestamptz,
  approved_by     uuid,
  completed_at    timestamptz,
  rejected_at     timestamptz,
  rejected_by     uuid,
  rejection_reason text,
  stale_at        timestamptz,
  stale_by        uuid,
  version         integer     NOT NULL DEFAULT 1,
  CONSTRAINT cycle_count_location_chk CHECK (location_id ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT cycle_count_status_chk CHECK (
    status IN ('COUNTING', 'PENDING_APPROVAL', 'COMPLETED', 'APPROVED', 'REJECTED', 'STALE')
  ),
  CONSTRAINT cycle_count_version_chk CHECK (version > 0),
  CONSTRAINT cycle_count_lifecycle_chk CHECK (
    (status = 'COUNTING' AND submitted_at IS NULL AND approved_at IS NULL AND completed_at IS NULL
      AND rejected_at IS NULL AND stale_at IS NULL) OR
    (status = 'PENDING_APPROVAL' AND submitted_at IS NOT NULL AND submitted_by IS NOT NULL
      AND approved_at IS NULL AND completed_at IS NULL AND rejected_at IS NULL AND stale_at IS NULL) OR
    (status = 'COMPLETED' AND submitted_at IS NOT NULL AND completed_at IS NOT NULL
      AND approved_at IS NULL AND rejected_at IS NULL AND stale_at IS NULL) OR
    (status = 'APPROVED' AND submitted_at IS NOT NULL AND approved_at IS NOT NULL
      AND approved_by IS NOT NULL AND approved_by <> submitted_by
      AND completed_at IS NULL AND rejected_at IS NULL AND stale_at IS NULL) OR
    (status = 'REJECTED' AND submitted_at IS NOT NULL AND rejected_at IS NOT NULL
      AND rejected_by IS NOT NULL AND rejected_by <> submitted_by
      AND rejection_reason IS NOT NULL AND length(btrim(rejection_reason)) BETWEEN 1 AND 200
      AND approved_at IS NULL AND completed_at IS NULL AND stale_at IS NULL) OR
    (status = 'STALE' AND stale_at IS NOT NULL)
  )
);
CREATE INDEX cycle_count_warehouse_created_idx
  ON inventory.cycle_count (warehouse_id, created_at DESC, id);

CREATE TABLE inventory.cycle_count_line (
  cycle_count_id    uuid    NOT NULL REFERENCES inventory.cycle_count (id),
  sku               text    NOT NULL,
  expected_quantity integer NOT NULL,
  snapshot_version  integer NOT NULL,
  counted_quantity  integer,
  variance          integer,
  PRIMARY KEY (cycle_count_id, sku),
  CONSTRAINT cycle_count_line_sku_chk CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT cycle_count_line_expected_chk CHECK (expected_quantity BETWEEN 0 AND 2000000000),
  CONSTRAINT cycle_count_line_snapshot_chk CHECK (snapshot_version >= 0),
  CONSTRAINT cycle_count_line_counted_chk CHECK (
    (counted_quantity IS NULL AND variance IS NULL) OR
    (counted_quantity BETWEEN 0 AND 2000000000
      AND variance = counted_quantity - expected_quantity)
  )
);

CREATE FUNCTION inventory.guard_cycle_count_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cycle counts cannot be deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.warehouse_id <> OLD.warehouse_id
     OR NEW.location_id <> OLD.location_id
     OR NEW.created_at <> OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'cycle count identity is immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cycle_count_identity_immutable
  BEFORE UPDATE OR DELETE ON inventory.cycle_count
  FOR EACH ROW EXECUTE FUNCTION inventory.guard_cycle_count_identity();

CREATE FUNCTION inventory.guard_cycle_count_lines() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cycle_count_status text;
BEGIN
  SELECT status INTO cycle_count_status
    FROM inventory.cycle_count
   WHERE id = COALESCE(NEW.cycle_count_id, OLD.cycle_count_id);
  IF cycle_count_status IS DISTINCT FROM 'COUNTING' THEN
    RAISE EXCEPTION 'submitted cycle count lines are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cycle_count_lines_counting_only
  BEFORE INSERT OR UPDATE OR DELETE ON inventory.cycle_count_line
  FOR EACH ROW EXECUTE FUNCTION inventory.guard_cycle_count_lines();
