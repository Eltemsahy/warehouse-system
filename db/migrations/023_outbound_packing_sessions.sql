CREATE TABLE outbound.carton_type (
  code        text        PRIMARY KEY,
  name        text        NOT NULL,
  is_active   boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  version     integer     NOT NULL DEFAULT 1,
  CONSTRAINT carton_type_code_chk CHECK (code ~ '^[A-Za-z0-9._/-]{1,64}$'),
  CONSTRAINT carton_type_name_chk CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT carton_type_version_chk CHECK (version > 0)
);

CREATE FUNCTION outbound.forbid_carton_type_code_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'carton type codes are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carton_type_code_immutable
  BEFORE UPDATE ON outbound.carton_type
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_carton_type_code_change();

CREATE TABLE outbound.pack_session (
  id          uuid        PRIMARY KEY,
  order_id    uuid        NOT NULL UNIQUE REFERENCES outbound.sales_order (id),
  status      text        NOT NULL DEFAULT 'OPEN',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  closed_at   timestamptz,
  closed_by   uuid,
  version     integer     NOT NULL DEFAULT 1,
  CONSTRAINT pack_session_id_order_key UNIQUE (id, order_id),
  CONSTRAINT pack_session_status_chk CHECK (status IN ('OPEN', 'CLOSED')),
  CONSTRAINT pack_session_lifecycle_chk CHECK (
    (status = 'OPEN' AND closed_at IS NULL) OR
    (status = 'CLOSED' AND closed_at IS NOT NULL)
  ),
  CONSTRAINT pack_session_version_chk CHECK (version > 0)
);

ALTER TABLE outbound.pick_task
  ADD COLUMN issue_posted boolean NOT NULL DEFAULT false;

CREATE TABLE outbound.pack_carton (
  id                  uuid        PRIMARY KEY,
  session_id          uuid        NOT NULL,
  order_id            uuid        NOT NULL,
  carton_type_code    text        NOT NULL REFERENCES outbound.carton_type (code),
  carton_type_name    text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  CONSTRAINT pack_carton_id_order_key UNIQUE (id, order_id),
  CONSTRAINT pack_carton_session_order_fk
    FOREIGN KEY (session_id, order_id)
    REFERENCES outbound.pack_session (id, order_id),
  CONSTRAINT pack_carton_type_name_chk CHECK (length(btrim(carton_type_name)) BETWEEN 1 AND 120)
);
CREATE INDEX pack_carton_session_idx ON outbound.pack_carton (session_id, created_at, id);

ALTER TABLE outbound.sales_order_line
  ADD CONSTRAINT sales_order_line_id_order_key UNIQUE (order_id, id);

CREATE TABLE outbound.pack_carton_line (
  carton_id        uuid    NOT NULL,
  order_id         uuid    NOT NULL,
  order_line_id    uuid    NOT NULL,
  base_quantity    integer NOT NULL,
  PRIMARY KEY (carton_id, order_line_id),
  CONSTRAINT pack_carton_line_quantity_chk CHECK (base_quantity BETWEEN 1 AND 2000000000),
  CONSTRAINT pack_carton_line_carton_order_fk
    FOREIGN KEY (carton_id, order_id)
    REFERENCES outbound.pack_carton (id, order_id),
  CONSTRAINT pack_carton_line_order_line_fk
    FOREIGN KEY (order_id, order_line_id)
    REFERENCES outbound.sales_order_line (order_id, id)
);

CREATE FUNCTION outbound.forbid_closed_pack_content_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  session_id uuid;
  session_status text;
BEGIN
  IF TG_TABLE_NAME = 'pack_session' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'packing sessions cannot be deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'CLOSED' THEN
      RAISE EXCEPTION 'a closed packing session is immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.id <> OLD.id OR NEW.order_id <> OLD.order_id THEN
      RAISE EXCEPTION 'packing session identity is immutable'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'pack_carton' THEN
    session_id := COALESCE(NEW.session_id, OLD.session_id);
  ELSE
    SELECT c.session_id INTO session_id
      FROM outbound.pack_carton c
     WHERE c.id = COALESCE(NEW.carton_id, OLD.carton_id);
  END IF;
  SELECT s.status INTO session_status
    FROM outbound.pack_session s WHERE s.id = session_id;
  IF session_status = 'CLOSED' THEN
    RAISE EXCEPTION 'cartons in a closed packing session are immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pack_session_closed_immutable
  BEFORE UPDATE OR DELETE ON outbound.pack_session
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_closed_pack_content_change();
CREATE TRIGGER pack_carton_open_session_only
  BEFORE INSERT OR UPDATE OR DELETE ON outbound.pack_carton
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_closed_pack_content_change();
CREATE TRIGGER pack_carton_line_open_session_only
  BEFORE INSERT OR UPDATE OR DELETE ON outbound.pack_carton_line
  FOR EACH ROW EXECUTE FUNCTION outbound.forbid_closed_pack_content_change();
