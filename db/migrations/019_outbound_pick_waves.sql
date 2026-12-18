CREATE SEQUENCE outbound.pick_wave_number_seq;

CREATE TABLE outbound.pick_wave (
  id           uuid        PRIMARY KEY,
  warehouse_id uuid        NOT NULL,
  number       text        NOT NULL UNIQUE,
  status       text        NOT NULL DEFAULT 'RELEASED',
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  CONSTRAINT pick_wave_number_format CHECK (number ~ '^WV-[0-9]{8,}$'),
  CONSTRAINT pick_wave_status_chk CHECK (status IN ('RELEASED'))
);
CREATE INDEX pick_wave_warehouse_number_idx
  ON outbound.pick_wave (warehouse_id, number);

CREATE TABLE outbound.pick_wave_order (
  wave_id     uuid NOT NULL REFERENCES outbound.pick_wave (id),
  order_id    uuid NOT NULL UNIQUE REFERENCES outbound.sales_order (id),
  order_number text NOT NULL,
  PRIMARY KEY (wave_id, order_id)
);

CREATE TABLE outbound.pick_task (
  id              uuid        PRIMARY KEY,
  wave_id         uuid        NOT NULL REFERENCES outbound.pick_wave (id),
  order_id        uuid        NOT NULL REFERENCES outbound.sales_order (id),
  order_line_id   uuid        NOT NULL REFERENCES outbound.sales_order_line (id),
  reservation_id  uuid        NOT NULL,
  order_number    text        NOT NULL,
  line_no         integer     NOT NULL,
  sku             text        NOT NULL,
  location_id     text        NOT NULL,
  quantity        integer     NOT NULL,
  picked_quantity integer     NOT NULL DEFAULT 0,
  status          text        NOT NULL DEFAULT 'OPEN',
  CONSTRAINT pick_task_quantity_chk
    CHECK (quantity > 0 AND picked_quantity BETWEEN 0 AND quantity),
  CONSTRAINT pick_task_status_chk CHECK (status IN ('OPEN', 'COMPLETE')),
  CONSTRAINT pick_task_wave_order_fk
    FOREIGN KEY (wave_id, order_id) REFERENCES outbound.pick_wave_order (wave_id, order_id),
  CONSTRAINT pick_task_reservation_key UNIQUE (wave_id, reservation_id)
);
CREATE INDEX pick_task_wave_pick_order_idx
  ON outbound.pick_task (wave_id, location_id, sku, order_number, line_no);
