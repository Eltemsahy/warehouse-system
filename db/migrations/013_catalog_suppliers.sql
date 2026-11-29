-- P1-4 step 4: suppliers and the items they supply (Schema doc, catalog; PRD CAT-6).
-- A supplier code is a case-insensitively unique business code that never changes (ADR 0004),
-- because inbound orders will carry it. An item can have several suppliers; at most one of
-- them is its primary one (the partial unique index enforces it, so two requests that race to
-- set a primary cannot both win).

CREATE TABLE catalog.supplier (
  id             uuid        PRIMARY KEY,
  code           text        NOT NULL,
  name           text        NOT NULL,
  status         text        NOT NULL DEFAULT 'ACTIVE',
  lead_time_days integer,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  version        integer     NOT NULL DEFAULT 1,
  CONSTRAINT supplier_code_format CHECK (code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT supplier_status_chk CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT supplier_lead_time_chk CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365)
);
CREATE UNIQUE INDEX supplier_code_key ON catalog.supplier (lower(code));
CREATE TRIGGER supplier_code_immutable BEFORE UPDATE ON catalog.supplier
  FOR EACH ROW EXECUTE FUNCTION catalog.forbid_code_change();

CREATE TABLE catalog.item_supplier (
  id           uuid        PRIMARY KEY,
  item_id      uuid        NOT NULL REFERENCES catalog.item (id),
  supplier_id  uuid        NOT NULL REFERENCES catalog.supplier (id),
  -- How the supplier itself refers to the item.
  supplier_sku text,
  is_primary   boolean     NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_by   uuid,
  version      integer     NOT NULL DEFAULT 1,
  CONSTRAINT item_supplier_pair_key UNIQUE (item_id, supplier_id),
  CONSTRAINT item_supplier_sku_chk CHECK (supplier_sku IS NULL OR length(btrim(supplier_sku)) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX item_supplier_one_primary ON catalog.item_supplier (item_id) WHERE is_primary;
CREATE INDEX item_supplier_supplier_idx ON catalog.item_supplier (supplier_id);