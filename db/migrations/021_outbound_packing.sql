INSERT INTO identity.permission (code, resource, action) VALUES
  ('outbound.pack', 'outbound', 'pack')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
  ('ADMIN', 'outbound.pack'),
  ('WAREHOUSE_MANAGER', 'outbound.pack'),
  ('PACKER', 'outbound.pack')
) AS m (role_code, permission_code)
JOIN identity.role r ON r.code = m.role_code
JOIN identity.permission p ON p.code = m.permission_code
ON CONFLICT DO NOTHING;
