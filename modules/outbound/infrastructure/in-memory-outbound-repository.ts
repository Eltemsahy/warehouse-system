import type { OrderFilter, OrderPage, OutboundRepository } from "../application/ports.js";
import { ConflictError, NotFoundError, RuleViolationError } from "../domain/errors.js";
import type {
  OrderHold,
  OrderStatusChange,
  OutboundOrder,
  OutboundOrderDetails,
  OutboundOrderLine,
} from "../domain/model.js";
import { newId } from "../../../shared/kernel/index.js";

const copy = <T>(value: T): T => structuredClone(value);

export class InMemoryOutboundRepository implements OutboundRepository {
  private readonly orders = new Map<string, OutboundOrder>();
  private readonly lines = new Map<string, OutboundOrderLine[]>();
  private readonly history = new Map<string, OrderStatusChange[]>();
  private readonly holds = new Map<string, OrderHold[]>();
  private readonly allocationLocks = new Map<string, Promise<void>>();
  private sequence = 0;

  async withAllocationLock<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.allocationLocks.get(orderId) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.allocationLocks.set(orderId, current);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.allocationLocks.get(orderId) === current) this.allocationLocks.delete(orderId);
    }
  }

  async nextOrderNumber(): Promise<string> {
    this.sequence += 1;
    return `OB-${String(this.sequence).padStart(8, "0")}`;
  }

  async insertOrder(
    order: OutboundOrder,
    lines: OutboundOrderLine[],
  ): Promise<OutboundOrderDetails> {
    this.checkExternalRef(order);
    this.orders.set(order.id, copy(order));
    this.lines.set(order.id, copy(lines));
    this.history.set(order.id, [
      {
        id: newId(),
        orderId: order.id,
        fromStatus: null,
        toStatus: order.status,
        reason: "Order created",
        changedAt: order.createdAt,
        changedBy: order.createdBy,
      },
    ]);
    this.holds.set(order.id, []);
    return this.aggregate(order.id);
  }

  async getOrder(warehouseId: string, number: string): Promise<OutboundOrderDetails | null> {
    const order = [...this.orders.values()].find(
      (candidate) => candidate.warehouseId === warehouseId && candidate.number === number,
    );
    return order ? this.aggregate(order.id) : null;
  }

  async listOrders(filter: OrderFilter): Promise<OrderPage> {
    const rows = [...this.orders.values()]
      .filter((order) => order.warehouseId === filter.warehouseId)
      .filter((order) => filter.status === undefined || order.status === filter.status)
      .filter(
        (order) => filter.customerCode === undefined || order.customerCode === filter.customerCode,
      )
      .filter((order) => filter.after === undefined || order.number > filter.after)
      .sort((a, b) => a.number.localeCompare(b.number));
    const items = rows.slice(0, filter.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > filter.limit && last ? last.number : null };
  }

  async addHold(
    orderId: string,
    hold: OrderHold,
    expectedVersion: number,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    if (["CANCELLED", "SHIPPED"].includes(order.status))
      throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be put on hold`);
    const now = new Date();
    this.holds.get(orderId)!.push(copy(hold));
    if (order.status !== "ON_HOLD") {
      this.recordStatus(order, "ON_HOLD", hold.reason, hold.createdBy, now, order.status);
    } else {
      this.bump(order, hold.createdBy, now);
    }
    return this.aggregate(orderId);
  }

  async releaseHold(
    orderId: string,
    holdId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    const hold = this.holds.get(orderId)!.find((candidate) => candidate.id === holdId);
    if (!hold || hold.releasedAt !== null) throw new NotFoundError("active hold");
    const now = new Date();
    hold.releasedAt = now;
    hold.releasedBy = by;
    const stillHeld = this.holds.get(orderId)!.some((candidate) => candidate.releasedAt === null);
    if (!stillHeld && order.status === "ON_HOLD")
      this.recordStatus(
        order,
        order.statusBeforeHold ?? "OPEN",
        "All holds released",
        by,
        now,
        null,
      );
    else this.bump(order, by, now);
    return this.aggregate(orderId);
  }

  async cancelOrder(
    orderId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    if (order.status === "CANCELLED") return this.aggregate(orderId);
    if (!["OPEN", "ON_HOLD", "ALLOCATED", "BACKORDERED"].includes(order.status))
      throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be cancelled`);
    const now = new Date();
    for (const hold of this.holds.get(orderId)!) {
      if (hold.releasedAt === null) {
        hold.releasedAt = now;
        hold.releasedBy = by;
      }
    }
    this.recordStatus(order, "CANCELLED", "Order cancelled", by, now, null);
    return this.aggregate(orderId);
  }

  private requireVersion(orderId: string, expectedVersion: number): OutboundOrder {
    const order = this.orders.get(orderId);
    if (!order) throw new NotFoundError("order");
    if (order.version !== expectedVersion) {
      throw new ConflictError(
        `the order was changed by someone else (expected version ${expectedVersion}, found ${order.version})`,
      );
    }
    return order;
  }

  private bump(order: OutboundOrder, by: string | null, at: Date) {
    this.orders.set(order.id, {
      ...order,
      updatedBy: by,
      updatedAt: at,
      version: order.version + 1,
    });
  }

  private recordStatus(
    order: OutboundOrder,
    toStatus: OutboundOrder["status"],
    reason: string,
    by: string | null,
    at: Date,
    statusBeforeHold: OutboundOrder["statusBeforeHold"] = order.statusBeforeHold,
  ) {
    this.orders.set(order.id, {
      ...order,
      status: toStatus,
      statusBeforeHold,
      updatedBy: by,
      updatedAt: at,
      version: order.version + 1,
    });
    const changes = this.history.get(order.id)!;
    changes.push({
      id: newId(),
      orderId: order.id,
      fromStatus: order.status,
      toStatus,
      reason,
      changedAt: at,
      changedBy: by,
    });
  }

  private checkExternalRef(order: OutboundOrder) {
    if (
      order.externalRef &&
      [...this.orders.values()].some(
        (existing) =>
          existing.id !== order.id &&
          existing.warehouseId === order.warehouseId &&
          existing.customerCode === order.customerCode &&
          existing.externalRef === order.externalRef &&
          existing.status !== "CANCELLED",
      )
    ) {
      throw new ConflictError("an active order with this external reference already exists");
    }
  }

  private aggregate(orderId: string): OutboundOrderDetails {
    const order = this.orders.get(orderId);
    if (!order) throw new NotFoundError("order");
    return {
      ...copy(order),
      lines: copy(this.lines.get(orderId) ?? []),
      statusHistory: copy(this.history.get(orderId) ?? []),
      holds: copy(this.holds.get(orderId) ?? []),
      allocations: [],
    };
  }

  async changeFulfillmentStatus(
    orderId: string,
    expectedVersion: number,
    status: "ALLOCATED" | "BACKORDERED",
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    if (!["OPEN", "BACKORDERED"].includes(order.status))
      throw new RuleViolationError(`a ${order.status.toLowerCase()} order cannot be allocated`);
    if (status === order.status) {
      this.bump(order, by, new Date());
    } else {
      this.recordStatus(
        order,
        status,
        status === "ALLOCATED" ? "Stock allocated" : "Order backordered",
        by,
        new Date(),
      );
    }
    return this.aggregate(orderId);
  }
}
