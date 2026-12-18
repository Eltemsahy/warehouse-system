import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import { NotFoundError, OutboundError, RuleViolationError } from "../domain/errors.js";
import {
  ORDER_NUMBER_PATTERN,
  type OutboundOrderDetails,
  type PickTask,
  type PickWave,
  type PickWaveDetails,
} from "../domain/model.js";
import type {
  OutboundRepository,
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
        });
      }
      if (order.lines.some((line) => quantities.get(line.id) !== line.orderedBaseQty))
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
}
