-- P2-1a: inbound orders and their lines (Schema doc, inbound; PRD INB-1; ADR 0009).
-- warehouse_id, supplier_code and sku are soft references to other modules' schemas (ADR 0001):
-- the application checks them, the database does not join across schemas.

CREATE SCHEMA IF NOT EXISTS inbound;

-- Order numbers: IB-00000001, IB-00000002... Gaps are fine, reuse never happens.
CREATE SEQUENCE inbound.order_number_seq;

CREATE TABLE inbound.inbound_order (
  id            uuid        PRIMARY KEY,
  warehouse_id  uuid        NOT NULL,
  number        text        NOT NULL,
  type          text        NOT NULL,
  supplier_code text,
  status        text        NOT NULL DEFAULT 'EXPECTED',
  expected_date date,
  external_ref  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_by    uuid,
  version       integer     NOT NULL DEFAULT 1,
  CONSTRAINT inbound_order_number_key UNIQUE (warehouse_id, number),
  CONSTRAINT inbound_order_number_format CHECK (number ~ '^IB-[0-9]{8,}$'),
  CONSTRAINT inbound_order_type_chk CHECK (type IN ('PO', 'TRANSFER', 'RETURN')),
  CONSTRAINT inbound_order_status_chk
    CHECK (status IN ('EXPECTED', 'ARRIVING', 'RECEIVING', 'RECEIVED', 'PUTAWAY_COMPLETE', 'CANCELLED')),
  -- A purchase order has a supplier; no other type does.
  CONSTRAINT inbound_order_supplier_chk CHECK ((type = 'PO') = (supplier_code IS NOT NULL)),
  CONSTRAINT inbound_order_supplier_format CHECK (supplier_code IS NULL OR supplier_code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT inbound_order_external_ref_chk
    CHECK (external_ref IS NULL OR length(btrim(external_ref)) BETWEEN 1 AND 100)
);

-- An ERP that sends the same order twice gets a conflict, not a duplicate. A cancelled order
-- frees its reference.
CREATE UNIQUE INDEX inbound_order_open_external_ref
  ON inbound.inbound_order (warehouse_id, type, external_ref)
  WHERE external_ref IS NOT NULL AND status <> 'CANCELLED';
CREATE INDEX inbound_order_status_idx ON inbound.inbound_order (warehouse_id, status, number);
CREATE INDEX inbound_order_supplier_idx ON inbound.inbound_order (supplier_code) WHERE supplier_code IS NOT NULL;

-- What identifies an order never changes.
CREATE FUNCTION inbound.forbid_order_identity_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
     OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.supplier_code IS DISTINCT FROM OLD.supplier_code THEN
    RAISE EXCEPTION 'the warehouse, number, type and supplier of an inbound order never change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbound_order_identity_immutable BEFORE UPDATE ON inbound.inbound_order
  FOR EACH ROW EXECUTE FUNCTION inbound.forbid_order_identity_change();

CREATE TABLE inbound.inbound_order_line (
  id                uuid        PRIMARY KEY,
  order_id          uuid        NOT NULL REFERENCES inbound.inbound_order (id),
  line_no           integer     NOT NULL,
  sku               text        NOT NULL,
  uom               text        NOT NULL,
  expected_qty      integer     NOT NULL,
  -- The same quantity in base units, fixed when the line is saved (ADR 0009).
  expected_base_qty integer     NOT NULL,
  status            text        NOT NULL DEFAULT 'OPEN',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_by        uuid,
  CONSTRAINT inbound_order_line_no_key UNIQUE (order_id, line_no),
  CONSTRAINT inbound_order_line_no_chk CHECK (line_no >= 1),
  CONSTRAINT inbound_order_line_sku_format CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT inbound_order_line_uom_format CHECK (uom ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT inbound_order_line_qty_chk CHECK (expected_qty BETWEEN 1 AND 1000000),
  CONSTRAINT inbound_order_line_base_qty_chk CHECK (expected_base_qty >= expected_qty),
  CONSTRAINT inbound_order_line_status_chk
    CHECK (status IN ('OPEN', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'))
);

CREATE FUNCTION inbound.forbid_line_sku_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sku IS DISTINCT FROM OLD.sku OR NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'the order and the SKU of an inbound order line never change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbound_order_line_sku_immutable BEFORE UPDATE ON inbound.inbound_order_line
  FOR EACH ROW EXECUTE FUNCTION inbound.forbid_line_sku_change();

-- Permissions (the identity catalogue in model.ts must list the same).
INSERT INTO identity.permission (code, resource, action) VALUES
  ('inbound.read',   'inbound', 'read'),
  ('inbound.manage', 'inbound', 'manage')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM (VALUES
    ('ADMIN',                'inbound.read'),
    ('ADMIN',                'inbound.manage'),
    ('WAREHOUSE_MANAGER',    'inbound.read'),
    ('WAREHOUSE_MANAGER',    'inbound.manage'),
    ('INVENTORY_CONTROLLER', 'inbound.read'),
    ('RECEIVER',             'inbound.read'),
    ('PUTAWAY_OPERATOR',     'inbound.read')
  ) AS m (role_code, permission_code)
  JOIN identity.role r ON r.code = m.role_code
  JOIN identity.permission p ON p.code = m.permission_code
ON CONFLICT DO NOTHING;