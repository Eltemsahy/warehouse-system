import type { Pool, PoolClient } from "pg";
import { newId } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type {
  OrderFilter,
  OrderPage,
  OutboundRepository,
  PickWaveFilter,
  PickWaveOrderVersion,
} from "../application/ports.js";
import { ConflictError, NotFoundError, RuleViolationError } from "../domain/errors.js";
import type {
  OrderHold,
  OrderStatusChange,
  OutboundOrder,
  OutboundOrderDetails,
  OutboundOrderLine,
  PickTask,
  PickWave,
  PickWaveDetails,
  PickWaveOrder,
  PickTaskConfirmationContext,
  OutboundShipment,
} from "../domain/model.js";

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
});

const first = <T>(rows: T[]): T => {
  const row = rows[0];
  if (!row) throw new Error("expected the statement to return a row");
  return row;
};

class StaleVersion extends Error {}

function translate(error: unknown): never {
  const pgError = error as { code?: string };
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

  async packOrder(
    orderId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    return this.updateTransaction(orderId, expectedVersion, async (client, order) => {
      if (order.status !== "PICKED")
        throw new RuleViolationError("only fully picked orders can be packed");
      await this.changeStatus(client, order, "PACKED", "Order packed", by, null);
    });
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
    return {
      ...toOrder(orderRow),
      lines: lineRows.rows.map(toLine),
      statusHistory: statusRows.rows.map(toStatus),
      holds: holdRows.rows.map(toHold),
      allocations: [],
      shipment: shipmentRows.rows[0] ? toShipment(shipmentRows.rows[0]) : null,
    };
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
              sku, location_id, quantity, picked_quantity, status, version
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
