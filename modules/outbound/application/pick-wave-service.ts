import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import {
  InMemoryUnitOfWork,
  type DatabaseTransaction,
  type UnitOfWork,
} from "../../../shared/database/index.js";
import {
  ConflictError,
  NotFoundError,
  OutboundError,
  RuleViolationError,
} from "../domain/errors.js";
import {
  ORDER_NUMBER_PATTERN,
  type OutboundOrderDetails,
  type PickTaskConfirmationContext,
  type PickTask,
  type PickWave,
  type PickWaveDetails,
} from "../domain/model.js";
import type {
  CompleteOutboundIdempotency,
  OutboundRepository,
  OutboundStock,
  PickWaveFilter,
  PickWavePage,
  PickWaveOrderVersion,
} from "./ports.js";
import type { OrderService } from "./order-service.js";

async function attempt<T>(work: () => Promise<T>): Promise<Result<T, OutboundError>> {
  try {
    return ok(await work());
  } catch (error) {
    if (error instanceof OutboundError) return err(error);
    throw error;
  }
}

const violation = (message: string): Result<never, OutboundError> =>
  err(new RuleViolationError(message));

export class PickWaveService {
  constructor(
    private readonly repository: OutboundRepository,
    private readonly orders: OrderService,
    private readonly stock?: OutboundStock,
    private readonly unitOfWork: UnitOfWork = new InMemoryUnitOfWork(),
    private readonly completeIdempotency?: CompleteOutboundIdempotency,
  ) {}

  async create(
    warehouseId: string,
    orderNumbers: string[],
  ): Promise<Result<PickWaveDetails, OutboundError>> {
    if (orderNumbers.length < 1 || orderNumbers.length > 100)
      return violation("a pick wave must contain 1 to 100 orders");
    if (new Set(orderNumbers).size !== orderNumbers.length)
      return violation("an order can only be listed once in a pick wave");
    if (orderNumbers.some((number) => !ORDER_NUMBER_PATTERN.test(number)))
      return violation("one or more order numbers are invalid");

    const orders: OutboundOrderDetails[] = [];
    for (const number of orderNumbers) {
      const found = await this.orders.get(warehouseId, number);
      if (!found.ok) return found;
      if (found.value.status !== "ALLOCATED")
        return violation(`order ${number} must be fully allocated before it can be waved`);
      if (found.value.holds.some((hold) => hold.releasedAt === null))
        return violation(`order ${number} has an active hold`);
      orders.push(found.value);
    }

    const id = newId();
    const wave: PickWave = {
      id,
      number: await this.repository.nextPickWaveNumber(),
      warehouseId,
      status: "RELEASED",
      createdAt: new Date(),
      createdBy: currentActor(),
    };
    const assignments: PickWaveOrderVersion[] = orders.map((order) => ({
      orderId: order.id,
      orderNumber: order.number,
      expectedVersion: order.version,
    }));
    const tasks: PickTask[] = [];
    const reservations = new Set<string>();

    for (const order of orders) {
      const lines = new Map(order.lines.map((line) => [line.id, line]));
      const quantities = new Map(order.lines.map((line) => [line.id, 0]));
      for (const allocation of order.allocations) {
        const line = lines.get(allocation.lineId);
        if (
          !line ||
          allocation.sku !== line.sku ||
          !Number.isSafeInteger(allocation.quantity) ||
          allocation.quantity < 1 ||
          !allocation.locationId ||
          reservations.has(allocation.reservationId)
        )
          return violation(`order ${order.number} has invalid allocation data`);
        reservations.add(allocation.reservationId);
        quantities.set(line.id, (quantities.get(line.id) ?? 0) + allocation.quantity);
        tasks.push({
          id: newId(),
          waveId: id,
          orderId: order.id,
          orderNumber: order.number,
          orderLineId: line.id,
          lineNo: line.lineNo,
          reservationId: allocation.reservationId,
          sku: line.sku,
          locationId: allocation.locationId,
          quantity: allocation.quantity,
          pickedQuantity: 0,
          status: "OPEN",
          version: 1,
          issuePosted: false,
        });
      }
      if (
        order.lines.some(
          (line) => quantities.get(line.id) !== line.orderedBaseQty - line.pickedBaseQty,
        )
      )
        return violation(`order ${order.number} is not fully allocated`);
    }

    tasks.sort(
      (a, b) =>
        a.locationId.localeCompare(b.locationId) ||
        a.sku.localeCompare(b.sku) ||
        a.orderNumber.localeCompare(b.orderNumber) ||
        a.lineNo - b.lineNo,
    );
    if (tasks.length === 0) return violation("a pick wave needs at least one pick task");

    return attempt(() => this.repository.createPickWave(wave, assignments, tasks));
  }

  async get(warehouseId: string, number: string): Promise<Result<PickWaveDetails, OutboundError>> {
    const wave = await this.repository.getPickWave(warehouseId, number);
    return wave ? ok(wave) : err(new NotFoundError("pick wave"));
  }

  list(filter: PickWaveFilter): Promise<PickWavePage> {
    return this.repository.listPickWaves(filter);
  }

  async confirmTask(
    warehouseId: string,
    waveNumber: string,
    taskId: string,
    version: number,
    pickedQuantity: number,
    idempotencyKey: string | null,
    userId: string,
  ): Promise<Result<PickWaveDetails, OutboundError>> {
    if (!Number.isSafeInteger(pickedQuantity) || pickedQuantity < 0)
      return violation("picked quantity must be a non-negative whole number");
    return attempt(() =>
      this.unitOfWork.execute(async (transaction) => {
        if (transaction) {
          const context = await this.repository.getPickTaskForConfirmation(
            warehouseId,
            waveNumber,
            taskId,
            transaction,
          );
          if (!context) throw new NotFoundError("pick task");
          return this.confirmWithin(
            context,
            version,
            pickedQuantity,
            idempotencyKey,
            userId,
            transaction,
          );
        }

        const initial = await this.repository.getPickTaskForConfirmation(
          warehouseId,
          waveNumber,
          taskId,
          null,
        );
        if (!initial) throw new NotFoundError("pick task");
        return this.repository.withAllocationLock(initial.order.id, async () => {
          const context = await this.repository.getPickTaskForConfirmation(
            warehouseId,
            waveNumber,
            taskId,
            null,
          );
          if (!context) throw new NotFoundError("pick task");
          return this.confirmWithin(context, version, pickedQuantity, idempotencyKey, userId, null);
        });
      }),
    );
  }

  private async confirmWithin(
    context: PickTaskConfirmationContext,
    version: number,
    pickedQuantity: number,
    idempotencyKey: string | null,
    userId: string,
    transaction: DatabaseTransaction,
  ): Promise<PickWaveDetails> {
    const { task, wave, order } = context;
    if (task.version !== version)
      throw new ConflictError(
        `the pick task was changed by someone else (expected version ${version}, found ${task.version})`,
      );
    if (wave.status !== "RELEASED" || task.status !== "OPEN" || order.status !== "PICKING")
      throw new RuleViolationError("only open tasks in a released wave can be confirmed");
    if (order.holds.some((hold) => hold.releasedAt === null))
      throw new RuleViolationError("an order with active holds cannot be picked");
    if (pickedQuantity > task.quantity)
      throw new RuleViolationError("picked quantity cannot exceed the allocated quantity");
    const line = order.lines.find((candidate) => candidate.id === task.orderLineId);
    if (!line || line.pickedBaseQty + pickedQuantity > line.orderedBaseQty)
      throw new RuleViolationError("picked quantity exceeds the order line remainder");
    const stock = this.stock;
    if (!stock) throw new RuleViolationError("inventory reservations are not configured");
    const actor = currentActor();
    const retained = await stock.retainReservationForPick(
      {
        reservationId: task.reservationId,
        warehouseId: order.warehouseId,
        sku: task.sku,
        locationId: task.locationId,
        allocatedQuantity: task.quantity,
        pickedQuantity,
        orderLineId: task.orderLineId,
        createdBy: actor,
      },
      transaction,
    );
    if (!retained) throw new RuleViolationError("the stock reservation could not be retained");
    const result = await this.repository.confirmPickTask(
      task.id,
      version,
      pickedQuantity,
      actor,
      transaction,
    );
    if (idempotencyKey && this.completeIdempotency)
      await this.completeIdempotency(idempotencyKey, userId, 200, result, transaction);
    return result;
  }
}
