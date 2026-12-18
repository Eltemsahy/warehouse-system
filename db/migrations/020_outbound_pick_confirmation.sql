ALTER TABLE inventory.stock_reservations
  ADD COLUMN consumed_quantity integer NOT NULL DEFAULT 0;
UPDATE inventory.stock_reservations
   SET consumed_quantity = quantity
 WHERE status = 'CONSUMED';
ALTER TABLE inventory.stock_reservations
  DROP CONSTRAINT stock_reservation_lifecycle_chk,
  ADD CONSTRAINT stock_reservation_lifecycle_chk CHECK (
    (status = 'ACTIVE' AND released_at IS NULL AND consumed_at IS NULL
      AND released_by IS NULL AND consumed_quantity = 0) OR
    (status = 'RELEASED' AND released_at IS NOT NULL AND consumed_at IS NULL
      AND consumed_quantity BETWEEN 0 AND quantity) OR
    (status = 'CONSUMED' AND released_at IS NULL AND consumed_at IS NOT NULL
      AND consumed_quantity = quantity)
  );

ALTER TABLE outbound.sales_order_line
  ADD COLUMN picked_base_qty integer NOT NULL DEFAULT 0;
ALTER TABLE outbound.sales_order_line
  ADD CONSTRAINT sales_order_line_picked_qty_chk
    CHECK (picked_base_qty BETWEEN 0 AND ordered_base_qty);

ALTER TABLE outbound.pick_task
  ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE outbound.pick_task
  ADD CONSTRAINT pick_task_version_chk CHECK (version > 0);

ALTER TABLE outbound.pick_wave
  DROP CONSTRAINT pick_wave_status_chk,
  ADD CONSTRAINT pick_wave_status_chk CHECK (status IN ('RELEASED', 'COMPLETED'));

ALTER TABLE outbound.pick_wave_order
  ADD COLUMN completed_at timestamptz;
ALTER TABLE outbound.pick_wave_order
  DROP CONSTRAINT pick_wave_order_order_id_key;
CREATE UNIQUE INDEX pick_wave_order_active_order_key
  ON outbound.pick_wave_order (order_id)
  WHERE completed_at IS NULL;

INSERT INTO identity.permission (code, resource, action) VALUES
  ('outbound.pick', 'outbound', 'pick')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('ADMIN', 'outbound.pick'),
  ('WAREHOUSE_MANAGER', 'outbound.pick'),
  ('PICKER', 'outbound.pick')
) AS m (role_code, permission_code)
JOIN identity.role r ON r.code = m.role_code
JOIN identity.permission p ON p.code = m.permission_code
ON CONFLICT DO NOTHING;
