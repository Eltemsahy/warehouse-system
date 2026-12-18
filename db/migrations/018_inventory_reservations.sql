CREATE TABLE inventory.stock_reservations (
  id              uuid        PRIMARY KEY,
  status          text        NOT NULL DEFAULT 'ACTIVE',
  reservation_key text        NOT NULL UNIQUE,
  warehouse_id    uuid        NOT NULL,
  sku             text        NOT NULL,
  location_id     text        NOT NULL,
  quantity        integer     NOT NULL,
  reference_type  text        NOT NULL,
  reference_id    text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  expires_at      timestamptz,
  released_at     timestamptz,
  released_by     uuid,
  consumed_at     timestamptz,
  CONSTRAINT stock_reservation_quantity_chk CHECK (quantity > 0),
  CONSTRAINT stock_reservation_status_chk CHECK (status IN ('ACTIVE', 'RELEASED', 'CONSUMED')),
  CONSTRAINT stock_reservation_key_chk CHECK (length(btrim(reservation_key)) BETWEEN 1 AND 200),
  CONSTRAINT stock_reservation_reference_type_chk
    CHECK (reference_type ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT stock_reservation_reference_id_chk
    CHECK (length(btrim(reference_id)) BETWEEN 1 AND 128),
  CONSTRAINT stock_reservation_lifecycle_chk CHECK (
    (status = 'ACTIVE' AND released_at IS NULL AND consumed_at IS NULL AND released_by IS NULL) OR
    (status = 'RELEASED' AND released_at IS NOT NULL AND consumed_at IS NULL) OR
    (status = 'CONSUMED' AND released_at IS NULL AND consumed_at IS NOT NULL)
  )
);

CREATE INDEX stock_reservation_available_idx
  ON inventory.stock_reservations (warehouse_id, sku, location_id, expires_at)
  WHERE status = 'ACTIVE';
CREATE INDEX stock_reservation_reference_idx
  ON inventory.stock_reservations (warehouse_id, reference_type, reference_id);
