CREATE TABLE outbound.shipment (
  id         uuid        PRIMARY KEY,
  order_id   uuid        NOT NULL UNIQUE REFERENCES outbound.sales_order (id),
  carrier    text        NOT NULL,
  tracking   text,
  shipped_at timestamptz NOT NULL,
  shipped_by uuid,
  CONSTRAINT shipment_carrier_chk CHECK (length(btrim(carrier)) BETWEEN 1 AND 100),
  CONSTRAINT shipment_tracking_chk
    CHECK (tracking IS NULL OR length(btrim(tracking)) BETWEEN 1 AND 100)
);

CREATE FUNCTION outbound.forbid_shipment_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'outbound shipment records are immutable'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER shipment_immutable
  BEFORE UPDATE OR DELETE ON outbound.shipment
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_shipment_mutation();

INSERT INTO identity.permission (code, resource, action) VALUES
  ('outbound.ship', 'outbound', 'ship')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('ADMIN', 'outbound.ship'),
  ('WAREHOUSE_MANAGER', 'outbound.ship'),
  ('PACKER', 'outbound.ship')
) AS m (role_code, permission_code)
JOIN identity.role r ON r.code = m.role_code
JOIN identity.permission p ON p.code = m.permission_code
ON CONFLICT DO NOTHING;
