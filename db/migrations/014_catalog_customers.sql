-- P1-4 step 5: customers and their addresses (Schema doc, catalog; PRD CAT-6).
-- A customer code is a case-insensitively unique business code that never changes (ADR 0004),
-- because sales orders will carry it. An address belongs to one customer, is a ship-to or a
-- bill-to, and a customer has at most one default address of each type. Orders copy the address
-- onto the order (order_address), so editing or deleting one never rewrites history.
-- default_carrier_service is a soft reference to a carrier service code (shipping schema, later).

CREATE TABLE catalog.customer (
  id                      uuid        PRIMARY KEY,
  code                    text        NOT NULL,
  name                    text        NOT NULL,
  status                  text        NOT NULL DEFAULT 'ACTIVE',
  default_carrier_service text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_by              uuid,
  version                 integer     NOT NULL DEFAULT 1,
  CONSTRAINT customer_code_format CHECK (code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT customer_status_chk CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT customer_carrier_service_chk
    CHECK (default_carrier_service IS NULL OR default_carrier_service ~ '^[A-Za-z0-9._/-]{1,64}$')
);
CREATE UNIQUE INDEX customer_code_key ON catalog.customer (lower(code));
CREATE TRIGGER customer_code_immutable BEFORE UPDATE ON catalog.customer
  FOR EACH ROW EXECUTE FUNCTION catalog.forbid_code_change();

-- One to four address lines, none empty, none longer than 100 characters.
CREATE FUNCTION catalog.address_lines_ok(l text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(l) BETWEEN 1 AND 4
     AND NOT EXISTS (SELECT 1 FROM unnest(l) AS x WHERE x IS NULL OR length(btrim(x)) NOT BETWEEN 1 AND 100)
$$;

CREATE TABLE catalog.customer_address (
  id          uuid        PRIMARY KEY,
  customer_id uuid        NOT NULL REFERENCES catalog.customer (id),
  type        text        NOT NULL,
  lines       text[]      NOT NULL,
  city        text        NOT NULL,
  region      text,
  postal      text,
  -- ISO 3166-1 alpha-2, upper case. The format is checked, not the list of countries.
  country     text        NOT NULL,
  is_default  boolean     NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  version     integer     NOT NULL DEFAULT 1,
  CONSTRAINT customer_address_type_chk CHECK (type IN ('SHIP', 'BILL')),
  CONSTRAINT customer_address_lines_chk CHECK (catalog.address_lines_ok(lines)),
  CONSTRAINT customer_address_city_chk CHECK (length(btrim(city)) BETWEEN 1 AND 100),
  CONSTRAINT customer_address_region_chk CHECK (region IS NULL OR length(btrim(region)) BETWEEN 1 AND 100),
  CONSTRAINT customer_address_postal_chk CHECK (postal IS NULL OR length(btrim(postal)) BETWEEN 1 AND 20),
  CONSTRAINT customer_address_country_chk CHECK (country ~ '^[A-Z]{2}$')
);
-- At most one default address per customer and type.
CREATE UNIQUE INDEX customer_address_one_default ON catalog.customer_address (customer_id, type) WHERE is_default;
CREATE INDEX customer_address_customer_idx ON catalog.customer_address (customer_id);