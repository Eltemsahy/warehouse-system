import type { Pool, PoolClient } from "pg";
import { newId } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type {
  OrderFilter,
  OrderPage,
  OutboundRepository,
  PackingContext,
  PickWaveFilter,
  PickWaveOrderVersion,
} from "../application/ports.js";
import { ConflictError, NotFoundError, RuleViolationError } from "../domain/errors.js";
import type {
  OrderHold,
  OrderStatusChange,
  OutboundCartonType,
  OutboundOrder,
  OutboundOrderDetails,
  OutboundOrderLine,
  OutboundPackCarton,
  OutboundPackCartonLine,
  OutboundPackingSession,
  PickTask,
  PickWave,
  PickWaveDetails,
  PickWaveOrder,
  PickTaskConfirmationContext,
  OutboundShipment,
} from "../domain/model.js";
import { MAX_CARTONS } from "../domain/model.js";

interface OrderRow {
  id: string;
  warehouse_id: string;
  number: string;
  customer_code: string;
  external_ref: string | null;
  status: OutboundOrder["status"];
  status_before_hold: OutboundOrder["statusBeforeHold"];
  ship_to: OutboundOrder["shipTo"];
  bill_to: OutboundOrder["billTo"];
  required_ship_date: string | null;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  version: number;
}

interface LineRow {
  id: string;
  order_id: string;
  line_no: number;
  sku: string;
  uom: string;
  ordered_qty: number;
  ordered_base_qty: number;
  picked_base_qty: number;
  created_at: Date;
  created_by: string | null;
}

interface StatusRow {
  id: string;
  order_id: string;
  from_status: OrderStatusChange["fromStatus"];
  to_status: OrderStatusChange["toStatus"];
  reason: string | null;
  changed_at: Date;
  changed_by: string | null;
}

interface HoldRow {
  id: string;
  order_id: string;
  reason: string;
  created_at: Date;
  created_by: string | null;
  released_at: Date | null;
  released_by: string | null;
}

interface ShipmentRow {
  id: string;
  order_id: string;
  carrier: string;
  tracking: string | null;
  shipped_at: Date;
  shipped_by: string | null;
}

interface CartonTypeRow {
  code: string;
  name: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  version: number;
}

interface PackingSessionRow {
  id: string;
  order_id: string;
  status: OutboundPackingSession["status"];
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  closed_at: Date | null;
  closed_by: string | null;
  version: number;
}

interface PackCartonRow {
  id: string;
  session_id: string;
  carton_type_code: string;
  carton_type_name: string;
  created_at: Date;
  created_by: string | null;
}

interface PackCartonLineRow {
  carton_id: string;
  order_line_id: string;
  line_no: number;
  sku: string;
  base_quantity: number;
}

interface PickWaveRow {
  id: string;
  warehouse_id: string;
  number: string;
  status: PickWave["status"];
  created_at: Date;
  created_by: string | null;
}

interface PickWaveOrderRow {
  id: string;
  number: string;
  customer_code: string;
  required_ship_date: string | null;
}

interface PickTaskRow {
  id: string;
  wave_id: string;
  order_id: string;
  order_number: string;
  order_line_id: string;
  line_no: number;
  reservation_id: string;
  sku: string;
  location_id: string;
  quantity: number;
  picked_quantity: number;
  status: "OPEN" | "COMPLETE";
  version: number;
  issue_posted: boolean;
}

const ORDER_COLUMNS = `id, warehouse_id, number, customer_code, external_ref, status,
  status_before_hold, ship_to, bill_to, required_ship_date::text AS required_ship_date,
  created_at, updated_at, created_by, updated_by, version`;

const toOrder = (row: OrderRow): OutboundOrder => ({
  id: row.id,
  warehouseId: row.warehouse_id,
  number: row.number,
  customerCode: row.customer_code,
  externalRef: row.external_ref,
  status: row.status,
  statusBeforeHold: row.status_before_hold,
  shipTo: row.ship_to,
  billTo: row.bill_to,
  requiredShipDate: row.required_ship_date,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  version: row.version,
});

const toLine = (row: LineRow): OutboundOrderLine => ({
  id: row.id,
  orderId: row.order_id,
  lineNo: row.line_no,
  sku: row.sku,
  uom: row.uom,
  orderedQty: row.ordered_qty,
  orderedBaseQty: row.ordered_base_qty,
  pickedBaseQty: row.picked_base_qty,
  createdAt: row.created_at,
  createdBy: row.created_by,
});

const toStatus = (row: StatusRow): OrderStatusChange => ({
  id: row.id,
  orderId: row.order_id,
  fromStatus: row.from_status,
  toStatus: row.to_status,
  reason: row.reason,
  changedAt: row.changed_at,
  changedBy: row.changed_by,
});

const toHold = (row: HoldRow): OrderHold => ({
  id: row.id,
  orderId: row.order_id,
  reason: row.reason,
  createdAt: row.created_at,
  createdBy: row.created_by,
  releasedAt: row.released_at,
  releasedBy: row.released_by,
});

const toShipment = (row: ShipmentRow): OutboundShipment => ({
  id: row.id,
  orderId: row.order_id,
  carrier: row.carrier,
  tracking: row.tracking,
  shippedAt: row.shipped_at,
  shippedBy: row.shipped_by,
});

const toCartonType = (row: CartonTypeRow): OutboundCartonType => ({
  code: row.code,
  name: row.name,
  isActive: row.is_active,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  version: row.version,
});

const toPackingSession = (
  row: PackingSessionRow,
  cartons: OutboundPackCarton[],
): OutboundPackingSession => ({
  id: row.id,
  orderId: row.order_id,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  createdBy: row.created_by,
  updatedBy: row.updated_by,
  closedAt: row.closed_at,
  closedBy: row.closed_by,
  version: row.version,
  cartons,
});

const toPickWave = (row: PickWaveRow): PickWave => ({
  id: row.id,
  number: row.number,
  warehouseId: row.warehouse_id,
  status: row.status,
  createdAt: row.created_at,
  createdBy: row.created_by,
});

const toPickWaveOrder = (row: PickWaveOrderRow): PickWaveOrder => ({
  id: row.id,
  number: row.number,
  customerCode: row.customer_code,
  requiredShipDate: row.required_ship_date,
});

const toPickTask = (row: PickTaskRow): PickTask => ({
  id: row.id,
  waveId: row.wave_id,
  orderId: row.order_id,
  orderNumber: row.order_number,
  orderLineId: row.order_line_id,
  lineNo: row.line_no,
  reservationId: row.reservation_id,
  sku: row.sku,
  locationId: row.location_id,
  quantity: row.quantity,
  pickedQuantity: row.picked_quantity,
  status: row.status,
  version: row.version,
  issuePosted: row.issue_posted,
});

const first = <T>(rows: T[]): T => {
  const row = rows[0];
  if (!row) throw new Error("expected the statement to return a row");
  return row;
};

class StaleVersion extends Error {}

function translate(error: unknown): never {
  const pgError = error as { code?: string; constraint?: string };
  if (pgError.code === "23505" && pgError.constraint === "pack_session_order_id_key")
    throw new ConflictError("a packing session already exists for this order");
  if (pgError.code === "23505")
    throw new ConflictError("an active order with this external reference already exists");
  if (pgError.code === "23503") throw new RuleViolationError("a referenced row does not exist");
  if (pgError.code === "23514") throw new RuleViolationError("a value is out of range");
  throw error;
}

function translatePickWaveError(error: unknown): never {
  const pgError = error as { code?: string; constraint?: string };
  if (pgError.code === "23505") {
    if (pgError.constraint === "pick_wave_order_order_id_key")
      throw new RuleViolationError("an order can belong to only one pick wave");
    if (pgError.constraint?.startsWith("pick_wave"))
      throw new ConflictError("pick wave already exists");
    if (pgError.constraint?.startsWith("pick_task"))
      throw new RuleViolationError("pick task already exists or is duplicated");
  }
  return translate(error);
}

export class PgOutboundRepository implements OutboundRepository {
  constructor(private readonly pool: Pool) {}

  async withAllocationLock<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const lockKey = `outbound-allocation:${orderId}`;
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
    } catch (error) {
      client.release();
      throw error;
    }

    let outcome: { value: T } | { error: unknown };
    try {
      outcome = { value: await work() };
    } catch (error) {
      outcome = { error };
    }
    let unlockError: unknown;
    try {
      const { rows } = await client.query<{ unlocked: boolean }>(
        "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
        [lockKey],
      );
      if (!rows[0]?.unlocked) unlockError = new Error("failed to release outbound allocation lock");
    } catch (error) {
      unlockError = error;
    }
    client.release(
      unlockError === undefined
        ? undefined
        : unlockError instanceof Error
          ? unlockError
          : new Error(String(unlockError)),
    );
    if (unlockError !== undefined) {
      if ("error" in outcome)
        throw new AggregateError(
          [outcome.error, unlockError],
          "allocation and lock cleanup failed",
        );
      throw unlockError;
    }
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  async nextOrderNumber(): Promise<string> {
    const { rows } = await this.pool.query<{ number: string }>(
      "SELECT 'OB-' || lpad(nextval('outbound.order_number_seq')::text, 8, '0') AS number",
    );
    return first(rows).number;
  }

  async nextPickWaveNumber(): Promise<string> {
    const { rows } = await this.pool.query<{ number: string }>(
      "SELECT 'WV-' || lpad(nextval('outbound.pick_wave_number_seq')::text, 8, '0') AS number",
    );
    return first(rows).number;
  }

  async insertOrder(
    order: OutboundOrder,
    lines: OutboundOrderLine[],
  ): Promise<OutboundOrderDetails> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO outbound.sales_order
         (id, warehouse_id, number, customer_code, external_ref, status, ship_to, bill_to,
          required_ship_date, created_at, updated_at, created_by, updated_by, version,
          status_before_hold)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL)`,
        [
          order.id,
          order.warehouseId,
          order.number,
          order.customerCode,
          order.externalRef,
          order.status,
          JSON.stringify(order.shipTo),
          order.billTo === null ? null : JSON.stringify(order.billTo),
          order.requiredShipDate,
          order.createdAt,
          order.updatedAt,
          order.createdBy,
          order.updatedBy,
          order.version,
        ],
      );
      for (const line of lines) {
        await client.query(
          `INSERT INTO outbound.sales_order_line
           (id, order_id, line_no, sku, uom, ordered_qty, ordered_base_qty, created_at, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            line.id,
            line.orderId,
            line.lineNo,
            line.sku,
            line.uom,
            line.orderedQty,
            line.orderedBaseQty,
            line.createdAt,
            line.createdBy,
          ],
        );
      }
      await client.query(
        `INSERT INTO outbound.order_status_history
         (id, order_id, from_status, to_status, reason, changed_at, changed_by)
         VALUES ($1, $2, NULL, $3, 'Order created', $4, $5)`,
        [newId(), order.id, order.status, order.createdAt, order.createdBy],
      );
      const details = await this.aggregate(client, order.id);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      return translate(error);
    } finally {
      client.release();
    }
  }

  async getOrder(warehouseId: string, number: string): Promise<OutboundOrderDetails | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { rows } = await client.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order WHERE warehouse_id = $1 AND number = $2`,
        [warehouseId, number],
      );
      if (!rows[0]) {
        await client.query("COMMIT");
        return null;
      }
      const details = await this.aggregate(client, rows[0].id);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async pickedReservationIds(orderId: string, orderLineId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ reservation_id: string }>(
      `SELECT reservation_id FROM outbound.pick_task
        WHERE order_id = $1 AND order_line_id = $2 AND picked_quantity > 0`,
      [orderId, orderLineId],
    );
    return rows.map((row) => row.reservation_id);
  }

  async listOrders(filter: OrderFilter): Promise<OrderPage> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order
       WHERE warehouse_id = $1
         AND ($2::text IS NULL OR status = $2)
         AND ($3::text IS NULL OR customer_code = $3)
         AND ($4::text IS NULL OR number > $4)
       ORDER BY number LIMIT $5`,
      [
        filter.warehouseId,
        filter.status ?? null,
        filter.customerCode ?? null,
        filter.after ?? null,
        filter.limit + 1,
      ],
    );
    const hasMore = rows.length > filter.limit;
    const pageRows = hasMore ? rows.slice(0, filter.limit) : rows;
    return {
      items: pageRows.map(toOrder),
      nextAfter: hasMore ? (pageRows[pageRows.length - 1]?.number ?? null) : null,
    };
  }

  async addHold(
    orderId: string,
    hold: OrderHold,
    expectedVersion: number,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (["CANCELLED", "SHIPPED"].includes(order.status))
        throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be put on hold`);
      await client.query(
        `INSERT INTO outbound.order_hold (id, order_id, reason, created_at, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [hold.id, orderId, hold.reason, hold.createdAt, hold.createdBy],
      );
      if (order.status === "ON_HOLD") {
        await this.bump(client, order, hold.createdBy);
      } else {
        await this.changeStatus(
          client,
          order,
          "ON_HOLD",
          hold.reason,
          hold.createdBy,
          order.status,
        );
      }
    });
  }

  async releaseHold(
    orderId: string,
    holdId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      const result = await client.query(
        `UPDATE outbound.order_hold SET released_at = now(), released_by = $3
         WHERE order_id = $1 AND id = $2 AND released_at IS NULL`,
        [orderId, holdId, by],
      );
      if (result.rowCount !== 1) throw new NotFoundError("active hold");
      const active = await client.query(
        "SELECT 1 FROM outbound.order_hold WHERE order_id = $1 AND released_at IS NULL LIMIT 1",
        [orderId],
      );
      if (active.rowCount === 0 && order.status === "ON_HOLD")
        await this.changeStatus(
          client,
          order,
          order.statusBeforeHold ?? "OPEN",
          "All holds released",
          by,
          null,
        );
      else await this.bump(client, order, by);
    });
  }

  async cancelOrder(
    orderId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (order.status === "CANCELLED") return;
      const { rows: pickedRows } = await client.query<{ has_picked: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM outbound.sales_order_line
            WHERE order_id = $1 AND picked_base_qty > 0
         ) AS has_picked`,
        [orderId],
      );
      if (pickedRows[0]?.has_picked)
        throw new RuleViolationError("an order with confirmed picks cannot be cancelled");
      if (!["OPEN", "ON_HOLD", "ALLOCATED", "BACKORDERED"].includes(order.status))
        throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be cancelled`);
      await client.query(
        `UPDATE outbound.order_hold SET released_at = now(), released_by = $2
         WHERE order_id = $1 AND released_at IS NULL`,
        [orderId, by],
      );
      await this.changeStatus(client, order, "CANCELLED", "Order cancelled", by, null);
    });
  }

  async listCartonTypes(): Promise<OutboundCartonType[]> {
    const { rows } = await this.pool.query<CartonTypeRow>(
      `SELECT code, name, is_active, created_at, updated_at, created_by, updated_by, version
         FROM outbound.carton_type ORDER BY code`,
    );
    return rows.map(toCartonType);
  }

  async createCartonType(cartonType: OutboundCartonType): Promise<OutboundCartonType> {
    try {
      const { rows } = await this.pool.query<CartonTypeRow>(
        `INSERT INTO outbound.carton_type
           (code, name, is_active, created_at, updated_at, created_by, updated_by, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING code, name, is_active, created_at, updated_at, created_by, updated_by, version`,
        [
          cartonType.code,
          cartonType.name,
          cartonType.isActive,
          cartonType.createdAt,
          cartonType.updatedAt,
          cartonType.createdBy,
          cartonType.updatedBy,
          cartonType.version,
        ],
      );
      return toCartonType(first(rows));
    } catch (error) {
      const pgError = error as { code?: string; constraint?: string };
      if (pgError.code === "23505" && pgError.constraint === "carton_type_pkey")
        throw new ConflictError("a carton type with this code already exists");
      return translate(error);
    }
  }

  async updateCartonType(
    code: string,
    name: string | undefined,
    isActive: boolean | undefined,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundCartonType> {
    const { rows } = await this.pool.query<CartonTypeRow>(
      `UPDATE outbound.carton_type
          SET name = COALESCE($2, name), is_active = COALESCE($3, is_active),
              updated_at = now(), updated_by = $4, version = version + 1
        WHERE code = $1 AND version = $5
        RETURNING code, name, is_active, created_at, updated_at, created_by, updated_by, version`,
      [code, name ?? null, isActive ?? null, by, expectedVersion],
    );
    if (rows[0]) return toCartonType(rows[0]);
    const current = await this.pool.query<{ version: number }>(
      "SELECT version FROM outbound.carton_type WHERE code = $1",
      [code],
    );
    if (!current.rows[0]) throw new NotFoundError("carton type");
    throw new ConflictError(
      `the carton type was changed by someone else (expected version ${expectedVersion}, found ${current.rows[0].version})`,
    );
  }

  async startPackingSession(
    orderId: string,
    expectedVersion: number,
    sessionId: string,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (order.status !== "PICKED")
        throw new RuleViolationError("only fully picked orders can be packed");
      const activeHolds = await client.query(
        "SELECT 1 FROM outbound.order_hold WHERE order_id = $1 AND released_at IS NULL LIMIT 1",
        [orderId],
      );
      if ((activeHolds.rowCount ?? 0) > 0)
        throw new RuleViolationError("an order with active holds cannot be packed");
      await client.query(
        `INSERT INTO outbound.pack_session
           (id, order_id, status, created_at, updated_at, created_by, updated_by, version)
         VALUES ($1, $2, 'OPEN', now(), now(), $3, $3, 1)`,
        [sessionId, orderId, by],
      );
    });
  }

  async addPackCarton(
    orderId: string,
    sessionId: string,
    expectedVersion: number,
    carton: OutboundPackCarton,
  ): Promise<OutboundOrderDetails> {
    return this.updatePackingSession(
      orderId,
      sessionId,
      expectedVersion,
      carton.createdBy,
      async (client) => {
        const { rows: orderRows } = await client.query<{
          status: OutboundOrder["status"];
        }>("SELECT status FROM outbound.sales_order WHERE id = $1", [orderId]);
        if (orderRows[0]?.status !== "PICKED")
          throw new RuleViolationError("only fully picked orders can be packed");
        const activeHolds = await client.query(
          "SELECT 1 FROM outbound.order_hold WHERE order_id = $1 AND released_at IS NULL LIMIT 1",
          [orderId],
        );
        if ((activeHolds.rowCount ?? 0) > 0)
          throw new RuleViolationError("an order with active holds cannot be packed");
        const { rows: typeRows } = await client.query<{ name: string }>(
          "SELECT name FROM outbound.carton_type WHERE code = $1 AND is_active = true",
          [carton.cartonTypeCode],
        );
        const cartonType = typeRows[0];
        if (!cartonType) throw new RuleViolationError("carton type does not exist or is inactive");
        const count = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM outbound.pack_carton WHERE session_id = $1",
          [sessionId],
        );
        if (Number(count.rows[0]?.count ?? 0) >= MAX_CARTONS)
          throw new RuleViolationError(`a packing session can have at most ${MAX_CARTONS} cartons`);
        if (carton.lines.length === 0)
          throw new RuleViolationError("a carton must contain at least one order line");

        const lineIds = carton.lines.map((line) => line.orderLineId);
        if (new Set(lineIds).size !== lineIds.length)
          throw new RuleViolationError("a carton cannot repeat an order line");
        const { rows: orderLineRows } = await client.query<{
          id: string;
          line_no: number;
          sku: string;
          picked_base_qty: number;
        }>(
          `SELECT id, line_no, sku, picked_base_qty
           FROM outbound.sales_order_line WHERE order_id = $1 AND id = ANY($2::uuid[])`,
          [orderId, lineIds],
        );
        if (orderLineRows.length !== carton.lines.length)
          throw new RuleViolationError("carton line does not belong to this order");
        const existing = await client.query<{
          order_line_id: string;
          quantity: string;
        }>(
          `SELECT l.order_line_id, sum(l.base_quantity)::text AS quantity
           FROM outbound.pack_carton_line l
           JOIN outbound.pack_carton c ON c.id = l.carton_id
          WHERE c.session_id = $1 AND l.order_line_id = ANY($2::uuid[])
          GROUP BY l.order_line_id`,
          [sessionId, lineIds],
        );
        const packed = new Map(
          existing.rows.map((row) => [row.order_line_id, Number(row.quantity)]),
        );
        const orderLines = new Map(orderLineRows.map((row) => [row.id, row]));
        for (const line of carton.lines) {
          const orderLine = orderLines.get(line.orderLineId);
          if (!orderLine || orderLine.line_no !== line.lineNo || orderLine.sku !== line.sku)
            throw new RuleViolationError("carton line does not belong to this order");
          if ((packed.get(line.orderLineId) ?? 0) + line.baseQuantity > orderLine.picked_base_qty)
            throw new RuleViolationError(
              `carton quantities cannot exceed the picked quantity for order line ${line.lineNo}`,
            );
        }

        await client.query(
          `INSERT INTO outbound.pack_carton
           (id, session_id, order_id, carton_type_code, carton_type_name, created_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            carton.id,
            sessionId,
            orderId,
            carton.cartonTypeCode,
            cartonType.name,
            carton.createdAt,
            carton.createdBy,
          ],
        );
        for (const line of carton.lines) {
          await client.query(
            `INSERT INTO outbound.pack_carton_line (carton_id, order_id, order_line_id, base_quantity)
           VALUES ($1, $2, $3, $4)`,
            [carton.id, orderId, line.orderLineId, line.baseQuantity],
          );
        }
      },
    );
  }

  async removePackCarton(
    orderId: string,
    sessionId: string,
    cartonId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updatePackingSession(orderId, sessionId, expectedVersion, by, async (client) => {
      await client.query("DELETE FROM outbound.pack_carton_line WHERE carton_id = $1", [cartonId]);
      const result = await client.query(
        "DELETE FROM outbound.pack_carton WHERE id = $1 AND session_id = $2",
        [cartonId, sessionId],
      );
      if (result.rowCount !== 1) throw new NotFoundError("carton");
    });
  }

  async getPackingContext(
    warehouseId: string,
    orderNumber: string,
    sessionId: string,
    transaction: DatabaseTransaction,
  ): Promise<PackingContext | null> {
    const db = transaction ?? this.pool;
    const lock = transaction ? "FOR UPDATE OF s, o" : "";
    const { rows } = await db.query<{ order_id: string }>(
      `SELECT o.id AS order_id FROM outbound.sales_order o
       JOIN outbound.pack_session s ON s.order_id = o.id
       WHERE o.warehouse_id = $1 AND o.number = $2 AND s.id = $3
       ${lock}`,
      [warehouseId, orderNumber, sessionId],
    );
    const row = rows[0];
    if (!row) return null;
    const order = await this.aggregate(db, row.order_id);
    const taskRows = await db.query<PickTaskRow>(
      `SELECT id, wave_id, order_id, order_number, order_line_id, line_no, reservation_id,
              sku, location_id, quantity, picked_quantity, status, version, issue_posted
         FROM outbound.pick_task WHERE order_id = $1 ORDER BY wave_id, line_no, id`,
      [row.order_id],
    );
    return { order, tasks: taskRows.rows.map(toPickTask) };
  }

  async closePackingSession(
    orderId: string,
    sessionId: string,
    expectedVersion: number,
    by: string | null,
    transaction: DatabaseTransaction,
  ): Promise<OutboundOrderDetails> {
    if (!transaction) throw new Error("packing confirmation requires a database transaction");
    const { rows: orderRows } = await transaction.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const orderRow = orderRows[0];
    if (!orderRow) throw new NotFoundError("order");
    const order = toOrder(orderRow);
    if (order.status !== "PICKED")
      throw new RuleViolationError("only fully picked orders can be packed");
    const activeHolds = await transaction.query(
      "SELECT 1 FROM outbound.order_hold WHERE order_id = $1 AND released_at IS NULL LIMIT 1",
      [orderId],
    );
    if ((activeHolds.rowCount ?? 0) > 0)
      throw new RuleViolationError("an order with active holds cannot be packed");
    const { rows: sessionRows } = await transaction.query<PackingSessionRow>(
      `SELECT id, order_id, status, created_at, updated_at, created_by, updated_by,
              closed_at, closed_by, version
         FROM outbound.pack_session WHERE id = $1 AND order_id = $2 FOR UPDATE`,
      [sessionId, orderId],
    );
    const session = sessionRows[0];
    if (!session) throw new NotFoundError("packing session");
    if (session.version !== expectedVersion)
      throw new ConflictError(
        `the packing session was changed by someone else (expected version ${expectedVersion}, found ${session.version})`,
      );
    if (session.status !== "OPEN")
      throw new RuleViolationError("only an open packing session can be closed");
    const totals = await transaction.query<{
      line_id: string;
      picked_base_qty: number;
      packed_base_qty: string;
    }>(
      `SELECT l.id AS line_id, l.picked_base_qty,
              COALESCE(sum(pcl.base_quantity), 0)::text AS packed_base_qty
         FROM outbound.sales_order_line l
         LEFT JOIN outbound.pack_carton_line pcl ON pcl.order_line_id = l.id
         LEFT JOIN outbound.pack_carton pc
           ON pc.id = pcl.carton_id AND pc.session_id = $2
        WHERE l.order_id = $1
        GROUP BY l.id, l.picked_base_qty`,
      [orderId, sessionId],
    );
    if (totals.rowCount === 0)
      throw new RuleViolationError("an order needs at least one line to be packed");
    if (totals.rows.some((row) => Number(row.packed_base_qty) !== row.picked_base_qty))
      throw new RuleViolationError("carton quantities must match all picked order quantities");
    const { rowCount: cartonCount } = await transaction.query(
      `SELECT 1 FROM outbound.pack_carton c
        WHERE c.session_id = $1
          AND NOT EXISTS (SELECT 1 FROM outbound.pack_carton_line l WHERE l.carton_id = c.id)
        LIMIT 1`,
      [sessionId],
    );
    if ((cartonCount ?? 0) > 0)
      throw new RuleViolationError("every carton must contain at least one order line");
    const { rowCount: anyCarton } = await transaction.query(
      "SELECT 1 FROM outbound.pack_carton WHERE session_id = $1 LIMIT 1",
      [sessionId],
    );
    if ((anyCarton ?? 0) === 0)
      throw new RuleViolationError("a packing session needs at least one carton");

    await transaction.query(
      `UPDATE outbound.pick_task
          SET issue_posted = true
        WHERE order_id = $1 AND picked_quantity > 0 AND issue_posted = false`,
      [orderId],
    );
    await transaction.query(
      `UPDATE outbound.pack_session
          SET status = 'CLOSED', closed_at = now(), closed_by = $3, updated_at = now(),
              updated_by = $3, version = version + 1
        WHERE id = $1 AND version = $2 AND status = 'OPEN'`,
      [sessionId, expectedVersion, by],
    );
    await this.changeStatus(transaction, order, "PACKED", "Packing session closed", by, null);
    return this.aggregate(transaction, orderId);
  }

  async shipOrder(
    orderId: string,
    expectedVersion: number,
    shipment: OutboundShipment,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (order.status !== "PACKED")
        throw new RuleViolationError("only packed orders can be shipped");
      if (shipment.orderId !== orderId)
        throw new RuleViolationError("shipment does not match the packed order");
      await client.query(
        `INSERT INTO outbound.shipment (id, order_id, carrier, tracking, shipped_at, shipped_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          shipment.id,
          shipment.orderId,
          shipment.carrier,
          shipment.tracking,
          shipment.shippedAt,
          shipment.shippedBy,
        ],
      );
      await this.changeStatus(client, order, "SHIPPED", "Order shipped", shipment.shippedBy, null);
    });
  }

  async changeFulfillmentStatus(
    orderId: string,
    expectedVersion: number,
    status: "ALLOCATED" | "BACKORDERED",
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (!["OPEN", "BACKORDERED"].includes(order.status))
        throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be allocated`);
      if (status === order.status) {
        await this.bump(client, order, by);
      } else {
        await this.changeStatus(
          client,
          order,
          status,
          status === "ALLOCATED" ? "Stock allocated" : "Order backordered",
          by,
        );
      }
    });
  }

  async createPickWave(
    wave: PickWave,
    orders: PickWaveOrderVersion[],
    tasks: PickTask[],
  ): Promise<PickWaveDetails> {
    if (orders.length === 0 || tasks.length === 0)
      throw new RuleViolationError("a pick wave needs allocated orders and pick tasks");
    const orderIds = orders.map((order) => order.orderId);
    if (new Set(orderIds).size !== orderIds.length)
      throw new RuleViolationError("an order can only be listed once in a pick wave");

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order
         WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [orderIds],
      );
      const currentOrders = new Map(rows.map((row) => [row.id, toOrder(row)]));
      for (const assignment of orders) {
        const order = currentOrders.get(assignment.orderId);
        if (!order) throw new NotFoundError("order");
        if (order.number !== assignment.orderNumber || order.warehouseId !== wave.warehouseId)
          throw new RuleViolationError("an order does not belong to this warehouse");
        if (order.version !== assignment.expectedVersion)
          throw new ConflictError(
            `the order was changed by someone else (expected version ${assignment.expectedVersion}, found ${order.version})`,
          );
        if (order.status !== "ALLOCATED")
          throw new RuleViolationError("only allocated orders can enter a pick wave");
      }

      const activeHolds = await client.query<{ order_id: string }>(
        `SELECT DISTINCT order_id FROM outbound.order_hold
         WHERE order_id = ANY($1::uuid[]) AND released_at IS NULL`,
        [orderIds],
      );
      if (activeHolds.rowCount)
        throw new RuleViolationError("an order with active holds cannot enter a pick wave");

      const { rows: lineRows } = await client.query<LineRow>(
        `SELECT id, order_id, line_no, sku, uom, ordered_qty, ordered_base_qty, picked_base_qty,
                created_at, created_by
         FROM outbound.sales_order_line WHERE order_id = ANY($1::uuid[])`,
        [orderIds],
      );
      const orderLines = new Map<string, LineRow[]>();
      for (const line of lineRows) {
        const lines = orderLines.get(line.order_id) ?? [];
        lines.push(line);
        orderLines.set(line.order_id, lines);
      }
      const taskIds = new Set<string>();
      const reservations = new Set<string>();
      const taskQuantities = new Map<string, number>();
      for (const task of tasks) {
        const order = currentOrders.get(task.orderId);
        const line = orderLines
          .get(task.orderId)
          ?.find((candidate) => candidate.id === task.orderLineId);
        if (
          !order ||
          task.waveId !== wave.id ||
          task.orderNumber !== order.number ||
          !line ||
          task.lineNo !== line.line_no ||
          task.sku !== line.sku ||
          !Number.isSafeInteger(task.quantity) ||
          task.quantity < 1 ||
          !task.locationId ||
          task.pickedQuantity !== 0 ||
          task.status !== "OPEN" ||
          taskIds.has(task.id) ||
          reservations.has(task.reservationId)
        )
          throw new RuleViolationError("pick task does not match an allocated order line");
        taskIds.add(task.id);
        reservations.add(task.reservationId);
        const key = `${task.orderId}:${task.orderLineId}`;
        taskQuantities.set(key, (taskQuantities.get(key) ?? 0) + task.quantity);
      }
      for (const orderId of currentOrders.keys()) {
        for (const line of orderLines.get(orderId) ?? []) {
          if (
            (taskQuantities.get(`${orderId}:${line.id}`) ?? 0) !==
            line.ordered_base_qty - line.picked_base_qty
          )
            throw new RuleViolationError("pick tasks must cover each order line exactly");
        }
      }

      await client.query(
        `INSERT INTO outbound.pick_wave (id, warehouse_id, number, status, created_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [wave.id, wave.warehouseId, wave.number, wave.status, wave.createdAt, wave.createdBy],
      );
      for (const assignment of orders) {
        const order = currentOrders.get(assignment.orderId);
        if (!order) throw new NotFoundError("order");
        await client.query(
          `INSERT INTO outbound.pick_wave_order (wave_id, order_id, order_number)
           VALUES ($1, $2, $3)`,
          [wave.id, order.id, order.number],
        );
        await client.query(
          `UPDATE outbound.sales_order
           SET status = 'PICKING', status_before_hold = NULL, updated_at = now(),
               updated_by = $2, version = version + 1
           WHERE id = $1`,
          [order.id, wave.createdBy],
        );
        await client.query(
          `INSERT INTO outbound.order_status_history
           (id, order_id, from_status, to_status, reason, changed_at, changed_by)
           VALUES ($1, $2, 'ALLOCATED', 'PICKING', 'Pick wave released', $3, $4)`,
          [newId(), order.id, wave.createdAt, wave.createdBy],
        );
      }
      for (const task of tasks) {
        await client.query(
          `INSERT INTO outbound.pick_task
           (id, wave_id, order_id, order_line_id, reservation_id, order_number, line_no,
            sku, location_id, quantity, picked_quantity, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            task.id,
            task.waveId,
            task.orderId,
            task.orderLineId,
            task.reservationId,
            task.orderNumber,
            task.lineNo,
            task.sku,
            task.locationId,
            task.quantity,
            task.pickedQuantity,
            task.status,
          ],
        );
      }
      const details = await this.aggregatePickWave(client, wave.id);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      return translatePickWaveError(error);
    } finally {
      client.release();
    }
  }

  async getPickWave(
    warehouseId: string,
    number: string,
    transaction?: DatabaseTransaction,
  ): Promise<PickWaveDetails | null> {
    if (transaction) {
      const { rows } = await transaction.query<PickWaveRow>(
        `SELECT id, warehouse_id, number, status, created_at, created_by
         FROM outbound.pick_wave WHERE warehouse_id = $1 AND number = $2`,
        [warehouseId, number],
      );
      return rows[0] ? this.aggregatePickWave(transaction, rows[0].id) : null;
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { rows } = await client.query<PickWaveRow>(
        `SELECT id, warehouse_id, number, status, created_at, created_by
         FROM outbound.pick_wave WHERE warehouse_id = $1 AND number = $2`,
        [warehouseId, number],
      );
      if (!rows[0]) {
        await client.query("COMMIT");
        return null;
      }
      const details = await this.aggregatePickWave(client, rows[0].id);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async listPickWaves(filter: PickWaveFilter) {
    const { rows } = await this.pool.query<PickWaveRow>(
      `SELECT id, warehouse_id, number, status, created_at, created_by
       FROM outbound.pick_wave
       WHERE warehouse_id = $1 AND ($2::text IS NULL OR number > $2)
       ORDER BY number LIMIT $3`,
      [filter.warehouseId, filter.after ?? null, filter.limit + 1],
    );
    const hasMore = rows.length > filter.limit;
    const pageRows = hasMore ? rows.slice(0, filter.limit) : rows;
    return {
      items: pageRows.map(toPickWave),
      nextAfter: hasMore ? (pageRows[pageRows.length - 1]?.number ?? null) : null,
    };
  }

  async getPickTaskForConfirmation(
    warehouseId: string,
    waveNumber: string,
    taskId: string,
    transaction: DatabaseTransaction,
  ): Promise<PickTaskConfirmationContext | null> {
    const database = transaction ?? this.pool;
    const lock = transaction ? "FOR UPDATE OF t, w, o" : "";
    const { rows } = await database.query<{ wave_id: string; order_id: string }>(
      `SELECT t.wave_id, t.order_id
       FROM outbound.pick_task t
       JOIN outbound.pick_wave w ON w.id = t.wave_id
       JOIN outbound.sales_order o ON o.id = t.order_id
       WHERE w.warehouse_id = $1 AND w.number = $2 AND t.id = $3
       ${lock}`,
      [warehouseId, waveNumber, taskId],
    );
    const row = rows[0];
    if (!row) return null;
    const wave = await this.aggregatePickWave(database, row.wave_id);
    const order = await this.aggregate(database, row.order_id);
    const task = wave.pickList.find((candidate) => candidate.id === taskId);
    if (!task) throw new Error("pick task disappeared while reading its confirmation context");
    return { wave, task, order };
  }

  async confirmPickTask(
    taskId: string,
    expectedVersion: number,
    pickedQuantity: number,
    by: string | null,
    transaction: DatabaseTransaction,
  ): Promise<PickWaveDetails> {
    if (!transaction) throw new Error("pick confirmation requires a database transaction");
    const { rows } = await transaction.query<{
      wave_id: string;
      order_id: string;
      order_line_id: string;
      task_quantity: number;
      task_status: PickTask["status"];
      task_version: number;
      order_status: OutboundOrder["status"];
      wave_status: PickWave["status"];
    }>(
      `SELECT t.wave_id, t.order_id, t.order_line_id, t.quantity AS task_quantity,
              t.status AS task_status, t.version AS task_version, o.status AS order_status,
              w.status AS wave_status
       FROM outbound.pick_task t
       JOIN outbound.pick_wave w ON w.id = t.wave_id
       JOIN outbound.sales_order o ON o.id = t.order_id
       WHERE t.id = $1
       FOR UPDATE OF t, w, o`,
      [taskId],
    );
    const current = rows[0];
    if (!current) throw new NotFoundError("pick task");
    if (current.task_version !== expectedVersion)
      throw new ConflictError(
        `the pick task was changed by someone else (expected version ${expectedVersion}, found ${current.task_version})`,
      );
    if (
      current.wave_status !== "RELEASED" ||
      current.task_status !== "OPEN" ||
      current.order_status !== "PICKING"
    )
      throw new RuleViolationError("only open tasks in a released wave can be confirmed");
    if (
      !Number.isSafeInteger(pickedQuantity) ||
      pickedQuantity < 0 ||
      pickedQuantity > current.task_quantity
    )
      throw new RuleViolationError(
        "picked quantity must be between zero and the allocated quantity",
      );

    const lineUpdate = await transaction.query(
      `UPDATE outbound.sales_order_line
          SET picked_base_qty = picked_base_qty + $3
        WHERE id = $1 AND order_id = $2
          AND picked_base_qty + $3 <= ordered_base_qty`,
      [current.order_line_id, current.order_id, pickedQuantity],
    );
    if (lineUpdate.rowCount !== 1)
      throw new RuleViolationError("picked quantity exceeds the order line remainder");

    const taskUpdate = await transaction.query(
      `UPDATE outbound.pick_task
          SET picked_quantity = $3, status = 'COMPLETE', version = version + 1
        WHERE id = $1 AND version = $2 AND status = 'OPEN'`,
      [taskId, expectedVersion, pickedQuantity],
    );
    if (taskUpdate.rowCount !== 1)
      throw new ConflictError("the pick task was changed by someone else");

    const { rows: orderRows } = await transaction.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order WHERE id = $1`,
      [current.order_id],
    );
    const orderRow = orderRows[0];
    if (!orderRow) throw new NotFoundError("order");
    const order = toOrder(orderRow);
    const unfinishedOrderTasks = await transaction.query(
      `SELECT 1 FROM outbound.pick_task
        WHERE wave_id = $1 AND order_id = $2 AND status <> 'COMPLETE' LIMIT 1`,
      [current.wave_id, current.order_id],
    );
    if (unfinishedOrderTasks.rowCount === 0) {
      const { rows: lineRows } = await transaction.query<{
        fully_picked: boolean;
      }>(
        `SELECT COALESCE(bool_and(picked_base_qty = ordered_base_qty), false) AS fully_picked
           FROM outbound.sales_order_line WHERE order_id = $1`,
        [current.order_id],
      );
      const fullyPicked = lineRows[0]?.fully_picked ?? false;
      await this.changeStatus(
        transaction,
        order,
        fullyPicked ? "PICKED" : "BACKORDERED",
        fullyPicked ? "All items picked" : "Pick confirmed short",
        by,
        null,
      );
      await transaction.query(
        `UPDATE outbound.pick_wave_order SET completed_at = now()
          WHERE wave_id = $1 AND order_id = $2 AND completed_at IS NULL`,
        [current.wave_id, current.order_id],
      );
    } else {
      await this.bump(transaction, order, by);
    }

    const unfinishedWaveTasks = await transaction.query(
      `SELECT 1 FROM outbound.pick_task WHERE wave_id = $1 AND status <> 'COMPLETE' LIMIT 1`,
      [current.wave_id],
    );
    if (unfinishedWaveTasks.rowCount === 0)
      await transaction.query("UPDATE outbound.pick_wave SET status = 'COMPLETED' WHERE id = $1", [
        current.wave_id,
      ]);
    const { rows: waveRows } = await transaction.query<PickWaveRow>(
      "SELECT id, warehouse_id, number, status, created_at, created_by FROM outbound.pick_wave WHERE id = $1",
      [current.wave_id],
    );
    if (!waveRows[0]) throw new NotFoundError("pick wave");
    return this.aggregatePickWave(transaction, waveRows[0].id);
  }

  private async updatePackingSession(
    orderId: string,
    sessionId: string,
    expectedVersion: number,
    by: string | null,
    update: (client: PoolClient) => Promise<void>,
  ): Promise<OutboundOrderDetails> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{
        status: OutboundPackingSession["status"];
        version: number;
        order_status: OutboundOrder["status"];
      }>(
        `SELECT s.status, s.version, o.status AS order_status
           FROM outbound.pack_session s
           JOIN outbound.sales_order o ON o.id = s.order_id
          WHERE s.id = $1 AND s.order_id = $2
          FOR UPDATE OF s, o`,
        [sessionId, orderId],
      );
      const session = rows[0];
      if (!session) throw new NotFoundError("packing session");
      if (session.version !== expectedVersion)
        throw new ConflictError(
          `the packing session was changed by someone else (expected version ${expectedVersion}, found ${session.version})`,
        );
      if (session.status !== "OPEN")
        throw new RuleViolationError("a closed packing session cannot be changed");
      if (session.order_status !== "PICKED")
        throw new RuleViolationError("only fully picked orders can be packed");
      const activeHolds = await client.query(
        "SELECT 1 FROM outbound.order_hold WHERE order_id = $1 AND released_at IS NULL LIMIT 1",
        [orderId],
      );
      if ((activeHolds.rowCount ?? 0) > 0)
        throw new RuleViolationError("an order with active holds cannot be packed");
      await update(client);
      const { rowCount } = await client.query(
        `UPDATE outbound.pack_session
            SET updated_at = now(), updated_by = $3, version = version + 1
          WHERE id = $1 AND version = $2 AND status = 'OPEN'`,
        [sessionId, expectedVersion, by],
      );
      if (rowCount !== 1)
        throw new ConflictError("the packing session was changed by someone else");
      const details = await this.aggregate(client, orderId);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      return translate(error);
    } finally {
      client.release();
    }
  }

  private async updateTransaction(
    orderId: string,
    expectedVersion: number,
    update: (client: PoolClient, order: OutboundOrder) => Promise<void>,
  ): Promise<OutboundOrderDetails> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order WHERE id = $1 FOR UPDATE`,
        [orderId],
      );
      const row = rows[0];
      if (!row) throw new NotFoundError("order");
      const order = toOrder(row);
      if (order.version !== expectedVersion) throw new StaleVersion();
      await update(client, order);
      const details = await this.aggregate(client, orderId);
      await client.query("COMMIT");
      return details;
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof StaleVersion) {
        const { rows } = await this.pool.query<{ version: number }>(
          "SELECT version FROM outbound.sales_order WHERE id = $1",
          [orderId],
        );
        if (!rows[0]) throw new NotFoundError("order");
        throw new ConflictError(
          `the order was changed by someone else (expected version ${expectedVersion}, found ${rows[0].version})`,
        );
      }
      return translate(error);
    } finally {
      client.release();
    }
  }

  private async bump(client: PoolClient, order: OutboundOrder, by: string | null) {
    await client.query(
      `UPDATE outbound.sales_order
       SET updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1`,
      [order.id, by],
    );
  }

  private async changeStatus(
    client: PoolClient,
    order: OutboundOrder,
    toStatus: OutboundOrder["status"],
    reason: string,
    by: string | null,
    statusBeforeHold: OutboundOrder["statusBeforeHold"] = order.statusBeforeHold,
  ) {
    await client.query(
      `UPDATE outbound.sales_order
       SET status = $2, status_before_hold = $3, updated_at = now(), updated_by = $4,
       version = version + 1 WHERE id = $1`,
      [order.id, toStatus, statusBeforeHold, by],
    );
    await client.query(
      `INSERT INTO outbound.order_status_history
       (id, order_id, from_status, to_status, reason, changed_at, changed_by)
       VALUES ($1, $2, $3, $4, $5, now(), $6)`,
      [newId(), order.id, order.status, toStatus, reason, by],
    );
  }

  private async aggregate(
    db: Pick<Pool, "query"> | PoolClient,
    orderId: string,
  ): Promise<OutboundOrderDetails> {
    const { rows: orderRows } = await db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM outbound.sales_order WHERE id = $1`,
      [orderId],
    );
    const orderRow = orderRows[0];
    if (!orderRow) throw new NotFoundError("order");
    const lineRows = await db.query<LineRow>(
      `SELECT id, order_id, line_no, sku, uom, ordered_qty, ordered_base_qty, picked_base_qty,
              created_at, created_by
       FROM outbound.sales_order_line WHERE order_id = $1 ORDER BY line_no`,
      [orderId],
    );
    const statusRows = await db.query<StatusRow>(
      `SELECT id, order_id, from_status, to_status, reason, changed_at, changed_by
       FROM outbound.order_status_history WHERE order_id = $1 ORDER BY sequence_no`,
      [orderId],
    );
    const holdRows = await db.query<HoldRow>(
      `SELECT id, order_id, reason, created_at, created_by, released_at, released_by
       FROM outbound.order_hold WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    const shipmentRows = await db.query<ShipmentRow>(
      `SELECT id, order_id, carrier, tracking, shipped_at, shipped_by
         FROM outbound.shipment WHERE order_id = $1`,
      [orderId],
    );
    const packingSession = await this.aggregatePackingSession(db, orderId);
    return {
      ...toOrder(orderRow),
      lines: lineRows.rows.map(toLine),
      statusHistory: statusRows.rows.map(toStatus),
      holds: holdRows.rows.map(toHold),
      allocations: [],
      packingSession,
      shipment: shipmentRows.rows[0] ? toShipment(shipmentRows.rows[0]) : null,
    };
  }

  private async aggregatePackingSession(
    db: Pick<Pool, "query"> | PoolClient,
    orderId: string,
  ): Promise<OutboundPackingSession | null> {
    const { rows: sessionRows } = await db.query<PackingSessionRow>(
      `SELECT id, order_id, status, created_at, updated_at, created_by, updated_by,
              closed_at, closed_by, version
         FROM outbound.pack_session WHERE order_id = $1`,
      [orderId],
    );
    const sessionRow = sessionRows[0];
    if (!sessionRow) return null;
    const { rows: cartonRows } = await db.query<PackCartonRow>(
      `SELECT id, session_id, carton_type_code, carton_type_name, created_at, created_by
         FROM outbound.pack_carton WHERE session_id = $1 ORDER BY created_at, id`,
      [sessionRow.id],
    );
    let lines: PackCartonLineRow[] = [];
    if (cartonRows.length > 0) {
      const { rows } = await db.query<PackCartonLineRow>(
        `SELECT pcl.carton_id, pcl.order_line_id, sol.line_no, sol.sku, pcl.base_quantity
           FROM outbound.pack_carton_line pcl
           JOIN outbound.sales_order_line sol ON sol.id = pcl.order_line_id
          WHERE pcl.carton_id = ANY($1::uuid[])
          ORDER BY sol.line_no`,
        [cartonRows.map((carton) => carton.id)],
      );
      lines = rows;
    }
    const linesByCarton = new Map<string, OutboundPackCartonLine[]>();
    for (const line of lines) {
      const cartonLines = linesByCarton.get(line.carton_id) ?? [];
      cartonLines.push({
        orderLineId: line.order_line_id,
        lineNo: line.line_no,
        sku: line.sku,
        baseQuantity: line.base_quantity,
      });
      linesByCarton.set(line.carton_id, cartonLines);
    }
    const cartons: OutboundPackCarton[] = cartonRows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      cartonTypeCode: row.carton_type_code,
      cartonTypeName: row.carton_type_name,
      createdAt: row.created_at,
      createdBy: row.created_by,
      lines: linesByCarton.get(row.id) ?? [],
    }));
    return toPackingSession(sessionRow, cartons);
  }

  private async aggregatePickWave(
    db: Pick<Pool, "query"> | PoolClient,
    waveId: string,
  ): Promise<PickWaveDetails> {
    const { rows: waveRows } = await db.query<PickWaveRow>(
      `SELECT id, warehouse_id, number, status, created_at, created_by
       FROM outbound.pick_wave WHERE id = $1`,
      [waveId],
    );
    const waveRow = waveRows[0];
    if (!waveRow) throw new NotFoundError("pick wave");
    const orderRows = await db.query<PickWaveOrderRow>(
      `SELECT o.id, p.order_number AS number, o.customer_code,
              o.required_ship_date::text AS required_ship_date
       FROM outbound.pick_wave_order p
       JOIN outbound.sales_order o ON o.id = p.order_id
       WHERE p.wave_id = $1 ORDER BY p.order_number`,
      [waveId],
    );
    const taskRows = await db.query<PickTaskRow>(
      `SELECT id, wave_id, order_id, order_number, order_line_id, line_no, reservation_id,
              sku, location_id, quantity, picked_quantity, status, version, issue_posted
       FROM outbound.pick_task WHERE wave_id = $1
       ORDER BY location_id, sku, order_number, line_no`,
      [waveId],
    );
    return {
      ...toPickWave(waveRow),
      orders: orderRows.rows.map(toPickWaveOrder),
      pickList: taskRows.rows.map(toPickTask),
    };
  }
}
