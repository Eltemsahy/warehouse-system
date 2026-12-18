import type {
  OrderFilter,
  OrderPage,
  OutboundRepository,
  PickWaveFilter,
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
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import { newId } from "../../../shared/kernel/index.js";

const copy = <T>(value: T): T => structuredClone(value);

export class InMemoryOutboundRepository implements OutboundRepository {
  private readonly orders = new Map<string, OutboundOrder>();
  private readonly lines = new Map<string, OutboundOrderLine[]>();
  private readonly history = new Map<string, OrderStatusChange[]>();
  private readonly holds = new Map<string, OrderHold[]>();
  private readonly shipments = new Map<string, OutboundShipment>();
  private readonly allocationLocks = new Map<string, Promise<void>>();
  private readonly waves = new Map<string, PickWave>();
  private readonly waveOrders = new Map<string, PickWaveOrder[]>();
  private readonly pickTasks = new Map<string, PickTask[]>();
  private readonly orderWaves = new Map<string, string>();
  private sequence = 0;
  private waveSequence = 0;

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

  async nextPickWaveNumber(): Promise<string> {
    this.waveSequence += 1;
    return `WV-${String(this.waveSequence).padStart(8, "0")}`;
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
    if ((this.lines.get(orderId) ?? []).some((line) => line.pickedBaseQty > 0))
      throw new RuleViolationError("an order with confirmed picks cannot be cancelled");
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

  async packOrder(
    orderId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    if (order.status !== "PICKED")
      throw new RuleViolationError("only fully picked orders can be packed");
    this.recordStatus(order, "PACKED", "Order packed", by, new Date(), null);
    return this.aggregate(orderId);
  }

  async shipOrder(
    orderId: string,
    expectedVersion: number,
    shipment: OutboundShipment,
  ): Promise<OutboundOrderDetails> {
    const order = this.requireVersion(orderId, expectedVersion);
    if (order.status !== "PACKED")
      throw new RuleViolationError("only packed orders can be shipped");
    if (shipment.orderId !== orderId || this.shipments.has(orderId))
      throw new RuleViolationError("shipment does not match the packed order");
    this.shipments.set(orderId, copy(shipment));
    this.recordStatus(
      order,
      "SHIPPED",
      "Order shipped",
      shipment.shippedBy,
      shipment.shippedAt,
      null,
    );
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
      shipment: copy(this.shipments.get(orderId) ?? null),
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

  async createPickWave(
    wave: PickWave,
    orders: Array<{ orderId: string; orderNumber: string; expectedVersion: number }>,
    tasks: PickTask[],
  ): Promise<PickWaveDetails> {
    if (
      this.waves.has(wave.id) ||
      [...this.waves.values()].some((row) => row.number === wave.number)
    )
      throw new ConflictError("pick wave already exists");
    if (orders.length === 0 || tasks.length === 0)
      throw new RuleViolationError("a pick wave needs allocated orders and pick tasks");

    const members = new Map<string, OutboundOrder>();
    for (const assignment of orders) {
      if (members.has(assignment.orderId) || this.orderWaves.has(assignment.orderId))
        throw new RuleViolationError("an order can belong to only one pick wave");
      const order = this.orders.get(assignment.orderId);
      if (!order) throw new NotFoundError("order");
      if (order.number !== assignment.orderNumber || order.warehouseId !== wave.warehouseId)
        throw new RuleViolationError("an order does not belong to this warehouse");
      if (order.version !== assignment.expectedVersion)
        throw new ConflictError(
          `the order was changed by someone else (expected version ${assignment.expectedVersion}, found ${order.version})`,
        );
      if (order.status !== "ALLOCATED")
        throw new RuleViolationError("only allocated orders can enter a pick wave");
      if (this.holds.get(order.id)?.some((hold) => hold.releasedAt === null))
        throw new RuleViolationError("an order with active holds cannot enter a pick wave");
      members.set(order.id, order);
    }

    const taskIds = new Set<string>();
    const reservations = new Set<string>();
    const taskQuantities = new Map<string, number>();
    for (const task of tasks) {
      const order = members.get(task.orderId);
      const line = this.lines
        .get(task.orderId)
        ?.find((candidate) => candidate.id === task.orderLineId);
      if (
        !order ||
        task.waveId !== wave.id ||
        task.orderNumber !== order.number ||
        !line ||
        line.sku !== task.sku ||
        line.lineNo !== task.lineNo ||
        !Number.isSafeInteger(task.quantity) ||
        task.quantity < 1 ||
        !task.locationId ||
        task.pickedQuantity !== 0 ||
        task.status !== "OPEN" ||
        task.version !== 1 ||
        taskIds.has(task.id) ||
        reservations.has(task.reservationId)
      )
        throw new RuleViolationError("pick task does not match an allocated order line");
      taskIds.add(task.id);
      reservations.add(task.reservationId);
      const key = `${task.orderId}:${task.orderLineId}`;
      taskQuantities.set(key, (taskQuantities.get(key) ?? 0) + task.quantity);
    }
    for (const orderId of members.keys()) {
      for (const line of this.lines.get(orderId) ?? []) {
        if (
          (taskQuantities.get(`${orderId}:${line.id}`) ?? 0) !==
          line.orderedBaseQty - line.pickedBaseQty
        )
          throw new RuleViolationError("pick tasks must cover each order line exactly");
      }
    }

    const now = new Date();
    this.waves.set(wave.id, copy(wave));
    this.waveOrders.set(
      wave.id,
      [...members.values()].map((order) => ({
        id: order.id,
        number: order.number,
        customerCode: order.customerCode,
        requiredShipDate: order.requiredShipDate,
      })),
    );
    this.pickTasks.set(wave.id, copy(tasks));
    for (const order of members.values()) {
      this.orderWaves.set(order.id, wave.id);
      this.recordStatus(order, "PICKING", "Pick wave released", wave.createdBy, now);
    }
    return this.aggregateWave(wave.id);
  }

  async getPickWave(
    warehouseId: string,
    number: string,
    _transaction?: DatabaseTransaction,
  ): Promise<PickWaveDetails | null> {
    const wave = [...this.waves.values()].find(
      (candidate) => candidate.warehouseId === warehouseId && candidate.number === number,
    );
    return wave ? this.aggregateWave(wave.id) : null;
  }

  async listPickWaves(filter: PickWaveFilter) {
    const rows = [...this.waves.values()]
      .filter((wave) => wave.warehouseId === filter.warehouseId)
      .filter((wave) => filter.after === undefined || wave.number > filter.after)
      .sort((a, b) => a.number.localeCompare(b.number));
    const items = rows.slice(0, filter.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > filter.limit && last ? last.number : null };
  }

  async getPickTaskForConfirmation(
    warehouseId: string,
    waveNumber: string,
    taskId: string,
    _transaction: DatabaseTransaction,
  ): Promise<PickTaskConfirmationContext | null> {
    const wave = [...this.waves.values()].find(
      (candidate) => candidate.warehouseId === warehouseId && candidate.number === waveNumber,
    );
    if (!wave) return null;
    const task = this.pickTasks.get(wave.id)?.find((candidate) => candidate.id === taskId);
    if (!task) return null;
    const order = this.orders.get(task.orderId);
    if (!order) throw new NotFoundError("order");
    return {
      wave: copy(wave),
      task: copy(task),
      order: this.aggregate(order.id),
    };
  }

  async confirmPickTask(
    taskId: string,
    expectedVersion: number,
    pickedQuantity: number,
    by: string | null,
    _transaction: DatabaseTransaction,
  ): Promise<PickWaveDetails> {
    const wave = [...this.waves.values()].find((candidate) =>
      (this.pickTasks.get(candidate.id) ?? []).some((task) => task.id === taskId),
    );
    if (!wave) throw new NotFoundError("pick task");
    const tasks = this.pickTasks.get(wave.id) ?? [];
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new NotFoundError("pick task");
    if (task.version !== expectedVersion)
      throw new ConflictError(
        `the pick task was changed by someone else (expected version ${expectedVersion}, found ${task.version})`,
      );
    if (wave.status !== "RELEASED" || task.status !== "OPEN")
      throw new RuleViolationError("only open tasks in a released wave can be confirmed");
    const order = this.orders.get(task.orderId);
    if (!order) throw new NotFoundError("order");
    if (order.status !== "PICKING")
      throw new RuleViolationError("only orders being picked can be confirmed");
    const line = this.lines
      .get(task.orderId)
      ?.find((candidate) => candidate.id === task.orderLineId);
    if (
      !line ||
      pickedQuantity > task.quantity ||
      line.pickedBaseQty + pickedQuantity > line.orderedBaseQty
    )
      throw new RuleViolationError("picked quantity exceeds the order line remainder");

    line.pickedBaseQty += pickedQuantity;
    task.pickedQuantity = pickedQuantity;
    task.status = "COMPLETE";
    task.version += 1;
    const orderTasks = tasks.filter((candidate) => candidate.orderId === order.id);
    if (orderTasks.every((candidate) => candidate.status === "COMPLETE")) {
      const fullyPicked = (this.lines.get(order.id) ?? []).every(
        (candidate) => candidate.pickedBaseQty === candidate.orderedBaseQty,
      );
      this.recordStatus(
        order,
        fullyPicked ? "PICKED" : "BACKORDERED",
        fullyPicked ? "All items picked" : "Pick confirmed short",
        by,
        new Date(),
        null,
      );
      this.orderWaves.delete(order.id);
    } else {
      this.bump(order, by, new Date());
    }
    if (tasks.every((candidate) => candidate.status === "COMPLETE"))
      this.waves.set(wave.id, { ...wave, status: "COMPLETED" });
    return this.aggregateWave(wave.id);
  }

  private aggregateWave(waveId: string): PickWaveDetails {
    const wave = this.waves.get(waveId);
    if (!wave) throw new NotFoundError("pick wave");
    return {
      ...copy(wave),
      orders: copy(this.waveOrders.get(waveId) ?? []),
      pickList: copy(this.pickTasks.get(waveId) ?? []).sort(
        (a, b) =>
          a.locationId.localeCompare(b.locationId) ||
          a.sku.localeCompare(b.sku) ||
          a.orderNumber.localeCompare(b.orderNumber) ||
          a.lineNo - b.lineNo,
      ),
    };
  }
}
