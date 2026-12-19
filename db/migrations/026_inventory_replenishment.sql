CREATE TABLE inventory.replenishment_rule (
  id                     uuid        PRIMARY KEY,
  warehouse_id           uuid        NOT NULL,
  sku                    text        NOT NULL,
  destination_location_id text        NOT NULL,
  minimum_quantity       integer     NOT NULL,
  maximum_quantity       integer     NOT NULL,
  is_active              boolean     NOT NULL DEFAULT true,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  version                integer     NOT NULL DEFAULT 1,
  CONSTRAINT replenishment_rule_sku_chk
    CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT replenishment_rule_destination_chk
    CHECK (destination_location_id ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT replenishment_rule_levels_chk
    CHECK (minimum_quantity >= 0 AND maximum_quantity > minimum_quantity
      AND maximum_quantity <= 2000000000),
  CONSTRAINT replenishment_rule_version_chk CHECK (version > 0),
  CONSTRAINT replenishment_rule_identity_uq
    UNIQUE (warehouse_id, sku, destination_location_id)
);

CREATE TABLE inventory.replenishment_task (
  id                     uuid        PRIMARY KEY,
  rule_id                uuid        NOT NULL REFERENCES inventory.replenishment_rule (id),
  warehouse_id           uuid        NOT NULL,
  sku                    text        NOT NULL,
  source_location_id     text        NOT NULL,
  destination_location_id text       NOT NULL,
  quantity               integer     NOT NULL,
  reservation_id         uuid        NOT NULL UNIQUE
                                     REFERENCES inventory.stock_reservations (id),
  status                 text        NOT NULL DEFAULT 'OPEN',
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  completed_at           timestamptz,
  completed_by           uuid,
  cancelled_at           timestamptz,
  cancelled_by           uuid,
  version                integer     NOT NULL DEFAULT 1,
  CONSTRAINT replenishment_task_sku_chk
    CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT replenishment_task_source_chk
    CHECK (source_location_id ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT replenishment_task_destination_chk
    CHECK (destination_location_id ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT replenishment_task_quantity_chk
    CHECK (quantity BETWEEN 1 AND 2000000000),
  CONSTRAINT replenishment_task_status_chk CHECK (status IN ('OPEN', 'COMPLETED', 'CANCELLED')),
  CONSTRAINT replenishment_task_version_chk CHECK (version > 0),
  CONSTRAINT replenishment_task_lifecycle_chk CHECK (
    (status = 'OPEN' AND completed_at IS NULL AND completed_by IS NULL
      AND cancelled_at IS NULL AND cancelled_by IS NULL) OR
    (status = 'COMPLETED' AND completed_at IS NOT NULL AND completed_by IS NOT NULL
      AND cancelled_at IS NULL AND cancelled_by IS NULL) OR
    (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
      AND completed_at IS NULL AND completed_by IS NULL)
  )
);

CREATE INDEX replenishment_rule_warehouse_idx
  ON inventory.replenishment_rule (warehouse_id, is_active, sku, destination_location_id);
CREATE INDEX replenishment_task_warehouse_created_idx
  ON inventory.replenishment_task (warehouse_id, created_at DESC, id);
CREATE UNIQUE INDEX replenishment_task_one_open_per_rule_idx
  ON inventory.replenishment_task (rule_id) WHERE status = 'OPEN';

CREATE FUNCTION inventory.guard_replenishment_rule_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'replenishment rules cannot be deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.warehouse_id <> OLD.warehouse_id
     OR NEW.sku <> OLD.sku OR NEW.destination_location_id <> OLD.destination_location_id
     OR NEW.created_at <> OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'replenishment rule identity is immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER replenishment_rule_identity_immutable
  BEFORE UPDATE OR DELETE ON inventory.replenishment_rule
  FOR EACH ROW EXECUTE FUNCTION inventory.guard_replenishment_rule_identity();

CREATE FUNCTION inventory.guard_replenishment_task_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'replenishment tasks cannot be deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.rule_id <> OLD.rule_id
     OR NEW.warehouse_id <> OLD.warehouse_id OR NEW.sku <> OLD.sku
     OR NEW.source_location_id <> OLD.source_location_id
     OR NEW.destination_location_id <> OLD.destination_location_id
     OR NEW.quantity <> OLD.quantity OR NEW.reservation_id <> OLD.reservation_id
     OR NEW.created_at <> OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR OLD.status <> 'OPEN' OR NEW.status NOT IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION 'replenishment task identity or lifecycle is invalid'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER replenishment_task_identity_immutable
  BEFORE UPDATE OR DELETE ON inventory.replenishment_task
  FOR EACH ROW EXECUTE FUNCTION inventory.guard_replenishment_task_identity();
