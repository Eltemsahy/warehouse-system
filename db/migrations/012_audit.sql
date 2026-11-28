-- Audit trail (ADR 0008): who did what.
--  1. Every stock movement records the acting user (PRD IDN-4, TRD security rule 5).
--  2. platform.audit_log records the other changes, append-only.

-- A soft reference to identity.user_account: no foreign key across schemas (ADR 0001).
-- Null for movements made before this column existed, by the dev seed, or by a script.
ALTER TABLE inventory.stock_movements ADD COLUMN IF NOT EXISTS created_by uuid;

CREATE TABLE IF NOT EXISTS platform.audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at    timestamptz NOT NULL,
  actor_id       uuid,           -- null when nobody was signed in or the actor is unknown
  action         text        NOT NULL,
  entity         text        NOT NULL,
  entity_id      text,
  before         jsonb,
  after          jsonb,
  details        jsonb,
  correlation_id text
);
CREATE INDEX IF NOT EXISTS audit_log_occurred_idx ON platform.audit_log (occurred_at);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx    ON platform.audit_log (actor_id, id DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_log_entity_idx   ON platform.audit_log (entity, entity_id, id DESC);

CREATE OR REPLACE FUNCTION platform.forbid_audit_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the audit log is append-only'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;

DROP TRIGGER IF EXISTS audit_log_append_only ON platform.audit_log;
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_audit_log_change();

-- Reading the audit trail is its own permission, held by ADMIN.
INSERT INTO identity.permission (code, resource, action) VALUES ('audit.read', 'audit', 'read')
ON CONFLICT (code) DO NOTHING;

INSERT INTO identity.role_permission (role_id, permission_id)
SELECT r.id, p.id FROM identity.role r CROSS JOIN identity.permission p
 WHERE r.code = 'ADMIN' AND p.code = 'audit.read'
ON CONFLICT DO NOTHING;