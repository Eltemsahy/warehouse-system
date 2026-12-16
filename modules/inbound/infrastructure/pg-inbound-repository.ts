import type { Pool, PoolClient } from "pg";
import type {
  AsnFilter,
  AsnPage,
  InboundRepository,
  LineChange,
  OrderFilter,
  OrderPage,
} from "../application/ports.js";
import {
  ConflictError,
  InboundError,
  NotFoundError,
  RuleViolationError,
} from "../domain/errors.js";
import {
  canAnnounceAgainst,
  orderStatusAfterAnnounce,
  orderStatusAfterAsnCancelled,
  type Asn,
  type AsnLine,
  type AsnStatus,
  type AsnWithLines,
  type InboundOrder,
  type InboundOrderLine,
  type InboundOrderWithLines,
  type LineStatus,
  type OrderStatus,
  type OrderType,
} from "../domain/model.js";

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const CHECK_VIOLATION = "23514";

/** Raised inside a transaction when the order's version was not the one expected. */
class StaleVersion extends Error {}

/** The same, for an ASN. */
class StaleAsnVersion extends Error {}

const INTEGRITY_VIOLATION = "23000";

interface Messages {
  duplicate: string;
  foreignKey: string;
  integrity: string;
}
const ORDER_MESSAGES: Messages = {
  duplicate: "an open order with this external reference already exists",
  foreignKey: "a referenced row does not exist",
  integrity: "a value that never changes was changed",
};
const ASN_MESSAGES: Messages = {
  duplicate: "this order already has a live ASN with this carrier and tracking number",
  foreignKey: "an ASN line refers to a line that is not on the order",
  integrity: "an ASN line must have the SKU and unit of its order line",
};

/** Turns a database error into one the API can explain. Always throws. */
function translate(e: unknown, m: Messages = ORDER_MESSAGES): never {
  if (e instanceof InboundError) throw e;
  const err = e as { code?: string };
  if (err.code === UNIQUE_VIOLATION) throw new ConflictError(m.duplicate);
  if (err.code === FOREIGN_KEY_VIOLATION) throw new RuleViolationError(m.foreignKey);
  if (err.code === INTEGRITY_VIOLATION) throw new RuleViolationError(m.integrity);
  if (err.code === CHECK_VIOLATION) throw new RuleViolationError("a value is out of range");
  throw e;
}

interface OrderRow {
  id: string;
  warehouse_id: string;
  number: string;
  type: OrderType;
  supplier_code: string | null;
  status: OrderStatus;
  expected_date: string | null;
  external_ref: string | null;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  version: number;
}

interface AsnRow {
  id: string;
  warehouse_id: string;
  inbound_order_id: string;
  order_number: string;
  number: string;
  carrier: string | null;
  tracking: string | null;
  eta: Date | null;
  status: AsnStatus;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  version: number;
}

interface AsnLineRow {
  id: string;
  asn_id: string;
  line_no: number;
  order_line_id: string;
  order_line_no: number;
  sku: string;
  uom: string;
  qty: number;
  qty_base: number;
  lot_code: string | null;
  expiry_date: string | null;
  created_at: Date;
  created_by: string | null;
}

const toAsn = (r: AsnRow): Asn => ({
  id: r.id,
  warehouseId: r.warehouse_id,
  orderId: r.inbound_order_id,
  orderNumber: r.order_number,
  number: r.number,
  carrier: r.carrier,
  tracking: r.tracking,
  eta: r.eta,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  version: r.version,
});

const toAsnLine = (r: AsnLineRow): AsnLine => ({
  id: r.id,
  asnId: r.asn_id,
  lineNo: r.line_no,
  orderLineId: r.order_line_id,
  orderLineNo: r.order_line_no,
  sku: r.sku,
  uom: r.uom,
  qty: r.qty,
  qtyBase: r.qty_base,
  lotCode: r.lot_code,
  expiryDate: r.expiry_date,
  createdAt: r.created_at,
  createdBy: r.created_by,
});

interface LineRow {
  id: string;
  order_id: string;
  line_no: number;
  sku: string;
  uom: string;
  expected_qty: number;
  expected_base_qty: number;
  status: LineStatus;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
}

const ORDER_COLUMNS = `id, warehouse_id, number, type, supplier_code, status,
  expected_date::text AS expected_date, external_ref, created_at, updated_at, created_by, updated_by, version`;

const toOrder = (r: OrderRow): InboundOrder => ({
  id: r.id,
  warehouseId: r.warehouse_id,
  number: r.number,
  type: r.type,
  supplierCode: r.supplier_code,
  status: r.status,
  expectedDate: r.expected_date,
  externalRef: r.external_ref,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  version: r.version,
});

const toLine = (r: LineRow): InboundOrderLine => ({
  id: r.id,
  orderId: r.order_id,
  lineNo: r.line_no,
  sku: r.sku,
  uom: r.uom,
  expectedQty: r.expected_qty,
  expectedBaseQty: r.expected_base_qty,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
});

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error("expected the statement to return a row");
  return row;
}

export class PgInboundRepository implements InboundRepository {
  constructor(private pool: Pool) {}

  async nextOrderNumber(): Promise<string> {
    const { rows } = await this.pool.query<{ n: string }>(
      "SELECT 'IB-' || lpad(nextval('inbound.order_number_seq')::text, 8, '0') AS n",
    );
    return first(rows).n;
  }

  async insertOrder(
    order: InboundOrder,
    lines: InboundOrderLine[],
  ): Promise<InboundOrderWithLines> {
    try {
      return await this.inTx(async (c) => {
        await c.query(
          `INSERT INTO inbound.inbound_order
             (id, warehouse_id, number, type, supplier_code, status, expected_date, external_ref, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9)`,
          [
            order.id,
            order.warehouseId,
            order.number,
            order.type,
            order.supplierCode,
            order.status,
            order.expectedDate,
            order.externalRef,
            order.createdBy,
          ],
        );
        for (const l of lines) {
          await c.query(
            `INSERT INTO inbound.inbound_order_line
               (id, order_id, line_no, sku, uom, expected_qty, expected_base_qty, status, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              l.id,
              order.id,
              l.lineNo,
              l.sku,
              l.uom,
              l.expectedQty,
              l.expectedBaseQty,
              l.status,
              l.createdBy,
            ],
          );
        }
        return this.load(c, order.id);
      });
    } catch (e) {
      return translate(e);
    }
  }

  async getOrder(warehouseId: string, number: string): Promise<InboundOrderWithLines | null> {
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM inbound.inbound_order WHERE warehouse_id = $1 AND number = $2",
      [warehouseId, number],
    );
    return rows[0] ? this.load(this.pool, rows[0].id) : null;
  }

  async listOrders(f: OrderFilter): Promise<OrderPage> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM inbound.inbound_order
        WHERE warehouse_id = $1
          AND ($2::text IS NULL OR status = $2)
          AND ($3::text IS NULL OR type = $3)
          AND ($4::text IS NULL OR supplier_code = $4)
          AND ($5::text IS NULL OR number COLLATE "C" > $5)
        ORDER BY number COLLATE "C"
        LIMIT $6`,
      [
        f.warehouseId,
        f.status ?? null,
        f.type ?? null,
        f.supplierCode ?? null,
        f.after ?? null,
        f.limit + 1,
      ],
    );
    const items = rows.slice(0, f.limit).map(toOrder);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.number : null };
  }

  async updateOrder(order: InboundOrder, expectedVersion: number): Promise<InboundOrderWithLines> {
    try {
      return await this.inTx(async (c) => {
        const { rows } = await c.query(
          `UPDATE inbound.inbound_order
              SET expected_date = $2::date, external_ref = $3, status = $4,
                  updated_by = $5, updated_at = now(), version = version + 1
            WHERE id = $1 AND version = $6
            RETURNING id`,
          [
            order.id,
            order.expectedDate,
            order.externalRef,
            order.status,
            order.updatedBy,
            expectedVersion,
          ],
        );
        if (!rows[0]) throw new StaleVersion();
        if (order.status === "CANCELLED") {
          await c.query(
            `UPDATE inbound.inbound_order_line
                SET status = 'CANCELLED', updated_by = $2, updated_at = now()
              WHERE order_id = $1 AND status <> 'RECEIVED'`,
            [order.id, order.updatedBy],
          );
        }
        return this.load(c, order.id);
      });
    } catch (e) {
      if (e instanceof StaleVersion) throw await this.staleOrMissing(order.id, expectedVersion);
      return translate(e);
    }
  }

  async addLine(
    orderId: string,
    line: InboundOrderLine,
    expectedVersion: number,
    by: string | null,
  ) {
    return this.changeLines(orderId, expectedVersion, by, async (c) => {
      await c.query(
        `INSERT INTO inbound.inbound_order_line
           (id, order_id, line_no, sku, uom, expected_qty, expected_base_qty, status, created_by)
         VALUES ($1, $2,
                 (SELECT COALESCE(MAX(line_no), 0) + 1 FROM inbound.inbound_order_line WHERE order_id = $2),
                 $3, $4, $5, $6, $7, $8)`,
        [
          line.id,
          orderId,
          line.sku,
          line.uom,
          line.expectedQty,
          line.expectedBaseQty,
          line.status,
          line.createdBy,
        ],
      );
    });
  }

  async updateLine(orderId: string, lineNo: number, change: LineChange, expectedVersion: number) {
    return this.changeLines(orderId, expectedVersion, change.updatedBy, async (c) => {
      const res = await c.query(
        `UPDATE inbound.inbound_order_line
            SET uom = $3, expected_qty = $4, expected_base_qty = $5, updated_by = $6, updated_at = now()
          WHERE order_id = $1 AND line_no = $2`,
        [orderId, lineNo, change.uom, change.expectedQty, change.expectedBaseQty, change.updatedBy],
      );
      if ((res.rowCount ?? 0) === 0) throw new NotFoundError("line");
    });
  }

  async removeLine(orderId: string, lineNo: number, expectedVersion: number, by: string | null) {
    return this.changeLines(orderId, expectedVersion, by, async (c) => {
      const res = await c.query(
        "DELETE FROM inbound.inbound_order_line WHERE order_id = $1 AND line_no = $2",
        [orderId, lineNo],
      );
      if ((res.rowCount ?? 0) === 0) throw new NotFoundError("line");
    });
  }

  // ---- ASNs

  async nextAsnNumber(): Promise<string> {
    const { rows } = await this.pool.query<{ n: string }>(
      "SELECT 'AS-' || lpad(nextval('inbound.asn_number_seq')::text, 8, '0') AS n",
    );
    return first(rows).n;
  }

  async insertAsn(asn: Asn, lines: AsnLine[]): Promise<AsnWithLines> {
    try {
      return await this.inTx(async (c) => {
        const found = await c.query<{ number: string; status: OrderStatus }>(
          "SELECT number, status FROM inbound.inbound_order WHERE id = $1 AND warehouse_id = $2 FOR UPDATE",
          [asn.orderId, asn.warehouseId],
        );
        const order = found.rows[0];
        if (!order) throw new NotFoundError("order");
        if (!canAnnounceAgainst(order.status)) {
          throw new RuleViolationError(
            `an order that is ${order.status.toLowerCase()} takes no new ASN`,
          );
        }
        await c.query(
          `INSERT INTO inbound.asn
             (id, warehouse_id, inbound_order_id, order_number, number, carrier, tracking, eta, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            asn.id,
            asn.warehouseId,
            asn.orderId,
            order.number,
            asn.number,
            asn.carrier,
            asn.tracking,
            asn.eta,
            asn.status,
            asn.createdBy,
          ],
        );
        for (const l of lines) {
          await c.query(
            `INSERT INTO inbound.asn_line
               (id, asn_id, inbound_order_id, order_line_id, line_no, sku, uom, qty, qty_base, lot_code, expiry_date, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date, $12)`,
            [
              l.id,
              asn.id,
              asn.orderId,
              l.orderLineId,
              l.lineNo,
              l.sku,
              l.uom,
              l.qty,
              l.qtyBase,
              l.lotCode,
              l.expiryDate,
              l.createdBy,
            ],
          );
        }
        const status = orderStatusAfterAnnounce(order.status);
        if (status !== order.status) {
          await c.query(
            "UPDATE inbound.inbound_order SET status = $2, updated_at = now(), version = version + 1 WHERE id = $1",
            [asn.orderId, status],
          );
        }
        return this.loadAsn(c, asn.id);
      });
    } catch (e) {
      return translate(e, ASN_MESSAGES);
    }
  }

  async getAsn(warehouseId: string, number: string): Promise<AsnWithLines | null> {
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM inbound.asn WHERE warehouse_id = $1 AND number = $2",
      [warehouseId, number],
    );
    return rows[0] ? this.loadAsn(this.pool, rows[0].id) : null;
  }

  async listAsns(f: AsnFilter): Promise<AsnPage> {
    const { rows } = await this.pool.query<AsnRow>(
      `SELECT * FROM inbound.asn
        WHERE warehouse_id = $1
          AND ($2::text IS NULL OR status = $2)
          AND ($3::text IS NULL OR order_number = $3)
          AND ($4::text IS NULL OR number COLLATE "C" > $4)
        ORDER BY number COLLATE "C"
        LIMIT $5`,
      [f.warehouseId, f.status ?? null, f.orderNumber ?? null, f.after ?? null, f.limit + 1],
    );
    const items = rows.slice(0, f.limit).map(toAsn);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.number : null };
  }

  async updateAsn(asn: Asn, expectedVersion: number): Promise<AsnWithLines> {
    try {
      return await this.inTx(async (c) => {
        const before = await c.query<{ status: AsnStatus }>(
          "SELECT status FROM inbound.asn WHERE id = $1",
          [asn.id],
        );
        const { rows } = await c.query<{ inbound_order_id: string }>(
          `UPDATE inbound.asn
              SET carrier = $2, tracking = $3, eta = $4, status = $5,
                  updated_by = $6, updated_at = now(), version = version + 1
            WHERE id = $1 AND version = $7
            RETURNING inbound_order_id`,
          [asn.id, asn.carrier, asn.tracking, asn.eta, asn.status, asn.updatedBy, expectedVersion],
        );
        if (!rows[0]) throw new StaleAsnVersion();
        if (asn.status === "CANCELLED" && before.rows[0]?.status !== "CANCELLED") {
          const orderId = rows[0].inbound_order_id;
          const order = first(
            (
              await c.query<{ status: OrderStatus }>(
                "SELECT status FROM inbound.inbound_order WHERE id = $1 FOR UPDATE",
                [orderId],
              )
            ).rows,
          );
          const others = first(
            (
              await c.query<{ n: number }>(
                `SELECT count(*)::int AS n FROM inbound.asn
                  WHERE inbound_order_id = $1 AND id <> $2 AND status IN ('ANNOUNCED', 'ARRIVED')`,
                [orderId, asn.id],
              )
            ).rows,
          ).n;
          const status = orderStatusAfterAsnCancelled(order.status, others);
          if (status !== order.status) {
            await c.query(
              "UPDATE inbound.inbound_order SET status = $2, updated_by = $3, updated_at = now(), version = version + 1 WHERE id = $1",
              [orderId, status, asn.updatedBy],
            );
          }
        }
        return this.loadAsn(c, asn.id);
      });
    } catch (e) {
      if (e instanceof StaleAsnVersion) throw await this.staleAsnOrMissing(asn.id, expectedVersion);
      return translate(e, ASN_MESSAGES);
    }
  }

  private async loadAsn(
    db: Pick<Pool | PoolClient, "query">,
    asnId: string,
  ): Promise<AsnWithLines> {
    const asn = await db.query<AsnRow>("SELECT * FROM inbound.asn WHERE id = $1", [asnId]);
    if (!asn.rows[0]) throw new NotFoundError("ASN");
    const lines = await db.query<AsnLineRow>(
      `SELECT al.id, al.asn_id, al.line_no, al.order_line_id, ol.line_no AS order_line_no, al.sku, al.uom,
              al.qty, al.qty_base, al.lot_code, al.expiry_date::text AS expiry_date, al.created_at, al.created_by
         FROM inbound.asn_line al
         JOIN inbound.inbound_order_line ol ON ol.id = al.order_line_id
        WHERE al.asn_id = $1
        ORDER BY al.line_no`,
      [asnId],
    );
    return { ...toAsn(asn.rows[0]), lines: lines.rows.map(toAsnLine) };
  }

  private async staleAsnOrMissing(asnId: string, expectedVersion: number): Promise<InboundError> {
    const { rows } = await this.pool.query<{ version: number }>(
      "SELECT version FROM inbound.asn WHERE id = $1",
      [asnId],
    );
    if (!rows[0]) return new NotFoundError("ASN");
    return new ConflictError(
      `the ASN was changed by someone else (expected version ${expectedVersion}, found ${rows[0].version})`,
    );
  }

  // ---- helpers

  /** Bumps the order's version (which also locks it), runs the line change, returns the whole order. */
  private async changeLines(
    orderId: string,
    expectedVersion: number,
    by: string | null,
    work: (c: PoolClient) => Promise<void>,
  ): Promise<InboundOrderWithLines> {
    try {
      return await this.inTx(async (c) => {
        const { rows } = await c.query(
          `UPDATE inbound.inbound_order
              SET version = version + 1, updated_at = now(), updated_by = $3
            WHERE id = $1 AND version = $2
            RETURNING id`,
          [orderId, expectedVersion, by],
        );
        if (!rows[0]) throw new StaleVersion();
        await work(c);
        return this.load(c, orderId);
      });
    } catch (e) {
      if (e instanceof StaleVersion) throw await this.staleOrMissing(orderId, expectedVersion);
      return translate(e);
    }
  }

  private async inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }

  private async load(
    db: Pick<Pool | PoolClient, "query">,
    orderId: string,
  ): Promise<InboundOrderWithLines> {
    const order = await db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM inbound.inbound_order WHERE id = $1`,
      [orderId],
    );
    if (!order.rows[0]) throw new NotFoundError("order");
    const lines = await db.query<LineRow>(
      "SELECT * FROM inbound.inbound_order_line WHERE order_id = $1 ORDER BY line_no",
      [orderId],
    );
    return { ...toOrder(order.rows[0]), lines: lines.rows.map(toLine) };
  }

  /** The error for an update that matched no row: the order is gone, or someone changed it first. */
  private async staleOrMissing(orderId: string, expectedVersion: number): Promise<InboundError> {
    const { rows } = await this.pool.query<{ version: number }>(
      "SELECT version FROM inbound.inbound_order WHERE id = $1",
      [orderId],
    );
    if (!rows[0]) return new NotFoundError("order");
    return new ConflictError(
      `the order was changed by someone else (expected version ${expectedVersion}, found ${rows[0].version})`,
    );
  }
}
