import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
  OutboundError,
} from "../domain/errors.js";
import {
  MAX_BASE_QTY,
  CODE_PATTERN,
  MAX_LINE_QTY,
  MAX_LINES,
  type OrderAddress,
  type OrderHold,
  type OutboundOrder,
  type OutboundOrderDetails,
  type OutboundOrderLine,
  type OutboundShipment,
} from "../domain/model.js";
import type {
  OrderFilter,
  OrderPage,
  OutboundMasterData,
  OutboundRepository,
  OutboundStock,
} from "./ports.js";

export interface OrderLineInput {
  sku: string;
  uom?: string;
  orderedQty: number;
}

export interface CreateOrderInput {
  customerCode: string;
  externalRef?: string | null;
  requiredShipDate?: string | null;
  shipTo: OrderAddress;
  billTo?: OrderAddress | null;
  lines: OrderLineInput[];
}

const textProblem = (name: string, value: string, max: number) =>
  value.trim().length > 0 && value.trim().length <= max
    ? undefined
    : `${name} must be 1 to ${max} characters`;

const addressProblem = (name: string, address: OrderAddress): string | undefined => {
  if (address.lines.length < 1 || address.lines.length > 4)
    return `${name} needs 1 to 4 address lines`;
  for (const line of address.lines) {
    const problem = textProblem(`${name} address line`, line, 100);
    if (problem) return problem;
  }
  if (textProblem(`${name} city`, address.city, 100))
    return `${name} city must be 1 to 100 characters`;
  if (address.region !== null && textProblem(`${name} region`, address.region, 100))
    return `${name} region must be 1 to 100 characters`;
  if (address.postal !== null && textProblem(`${name} postal code`, address.postal, 20))
    return `${name} postal code must be 1 to 20 characters`;
  if (!/^[A-Z]{2}$/.test(address.country))
    return `${name} country must be a two-letter uppercase code`;
  return undefined;
};

const isIsoDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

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

function normalizeAddress(address: OrderAddress): OrderAddress {
  return {
    lines: address.lines.map((line) => line.trim()),
    city: address.city.trim(),
    region: address.region?.trim() || null,
    postal: address.postal?.trim() || null,
    country: address.country,
  };
}

export class OrderService {
  constructor(
    private readonly repository: OutboundRepository,
    private readonly masterData: OutboundMasterData,
    private readonly stock?: OutboundStock,
  ) {}

  async create(
    warehouseId: string,
    input: CreateOrderInput,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    if (!CODE_PATTERN.test(input.customerCode))
      return violation("customer code must be 1 to 64 valid code characters");
    if (input.lines.length < 1) return violation("an order needs at least one line");
    if (input.lines.length > MAX_LINES)
      return violation(`an order can have at most ${MAX_LINES} lines`);
    if (
      input.externalRef !== undefined &&
      input.externalRef !== null &&
      textProblem("external reference", input.externalRef, 100)
    )
      return violation("external reference must be 1 to 100 characters");
    const externalRef = input.externalRef?.trim() ?? null;
    if (input.requiredShipDate !== undefined && input.requiredShipDate !== null) {
      if (!isIsoDate(input.requiredShipDate))
        return violation("required ship date must be a real date written YYYY-MM-DD");
    }
    const problem = addressProblem("ship-to", input.shipTo);
    if (problem) return violation(problem);
    if (input.billTo) {
      const billProblem = addressProblem("bill-to", input.billTo);
      if (billProblem) return violation(billProblem);
    }
    const shipTo = normalizeAddress(input.shipTo);
    const billTo = input.billTo ? normalizeAddress(input.billTo) : null;

    const [warehouse, customer] = await Promise.all([
      this.masterData.warehouse(warehouseId),
      this.masterData.customer(input.customerCode),
    ]);
    if (!warehouse) return violation("unknown warehouse");
    if (!warehouse.isActive)
      return violation("the warehouse is inactive: it cannot take new orders");
    if (!customer) return violation(`unknown customer "${input.customerCode}"`);
    if (!customer.isActive) return violation(`customer "${input.customerCode}" is inactive`);

    const id = newId();
    const lines: OutboundOrderLine[] = [];
    for (const [index, line] of input.lines.entries()) {
      if (!CODE_PATTERN.test(line.sku))
        return violation(`line ${index + 1}: SKU must be 1 to 64 valid code characters`);
      if (line.uom !== undefined && !CODE_PATTERN.test(line.uom))
        return violation(`line ${index + 1}: unit must be 1 to 64 valid code characters`);
      if (
        !Number.isInteger(line.orderedQty) ||
        line.orderedQty < 1 ||
        line.orderedQty > MAX_LINE_QTY
      )
        return violation(
          `line ${index + 1}: quantity must be a whole number from 1 to ${MAX_LINE_QTY}`,
        );
      const item = await this.masterData.item(line.sku);
      if (!item) return violation(`line ${index + 1}: unknown SKU "${line.sku}"`);
      if (!item.isActive) return violation(`line ${index + 1}: SKU "${line.sku}" is inactive`);
      const uom = line.uom ?? item.baseUom;
      const unit = item.units.find((candidate) => candidate.uom === uom);
      if (!unit)
        return violation(`line ${index + 1}: unit "${uom}" does not exist for SKU "${line.sku}"`);
      const baseQty = line.orderedQty * unit.qtyInBase;
      if (baseQty > MAX_BASE_QTY) return violation(`line ${index + 1}: quantity is too large`);
      lines.push({
        id: newId(),
        orderId: id,
        lineNo: index + 1,
        sku: line.sku,
        uom,
        orderedQty: line.orderedQty,
        orderedBaseQty: baseQty,
        pickedBaseQty: 0,
        createdAt: new Date(),
        createdBy: currentActor(),
      });
    }

    const now = new Date();
    const order: OutboundOrder = {
      id,
      warehouseId,
      number: await this.repository.nextOrderNumber(),
      customerCode: input.customerCode,
      externalRef,
      status: "OPEN",
      statusBeforeHold: null,
      shipTo,
      billTo,
      requiredShipDate: input.requiredShipDate ?? null,
      createdAt: now,
      updatedAt: now,
      createdBy: currentActor(),
      updatedBy: null,
      version: 1,
    };
    return attempt(async () =>
      this.withAllocations(await this.repository.insertOrder(order, lines)),
    );
  }

  async get(
    warehouseId: string,
    number: string,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const order = await this.repository.getOrder(warehouseId, number);
    return order ? ok(await this.withAllocations(order)) : err(new NotFoundError("order"));
  }

  list(filter: OrderFilter): Promise<OrderPage> {
    return this.repository.listOrders(filter);
  }

  async hold(
    warehouseId: string,
    number: string,
    version: number,
    reason: string,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    if (["CANCELLED", "SHIPPED"].includes(found.value.status))
      return violation(`a ${found.value.status.toLowerCase()} order cannot be put on hold`);
    if (textProblem("hold reason", reason, 200))
      return violation("hold reason must be 1 to 200 characters");
    const now = new Date();
    const hold: OrderHold = {
      id: newId(),
      orderId: found.value.id,
      reason: reason.trim(),
      createdAt: now,
      createdBy: currentActor(),
      releasedAt: null,
      releasedBy: null,
    };
    return attempt(async () =>
      this.withAllocations(await this.repository.addHold(found.value.id, hold, version)),
    );
  }

  async releaseHold(
    warehouseId: string,
    number: string,
    holdId: string,
    version: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    return attempt(async () =>
      this.withAllocations(
        await this.repository.releaseHold(found.value.id, holdId, version, currentActor()),
      ),
    );
  }

  async cancel(
    warehouseId: string,
    number: string,
    version: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    return this.repository.withAllocationLock(found.value.id, async () => {
      const current = await this.get(warehouseId, number);
      if (!current.ok) return current;
      if (current.value.lines.some((line) => line.pickedBaseQty > 0))
        return violation(
          "an order with confirmed picks cannot be cancelled until stock is returned",
        );
      if (
        !["OPEN", "ON_HOLD", "ALLOCATED", "BACKORDERED", "CANCELLED"].includes(current.value.status)
      )
        return violation(`a ${current.value.status.toLowerCase()} order cannot be cancelled`);
      return attempt(async () => {
        const cancelled = await this.repository.cancelOrder(
          current.value.id,
          version,
          currentActor(),
        );
        if (this.stock) await this.releaseOrderReservations(cancelled);
        return this.withAllocations(cancelled);
      });
    });
  }

  async ship(
    warehouseId: string,
    number: string,
    version: number,
    input: { carrier: string; tracking?: string | null },
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    if (found.value.status !== "PACKED") return violation("only packed orders can be shipped");
    const carrier = input.carrier.trim();
    const tracking = input.tracking?.trim() || null;
    if (carrier.length < 1 || carrier.length > 100)
      return violation("carrier must be 1 to 100 characters");
    if (tracking !== null && tracking.length > 100)
      return violation("tracking number must be 1 to 100 characters");
    const shipment: OutboundShipment = {
      id: newId(),
      orderId: found.value.id,
      carrier,
      tracking,
      shippedAt: new Date(),
      shippedBy: currentActor(),
    };
    return attempt(() => this.repository.shipOrder(found.value.id, version, shipment));
  }

  async allocate(
    warehouseId: string,
    number: string,
    version: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const found = await this.repository.getOrder(warehouseId, number);
    if (!found) return err(new NotFoundError("order"));
    if (!this.stock) return violation("inventory reservations are not configured");
    return this.repository.withAllocationLock(found.id, async () => {
      const current = await this.get(warehouseId, number);
      if (!current.ok) return current;
      return this.allocateLocked(current.value, version);
    });
  }

  private async allocateLocked(
    order: OutboundOrderDetails,
    version: number,
  ): Promise<Result<OutboundOrderDetails, OutboundError>> {
    const stock = this.stock;
    if (!stock) return violation("inventory reservations are not configured");
    if (order.version !== version)
      return err(
        new ConflictError(
          `the order was changed by someone else (expected version ${version}, found ${order.version})`,
        ),
      );
    if (order.status === "ALLOCATED") return ok(order);
    if (!["OPEN", "BACKORDERED"].includes(order.status))
      return violation(`a ${order.status.toLowerCase()} order cannot be allocated`);
    const createdReservationIds: string[] = [];
    let targetStatus: "ALLOCATED" | "BACKORDERED" | undefined;
    let statusChangeAttempted = false;
    let updated: OutboundOrderDetails;
    try {
      for (const line of order.lines) {
        const existing = await stock.activeReservationsForOrderLine(order.warehouseId, line.id);
        const pickedReservationIds = new Set(
          await this.repository.pickedReservationIds(order.id, line.id),
        );
        const activeReserved = existing
          .filter((reservation) => !pickedReservationIds.has(reservation.id))
          .reduce((total, reservation) => total + reservation.quantity, 0);
        let remaining = line.orderedBaseQty - line.pickedBaseQty - activeReserved;
        if (remaining <= 0) continue;

        const locations = (await stock.availabilityForSku(order.warehouseId, line.sku))
          .filter((location) => Number.isSafeInteger(location.available) && location.available > 0)
          .sort((a, b) => a.locationId.localeCompare(b.locationId));
        for (const location of locations) {
          if (remaining <= 0) break;
          const quantity = Math.min(remaining, location.available);
          const reservation = await stock.reserve({
            reservationKey: newId(),
            warehouseId: order.warehouseId,
            sku: line.sku,
            locationId: location.locationId,
            quantity,
            orderLineId: line.id,
            createdBy: currentActor(),
          });
          if (!reservation) continue;
          if (reservation.quantity !== quantity)
            throw new Error("inventory returned a reservation with an unexpected quantity");
          createdReservationIds.push(reservation.id);
          remaining -= reservation.quantity;
        }
      }

      const allocated = await Promise.all(
        order.lines.map(async (line) => {
          const reservations = await stock.activeReservationsForOrderLine(
            order.warehouseId,
            line.id,
          );
          const pickedReservationIds = new Set(
            await this.repository.pickedReservationIds(order.id, line.id),
          );
          const activeReserved = reservations
            .filter((reservation) => !pickedReservationIds.has(reservation.id))
            .reduce((total, reservation) => total + reservation.quantity, 0);
          return activeReserved >= line.orderedBaseQty - line.pickedBaseQty;
        }),
      );
      targetStatus = allocated.every(Boolean) ? "ALLOCATED" : "BACKORDERED";
      statusChangeAttempted = true;
      updated = await this.repository.changeFulfillmentStatus(
        order.id,
        version,
        targetStatus,
        currentActor(),
      );
    } catch (error) {
      if (statusChangeAttempted && targetStatus) {
        let persisted: OutboundOrderDetails | null;
        try {
          persisted = await this.repository.getOrder(order.warehouseId, order.number);
        } catch (reconcileError) {
          throw new AggregateError(
            [error, reconcileError],
            "allocation outcome is unknown; reservations were retained for safety",
            { cause: reconcileError },
          );
        }
        if (persisted?.version === version + 1 && persisted.status === targetStatus)
          return ok(await this.withAllocations(persisted));
      }
      const cleanupErrors: unknown[] = [];
      for (const id of createdReservationIds.reverse()) {
        try {
          await stock.release(id, currentActor());
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length > 0)
        throw new AggregateError(
          cleanupErrors,
          "allocation failed and one or more new reservations could not be released",
          { cause: error },
        );
      if (error instanceof OutboundError) return err(error);
      throw error;
    }
    return ok(await this.withAllocations(updated));
  }

  private async withAllocations(order: OutboundOrderDetails): Promise<OutboundOrderDetails> {
    const stock = this.stock;
    if (!stock) return { ...order, allocations: order.allocations ?? [] };
    if (
      order.status !== "ALLOCATED" &&
      order.status !== "BACKORDERED" &&
      order.status !== "PICKING" &&
      !(
        order.status === "ON_HOLD" &&
        ["ALLOCATED", "BACKORDERED", "PICKING"].includes(order.statusBeforeHold ?? "")
      )
    )
      return { ...order, allocations: [] };
    const allocations = (
      await Promise.all(
        order.lines.map(async (line) => {
          const [reservations, pickedReservationIds] = await Promise.all([
            stock.activeReservationsForOrderLine(order.warehouseId, line.id),
            this.repository.pickedReservationIds(order.id, line.id),
          ]);
          const picked = new Set(pickedReservationIds);
          return reservations
            .filter((reservation) => !picked.has(reservation.id))
            .map((reservation) => ({
              reservationId: reservation.id,
              lineId: line.id,
              lineNo: line.lineNo,
              sku: line.sku,
              locationId: reservation.locationId,
              quantity: reservation.quantity,
              expiresAt: reservation.expiresAt,
            }));
        }),
      )
    ).flat();
    return { ...order, allocations };
  }

  private async releaseOrderReservations(order: OutboundOrderDetails): Promise<void> {
    const stock = this.stock;
    if (!stock) return;
    for (const line of order.lines) {
      const reservations = await stock.activeReservationsForOrderLine(order.warehouseId, line.id);
      for (const reservation of reservations) {
        await stock.release(reservation.id, currentActor());
      }
    }
  }
}
