-- P2-1b: advance ship notices (Schema doc, inbound; PRD INB-1; ADR 0010).
-- An ASN belongs to exactly one inbound order; its lines point at lines of that order.

-- Composite keys, so the ASN tables can prove they stay inside one order and one warehouse.
ALTER TABLE inbound.inbound_order
  ADD CONSTRAINT inbound_order_id_warehouse_key UNIQUE (id, warehouse_id);
ALTER TABLE inbound.inbound_order_line
  ADD CONSTRAINT inbound_order_line_id_order_key UNIQUE (id, order_id);

CREATE SEQUENCE inbound.asn_number_seq;

CREATE TABLE inbound.asn (
  id               uuid        PRIMARY KEY,
  warehouse_id     uuid        NOT NULL,
  inbound_order_id uuid        NOT NULL,
  -- Copied from the order when the ASN is created; an order number never changes.
  order_number     text        NOT NULL,
  number           text        NOT NULL,
  carrier          text,
  tracking         text,
  eta              timestamptz,
  status           text        NOT NULL DEFAULT 'ANNOUNCED',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_by       uuid,
  version          integer     NOT NULL DEFAULT 1,
  CONSTRAINT asn_number_key UNIQUE (warehouse_id, number),
  CONSTRAINT asn_id_order_key UNIQUE (id, inbound_order_id),
  CONSTRAINT asn_order_fk FOREIGN KEY (inbound_order_id, warehouse_id)
    REFERENCES inbound.inbound_order (id, warehouse_id),
  CONSTRAINT asn_number_format CHECK (number ~ '^AS-[0-9]{8,}$'),
  CONSTRAINT asn_status_chk CHECK (status IN ('ANNOUNCED', 'ARRIVED', 'RECEIVED', 'CANCELLED')),
  CONSTRAINT asn_carrier_chk CHECK (carrier IS NULL OR length(btrim(carrier)) BETWEEN 1 AND 100),
  CONSTRAINT asn_tracking_chk CHECK (tracking IS NULL OR length(btrim(tracking)) BETWEEN 1 AND 100)
);

-- The same notice sent twice for one order gets a conflict. A cancelled ASN frees its tracking
-- number; other orders may share it (one shipment, several orders).
CREATE UNIQUE INDEX asn_live_tracking
  ON inbound.asn (inbound_order_id, (COALESCE(lower(carrier), '')), tracking)
  WHERE tracking IS NOT NULL AND status <> 'CANCELLED';
CREATE INDEX asn_order_idx ON inbound.asn (inbound_order_id, status);
CREATE INDEX asn_status_idx ON inbound.asn (warehouse_id, status, number);

CREATE FUNCTION inbound.forbid_asn_identity_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
     OR NEW.inbound_order_id IS DISTINCT FROM OLD.inbound_order_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number
     OR NEW.number IS DISTINCT FROM OLD.number THEN
    RAISE EXCEPTION 'the warehouse, order and number of an ASN never change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asn_identity_immutable BEFORE UPDATE ON inbound.asn
  FOR EACH ROW EXECUTE FUNCTION inbound.forbid_asn_identity_change();

CREATE TABLE inbound.asn_line (
  id               uuid        PRIMARY KEY,
  asn_id           uuid        NOT NULL,
  inbound_order_id uuid        NOT NULL,
  order_line_id    uuid        NOT NULL,
  line_no          integer     NOT NULL,
  sku              text        NOT NULL,
  uom              text        NOT NULL,
  qty              integer     NOT NULL,
  qty_base         integer     NOT NULL,
  lot_code         text,
  expiry_date      date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  CONSTRAINT asn_line_asn_fk FOREIGN KEY (asn_id, inbound_order_id)
    REFERENCES inbound.asn (id, inbound_order_id),
  CONSTRAINT asn_line_order_line_fk FOREIGN KEY (order_line_id, inbound_order_id)
    REFERENCES inbound.inbound_order_line (id, order_id),
  CONSTRAINT asn_line_no_key UNIQUE (asn_id, line_no),
  CONSTRAINT asn_line_no_chk CHECK (line_no >= 1),
  CONSTRAINT asn_line_sku_format CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT asn_line_uom_format CHECK (uom ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT asn_line_qty_chk CHECK (qty BETWEEN 1 AND 1000000),
  CONSTRAINT asn_line_qty_base_chk CHECK (qty_base >= qty),
  CONSTRAINT asn_line_lot_chk CHECK (lot_code IS NULL OR lot_code ~ '^[A-Za-z0-9._/-]{1,64}$')
);
CREATE INDEX asn_line_order_line_idx ON inbound.asn_line (order_line_id);

-- A line announces the SKU and unit of the order line it points at, nothing else.
CREATE FUNCTION inbound.check_asn_line() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM inbound.inbound_order_line l
     WHERE l.id = NEW.order_line_id AND l.sku = NEW.sku AND l.uom = NEW.uom
  ) THEN
    RAISE EXCEPTION 'an ASN line must have the SKU and unit of its order line'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asn_line_matches_order_line BEFORE INSERT ON inbound.asn_line
  FOR EACH ROW EXECUTE FUNCTION inbound.check_asn_line();

-- ASN lines are part of the record: to correct a notice, cancel it and send a new one.
CREATE FUNCTION inbound.forbid_asn_line_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ASN lines are never changed or removed: cancel the ASN and send a new one'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER asn_line_append_only BEFORE UPDATE OR DELETE ON inbound.asn_line
  FOR EACH ROW EXECUTE FUNCTION inbound.forbid_asn_line_change();