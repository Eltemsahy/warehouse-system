import { InMemoryOutbox } from "../../../shared/events/index.js";
import type { DomainEvent } from "../../../shared/kernel/index.js";
import type { StockLedger } from "../application/ports.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
  ReservationNotFoundError,
  StaleStockSnapshotError,
} from "../domain/errors.js";
import {
  reservationIsActive,
  validateReserveStockInput,
  type ReserveStockInput,
  type StockReservation,
} from "../domain/stock-reservation.js";
import type { StockMovement } from "../domain/stock-movement.js";
import { createMovement } from "../domain/stock-movement.js";
import { stockAdjusted, stockTransferred } from "../domain/events.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import { newId } from "../../../shared/kernel/index.js";

const key = (warehouseId: string, sku: string, locationId: string) =>
  `${warehouseId}\u0000${sku}\u0000${locationId}`;

/** For tests and local dev. Honours the same contract as PgStockLedger. */
export class InMemoryLedger implements StockLedger {
  private levels = new Map<string, number>();
  private versions = new Map<string, number>();
  private reservations = new Map<string, StockReservation>();

  /** Pass the outbox you will dispatch from; a private one is created if you don't. */
  constructor(private outbox: InMemoryOutbox = new InMemoryOutbox()) {}

  async append(movements: StockMovement[], events: readonly DomainEvent[] = []) {
    // Validate the whole batch against a working copy, then commit it. There is no await
    // between the check and the writes, so this is atomic in a single-threaded process,
    // mirroring the Postgres transaction. Events are stored only if every movement passes.
    const next = new Map<string, number>();
    const increments = new Map<string, number>();
    for (const m of movements) {
      const k = key(m.warehouseId, m.sku, m.locationId);
      const updated = (next.get(k) ?? this.levels.get(k) ?? 0) + m.quantityDelta;
      if (updated < 0) throw new InsufficientStockError();
      if (updated < this.reservedQuantity(m.warehouseId, m.sku, m.locationId))
        throw new InsufficientAvailableStockError();
      next.set(k, updated);
      increments.set(k, (increments.get(k) ?? 0) + 1);
    }
    for (const [k, quantity] of next) this.levels.set(k, quantity);
    for (const [k, increment] of increments)
      this.versions.set(k, (this.versions.get(k) ?? 0) + increment);
    this.outbox.add(events);
  }

  async captureCountSnapshots(
    warehouseId: string,
    locationId: string,
    skus: string[],
    _transaction: DatabaseTransaction,
  ) {
    return [...new Set(skus)].sort().map((sku) => {
      const k = key(warehouseId, sku, locationId);
      return {
        sku,
        locationId,
        quantity: this.levels.get(k) ?? 0,
        version: this.versions.get(k) ?? 0,
      };
    });
  }

  async applyCountVariances(
    input: {
      warehouseId: string;
      locationId: string;
      countId: string;
      by: string | null;
      lines: Array<{ sku: string; expectedVersion: number; delta: number }>;
    },
    _transaction: DatabaseTransaction,
  ) {
    const lines = [...input.lines].sort((a, b) => a.sku.localeCompare(b.sku));
    for (const line of lines) {
      if (
        (this.versions.get(key(input.warehouseId, line.sku, input.locationId)) ?? 0) !==
        line.expectedVersion
      )
        throw new StaleStockSnapshotError();
    }
    const movements = lines
      .filter((line) => line.delta !== 0)
      .map((line) =>
        createMovement({
          createdBy: input.by,
          warehouseId: input.warehouseId,
          sku: line.sku,
          locationId: input.locationId,
          quantityDelta: line.delta,
          type: "ADJUSTMENT",
          reason: `Approved cycle count ${input.countId}`,
          referenceId: input.countId,
        }),
      );
    await this.append(movements, movements.map(stockAdjusted));
    return movements;
  }

  async balance(warehouseId: string, sku: string, locationId: string) {
    return this.levels.get(key(warehouseId, sku, locationId)) ?? 0;
  }

  async available(warehouseId: string, sku: string, locationId: string) {
    return Math.max(
      0,
      (this.levels.get(key(warehouseId, sku, locationId)) ?? 0) -
        this.reservedQuantity(warehouseId, sku, locationId),
    );
  }

  async availabilityForSku(warehouseId: string, sku: string) {
    const prefix = `${warehouseId}\u0000${sku}\u0000`;
    return [...this.levels.entries()]
      .filter(([levelKey]) => levelKey.startsWith(prefix))
      .map(([levelKey, onHand]) => {
        const locationId = levelKey.slice(prefix.length);
        return {
          locationId,
          onHand,
          available: Math.max(0, onHand - this.reservedQuantity(warehouseId, sku, locationId)),
        };
      })
      .sort((a, b) => a.locationId.localeCompare(b.locationId));
  }

  async reserve(
    input: ReserveStockInput,
    _transaction?: DatabaseTransaction,
  ): Promise<StockReservation> {
    validateReserveStockInput(input);
    const existing = [...this.reservations.values()].find(
      (reservation) => reservation.reservationKey === input.reservationKey,
    );
    if (existing) {
      if (!this.matches(existing, input)) throw new ReservationConflictError();
      if (!reservationIsActive(existing))
        throw new ReservationConflictError("reservation is no longer active");
      return structuredClone(existing);
    }

    if (
      (this.levels.get(key(input.warehouseId, input.sku, input.locationId)) ?? 0) -
        this.reservedQuantity(input.warehouseId, input.sku, input.locationId) <
      input.quantity
    )
      throw new InsufficientAvailableStockError();

    const reservation: StockReservation = {
      id: newId(),
      status: "ACTIVE",
      reservationKey: input.reservationKey,
      warehouseId: input.warehouseId,
      sku: input.sku,
      locationId: input.locationId,
      quantity: input.quantity,
      consumedQuantity: 0,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      createdAt: new Date(),
      createdBy: input.createdBy ?? null,
      expiresAt: input.expiresAt ?? null,
      releasedAt: null,
      releasedBy: null,
      consumedAt: null,
    };
    this.reservations.set(reservation.id, reservation);
    return structuredClone(reservation);
  }

  async reserveForReplenishment(
    input: {
      reservation: ReserveStockInput;
      destinationLocationId: string;
      minimumQuantity: number;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation | null> {
    if (
      input.reservation.locationId === input.destinationLocationId ||
      !Number.isSafeInteger(input.minimumQuantity) ||
      input.minimumQuantity < 0
    )
      throw new ReservationConflictError("invalid replenishment rule");
    const destinationAvailable = Math.max(
      0,
      (this.levels.get(
        key(input.reservation.warehouseId, input.reservation.sku, input.destinationLocationId),
      ) ?? 0) -
        this.reservedQuantity(
          input.reservation.warehouseId,
          input.reservation.sku,
          input.destinationLocationId,
        ),
    );
    if (destinationAvailable > input.minimumQuantity) return null;
    return this.reserve(input.reservation, transaction);
  }

  async releaseReservation(
    id: string,
    by: string | null = null,
    _transaction?: DatabaseTransaction,
  ): Promise<StockReservation> {
    const reservation = this.reservations.get(id);
    if (!reservation) throw new ReservationNotFoundError();
    if (reservation.releasedAt === null && reservation.consumedAt === null) {
      reservation.status = "RELEASED";
      reservation.releasedAt = new Date();
      reservation.releasedBy = by;
    }
    return structuredClone(reservation);
  }

  async completeReplenishmentTransfer(
    input: {
      reservationId: string;
      warehouseId: string;
      sku: string;
      sourceLocationId: string;
      destinationLocationId: string;
      quantity: number;
      maximumQuantity: number;
      taskId: string;
      by: string | null;
    },
    _transaction: DatabaseTransaction,
  ): Promise<void> {
    const reservation = this.reservations.get(input.reservationId);
    if (
      !reservation ||
      !reservationIsActive(reservation) ||
      reservation.referenceType !== "REPLENISHMENT_TASK" ||
      reservation.referenceId !== input.taskId ||
      reservation.warehouseId !== input.warehouseId ||
      reservation.sku !== input.sku ||
      reservation.locationId !== input.sourceLocationId ||
      reservation.quantity !== input.quantity ||
      !Number.isSafeInteger(input.maximumQuantity) ||
      input.maximumQuantity < input.quantity ||
      (this.levels.get(key(input.warehouseId, input.sku, input.destinationLocationId)) ?? 0) -
        this.reservedQuantity(input.warehouseId, input.sku, input.destinationLocationId) +
        input.quantity >
        input.maximumQuantity ||
      input.sourceLocationId === input.destinationLocationId
    ) {
      const destinationAvailable =
        (this.levels.get(key(input.warehouseId, input.sku, input.destinationLocationId)) ?? 0) -
        this.reservedQuantity(input.warehouseId, input.sku, input.destinationLocationId);
      if (destinationAvailable + input.quantity > input.maximumQuantity)
        throw new ReservationConflictError(
          "destination stock changed; cancel the task and evaluate the rule again",
        );
      throw new ReservationConflictError("reservation does not match the replenishment task");
    }

    const now = new Date();
    this.reservations.set(input.reservationId, {
      ...reservation,
      status: "CONSUMED",
      consumedQuantity: input.quantity,
      consumedAt: now,
    });
    const movements = [
      createMovement({
        createdBy: input.by,
        warehouseId: input.warehouseId,
        sku: input.sku,
        locationId: input.sourceLocationId,
        quantityDelta: -input.quantity,
        type: "TRANSFER_OUT",
        reason: "Replenishment task completed",
        referenceId: input.taskId,
      }),
      createMovement({
        createdBy: input.by,
        warehouseId: input.warehouseId,
        sku: input.sku,
        locationId: input.destinationLocationId,
        quantityDelta: input.quantity,
        type: "TRANSFER_IN",
        reason: "Replenishment task completed",
        referenceId: input.taskId,
      }),
    ];
    try {
      await this.append(movements, [
        stockTransferred({
          warehouseId: input.warehouseId,
          sku: input.sku,
          from: input.sourceLocationId,
          to: input.destinationLocationId,
          quantity: input.quantity,
          transferId: input.taskId,
        }),
      ]);
    } catch (error) {
      this.reservations.set(input.reservationId, reservation);
      throw error;
    }
  }

  async retainReservationForPick(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      allocatedQuantity: number;
      pickedQuantity: number;
      orderLineId: string;
      createdBy: string | null;
    },
    _transaction: DatabaseTransaction,
  ): Promise<StockReservation> {
    const reservation = this.reservations.get(input.id);
    if (!reservation) throw new ReservationNotFoundError();
    if (
      !reservationIsActive(reservation) ||
      reservation.warehouseId !== input.warehouseId ||
      reservation.sku !== input.sku ||
      reservation.locationId !== input.locationId ||
      reservation.quantity !== input.allocatedQuantity ||
      reservation.referenceType !== "OUTBOUND_ORDER_LINE" ||
      reservation.referenceId !== input.orderLineId ||
      !Number.isSafeInteger(input.pickedQuantity) ||
      input.pickedQuantity < 0 ||
      input.pickedQuantity > input.allocatedQuantity
    )
      throw new ReservationConflictError("reservation does not match the pick task");

    const now = new Date();
    const updated: StockReservation =
      input.pickedQuantity === 0
        ? {
            ...reservation,
            status: "RELEASED",
            releasedAt: now,
            releasedBy: input.createdBy,
          }
        : { ...reservation, quantity: input.pickedQuantity };
    this.reservations.set(input.id, updated);
    return structuredClone(updated);
  }

  async settleReservation(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      quantity: number;
      orderLineId: string;
      consumedQuantity: number;
      pickTaskId: string;
      createdBy: string | null;
    },
    _transaction: DatabaseTransaction,
  ): Promise<StockReservation> {
    const reservation = this.reservations.get(input.id);
    if (!reservation) throw new ReservationNotFoundError();
    if (
      !reservationIsActive(reservation) ||
      reservation.warehouseId !== input.warehouseId ||
      reservation.sku !== input.sku ||
      reservation.locationId !== input.locationId ||
      reservation.quantity !== input.quantity ||
      reservation.referenceType !== "OUTBOUND_ORDER_LINE" ||
      reservation.referenceId !== input.orderLineId ||
      !Number.isSafeInteger(input.consumedQuantity) ||
      input.consumedQuantity < 0 ||
      input.consumedQuantity > input.quantity
    )
      throw new ReservationConflictError("reservation does not match the pick task");

    const now = new Date();
    const updated: StockReservation = {
      ...reservation,
      status: input.consumedQuantity === input.quantity ? "CONSUMED" : "RELEASED",
      consumedQuantity: input.consumedQuantity,
      releasedAt: input.consumedQuantity === input.quantity ? null : now,
      releasedBy: input.consumedQuantity === input.quantity ? null : input.createdBy,
      consumedAt: input.consumedQuantity === input.quantity ? now : null,
    };
    this.reservations.set(input.id, updated);
    try {
      if (input.consumedQuantity > 0) {
        const movement = createMovement({
          createdBy: input.createdBy,
          warehouseId: input.warehouseId,
          sku: input.sku,
          locationId: input.locationId,
          quantityDelta: -input.consumedQuantity,
          type: "ISSUE",
          reason: "Outbound order packed",
          referenceId: input.pickTaskId,
        });
        await this.append([movement], [stockAdjusted(movement)]);
      }
    } catch (error) {
      this.reservations.set(input.id, reservation);
      throw error;
    }
    return structuredClone(updated);
  }

  async activeReservationsForReference(
    warehouseId: string,
    referenceType: string,
    referenceId: string,
  ): Promise<StockReservation[]> {
    const now = new Date();
    return [...this.reservations.values()]
      .filter(
        (reservation) =>
          reservation.warehouseId === warehouseId &&
          reservation.referenceType === referenceType &&
          reservation.referenceId === referenceId &&
          reservationIsActive(reservation, now),
      )
      .map((reservation) => structuredClone(reservation));
  }

  private reservedQuantity(warehouseId: string, sku: string, locationId: string): number {
    const now = new Date();
    return [...this.reservations.values()]
      .filter(
        (reservation) =>
          reservation.warehouseId === warehouseId &&
          reservation.sku === sku &&
          reservation.locationId === locationId &&
          reservationIsActive(reservation, now),
      )
      .reduce((total, reservation) => total + reservation.quantity, 0);
  }

  private matches(existing: StockReservation, input: ReserveStockInput): boolean {
    return (
      existing.warehouseId === input.warehouseId &&
      existing.sku === input.sku &&
      existing.locationId === input.locationId &&
      existing.quantity === input.quantity &&
      existing.referenceType === input.referenceType &&
      existing.referenceId === input.referenceId &&
      existing.expiresAt?.getTime() === (input.expiresAt ?? null)?.getTime()
    );
  }
}
