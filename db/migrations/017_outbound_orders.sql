-- P3-1: sales orders, immutable address snapshots, line items and lifecycle audit.
CREATE SCHEMA IF NOT EXISTS outbound;
CREATE SEQUENCE outbound.order_number_seq;

CREATE TABLE outbound.sales_order (
  id                 uuid        PRIMARY KEY,
  warehouse_id       uuid        NOT NULL,
  number             text        NOT NULL UNIQUE,
  customer_code      text        NOT NULL,
  external_ref       text,
  status             text        NOT NULL DEFAULT 'OPEN',
  status_before_hold text,
  ship_to            jsonb       NOT NULL,
  bill_to            jsonb,
  required_ship_date date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_by         uuid,
  version            integer     NOT NULL DEFAULT 1,
  CONSTRAINT sales_order_number_format CHECK (number ~ '^OB-[0-9]{8,}$'),
  CONSTRAINT sales_order_customer_code_format CHECK (customer_code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT sales_order_external_ref_chk
    CHECK (external_ref IS NULL OR length(btrim(external_ref)) BETWEEN 1 AND 100),
  CONSTRAINT sales_order_status_chk
    CHECK (status IN ('OPEN', 'ON_HOLD', 'ALLOCATED', 'BACKORDERED', 'PICKING', 'PICKED',
                      'PACKED', 'SHIPPED', 'CANCELLED')),
  CONSTRAINT sales_order_status_before_hold_chk
    CHECK (status_before_hold IS NULL OR status_before_hold IN
      ('OPEN', 'ALLOCATED', 'BACKORDERED', 'PICKING', 'PICKED', 'PACKED')),
  CONSTRAINT sales_order_hold_status_chk
    CHECK ((status = 'ON_HOLD') = (status_before_hold IS NOT NULL)),
  CONSTRAINT sales_order_ship_to_object CHECK (jsonb_typeof(ship_to) = 'object'),
  CONSTRAINT sales_order_bill_to_object CHECK (bill_to IS NULL OR jsonb_typeof(bill_to) = 'object'),
  CONSTRAINT sales_order_version_positive CHECK (version > 0)
);

CREATE UNIQUE INDEX sales_order_external_ref_active
  ON outbound.sales_order (warehouse_id, customer_code, external_ref)
  WHERE external_ref IS NOT NULL AND status <> 'CANCELLED';
CREATE INDEX sales_order_status_idx ON outbound.sales_order (warehouse_id, status, number);
CREATE INDEX sales_order_customer_idx ON outbound.sales_order (customer_code, number);

CREATE TABLE outbound.sales_order_line (
  id                uuid        PRIMARY KEY,
  order_id          uuid        NOT NULL REFERENCES outbound.sales_order (id),
  line_no           integer     NOT NULL,
  sku               text        NOT NULL,
  uom               text        NOT NULL,
  ordered_qty       integer     NOT NULL,
  ordered_base_qty  integer     NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  CONSTRAINT sales_order_line_no_key UNIQUE (order_id, line_no),
  CONSTRAINT sales_order_line_no_chk CHECK (line_no >= 1),
  CONSTRAINT sales_order_line_sku_format CHECK (sku ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT sales_order_line_uom_format CHECK (uom ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT sales_order_line_qty_chk CHECK (ordered_qty BETWEEN 1 AND 1000000),
  CONSTRAINT sales_order_line_base_qty_chk CHECK (ordered_base_qty >= ordered_qty)
);
CREATE INDEX sales_order_line_sku_idx ON outbound.sales_order_line (sku, order_id);

CREATE TABLE outbound.order_status_history (
  sequence_no bigint      GENERATED ALWAYS AS IDENTITY UNIQUE,
  id           uuid        PRIMARY KEY,
  order_id     uuid        NOT NULL REFERENCES outbound.sales_order (id),
  from_status  text,
  to_status    text        NOT NULL,
  reason       text,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  changed_by   uuid,
  CONSTRAINT order_status_history_from_chk
    CHECK (from_status IS NULL OR from_status IN ('OPEN', 'ON_HOLD', 'ALLOCATED', 'BACKORDERED',
      'PICKING', 'PICKED', 'PACKED', 'SHIPPED', 'CANCELLED')),
  CONSTRAINT order_status_history_to_chk
    CHECK (to_status IN ('OPEN', 'ON_HOLD', 'ALLOCATED', 'BACKORDERED', 'PICKING', 'PICKED',
      'PACKED', 'SHIPPED', 'CANCELLED'))
);
CREATE INDEX order_status_history_order_idx
  ON outbound.order_status_history (order_id, sequence_no);

CREATE FUNCTION outbound.forbid_status_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'outbound order status history is append-only'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER order_status_history_immutable
  BEFORE UPDATE OR DELETE ON outbound.order_status_history
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_status_history_mutation();

CREATE TABLE outbound.order_hold (
  id           uuid        PRIMARY KEY,
  order_id     uuid        NOT NULL REFERENCES outbound.sales_order (id),
  reason       text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  released_at  timestamptz,
  released_by  uuid,
  CONSTRAINT order_hold_reason_chk CHECK (length(btrim(reason)) BETWEEN 1 AND 200),
  CONSTRAINT order_hold_release_pair_chk
    CHECK ((released_at IS NULL) = (released_by IS NULL) OR released_by IS NULL)
);
CREATE INDEX order_hold_active_idx ON outbound.order_hold (order_id) WHERE released_at IS NULL;

INSERT INTO identity.permission (code, resource, action) VALUES
  ('outbound.read', 'outbound', 'read'),
  ('outbound.manage', 'outbound', 'manage')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('ADMIN', 'outbound.read'),
  ('ADMIN', 'outbound.manage'),
  ('WAREHOUSE_MANAGER', 'outbound.read'),
  ('WAREHOUSE_MANAGER', 'outbound.manage'),
  ('PICKER', 'outbound.read'),
  ('PACKER', 'outbound.read')
) AS m (role_code, permission_code)
JOIN identity.role r ON r.code = m.role_code
JOIN identity.permission p ON p.code = m.permission_code
ON CONFLICT DO NOTHING;
