import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { StockLedger } from "../../modules/inventory/application/ports.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
  StaleStockSnapshotError,
} from "../../modules/inventory/domain/errors.js";
import {
  createMovement,
  type MovementType,
} from "../../modules/inventory/domain/stock-movement.js";

type LedgerFactory = () => StockLedger | Promise<StockLedger>;

// Unique per test so adapters backed by a persistent database never collide.
const uniqueSku = () => `SKU-${randomUUID()}`;
const newWarehouse = () => randomUUID();

const move = (
  warehouseId: string,
  sku: string,
  locationId: string,
  delta: number,
  type: MovementType = "ADJUSTMENT",
) => createMovement({ warehouseId, sku, locationId, quantityDelta: delta, type });

/**
 * The StockLedger port contract (TRD s5, ADR 0002, ADR 0004). Every adapter must pass this
 * exact suite: append is atomic, no append may drive a balance below zero, and every balance
 * belongs to one warehouse.
 */
export function stockLedgerContract(
  name: string,
  factory: LedgerFactory,
  opts: { skip?: boolean } = {},
) {
  const suite = opts.skip ? describe.skip : describe;

  suite(`StockLedger contract: ${name}`, () => {
    it("returns 0 for an unknown warehouse/sku/location", async () => {
      const ledger = await factory();
      expect(await ledger.balance(newWarehouse(), uniqueSku(), "A-01")).toBe(0);
    });

    it("derives the balance from appended movements", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);
      await ledger.append([move(w, sku, "A-01", -3, "ISSUE")]);
      expect(await ledger.balance(w, sku, "A-01")).toBe(7);
    });

    it("keeps balances separate per sku and location", async () => {
      const ledger = await factory();
      const [w, sku, other] = [newWarehouse(), uniqueSku(), uniqueSku()];
      await ledger.append([
        move(w, sku, "A-01", 5),
        move(w, sku, "B-02", 8),
        move(w, other, "A-01", 2),
      ]);
      expect(await ledger.balance(w, sku, "A-01")).toBe(5);
      expect(await ledger.balance(w, sku, "B-02")).toBe(8);
      expect(await ledger.balance(w, other, "A-01")).toBe(2);
    });

    it("keeps the same sku and location code in two warehouses apart", async () => {
      // Regression for G13: both warehouses have an "A-01"; their stock must not merge.
      const ledger = await factory();
      const [w1, w2, sku] = [newWarehouse(), newWarehouse(), uniqueSku()];
      await ledger.append([move(w1, sku, "A-01", 10), move(w2, sku, "A-01", 4)]);
      expect(await ledger.balance(w1, sku, "A-01")).toBe(10);
      expect(await ledger.balance(w2, sku, "A-01")).toBe(4);
    });

    it("posts approved count variances only against the unchanged snapshot", async () => {
      const ledger = await factory();
      const [warehouseId, sku, countId] = [newWarehouse(), uniqueSku(), randomUUID()];
      await ledger.append([move(warehouseId, sku, "A-01", 8)]);
      const [snapshot] = await ledger.captureCountSnapshots(warehouseId, "A-01", [sku], null);
      if (!snapshot) throw new Error("expected a count snapshot");

      const [movement] = await ledger.applyCountVariances(
        {
          warehouseId,
          locationId: "A-01",
          countId,
          by: randomUUID(),
          lines: [{ sku, expectedVersion: snapshot.version, delta: -3 }],
        },
        null,
      );

      expect(movement).toMatchObject({
        type: "ADJUSTMENT",
        quantityDelta: -3,
        referenceId: countId,
      });
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(5);
    });

    it("applies a positive count variance to a previously empty stock key", async () => {
      const ledger = await factory();
      const [warehouseId, sku] = [newWarehouse(), uniqueSku()];
      const [snapshot] = await ledger.captureCountSnapshots(warehouseId, "A-01", [sku], null);
      if (!snapshot) throw new Error("expected a count snapshot");

      const [movement] = await ledger.applyCountVariances(
        {
          warehouseId,
          locationId: "A-01",
          countId: randomUUID(),
          by: randomUUID(),
          lines: [{ sku, expectedVersion: snapshot.version, delta: 4 }],
        },
        null,
      );

      expect(movement?.quantityDelta).toBe(4);
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(4);
    });

    it("does not partially apply a count when any snapshot is stale", async () => {
      const ledger = await factory();
      const [warehouseId, firstSku, secondSku] = [newWarehouse(), uniqueSku(), uniqueSku()];
      await ledger.append([
        move(warehouseId, firstSku, "A-01", 5),
        move(warehouseId, secondSku, "A-01", 5),
      ]);
      const snapshots = await ledger.captureCountSnapshots(
        warehouseId,
        "A-01",
        [firstSku, secondSku],
        null,
      );
      await ledger.append([move(warehouseId, secondSku, "A-01", 1)]);

      await expect(
        ledger.applyCountVariances(
          {
            warehouseId,
            locationId: "A-01",
            countId: randomUUID(),
            by: randomUUID(),
            lines: snapshots.map((snapshot) => ({
              sku: snapshot.sku,
              expectedVersion: snapshot.version,
              delta: -1,
            })),
          },
          null,
        ),
      ).rejects.toBeInstanceOf(StaleStockSnapshotError);
      expect(await ledger.balance(warehouseId, firstSku, "A-01")).toBe(5);
      expect(await ledger.balance(warehouseId, secondSku, "A-01")).toBe(6);
    });

    it("detects stock arriving after a zero-balance count snapshot", async () => {
      const ledger = await factory();
      const [warehouseId, sku] = [newWarehouse(), uniqueSku()];
      const [snapshot] = await ledger.captureCountSnapshots(warehouseId, "A-01", [sku], null);
      if (!snapshot) throw new Error("expected a count snapshot");
      await ledger.append([move(warehouseId, sku, "A-01", 2)]);

      await expect(
        ledger.applyCountVariances(
          {
            warehouseId,
            locationId: "A-01",
            countId: randomUUID(),
            by: randomUUID(),
            lines: [{ sku, expectedVersion: snapshot.version, delta: 0 }],
          },
          null,
        ),
      ).rejects.toBeInstanceOf(StaleStockSnapshotError);
    });

    it("does not let one warehouse's stock cover another warehouse's withdrawal", async () => {
      const ledger = await factory();
      const [w1, w2, sku] = [newWarehouse(), newWarehouse(), uniqueSku()];
      await ledger.append([move(w1, sku, "A-01", 10)]);
      await expect(ledger.append([move(w2, sku, "A-01", -1, "ISSUE")])).rejects.toBeInstanceOf(
        InsufficientStockError,
      );
      expect(await ledger.balance(w1, sku, "A-01")).toBe(10);
      expect(await ledger.balance(w2, sku, "A-01")).toBe(0);
    });

    it("applies a negative movement against an existing balance", async () => {
      // Regression: the Postgres upsert used to reject any negative delta.
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);
      await ledger.append([move(w, sku, "A-01", -4, "ISSUE")]);
      expect(await ledger.balance(w, sku, "A-01")).toBe(6);
    });

    it("rejects a negative first movement when no balance exists", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await expect(ledger.append([move(w, sku, "A-01", -1, "ISSUE")])).rejects.toBeInstanceOf(
        InsufficientStockError,
      );
      expect(await ledger.balance(w, sku, "A-01")).toBe(0);
    });

    it("rejects an overdraw and leaves the balance unchanged", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);
      await expect(ledger.append([move(w, sku, "A-01", -11, "ISSUE")])).rejects.toBeInstanceOf(
        InsufficientStockError,
      );
      expect(await ledger.balance(w, sku, "A-01")).toBe(10);
    });

    it("applies both legs of a transfer together", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);
      await ledger.append([
        move(w, sku, "A-01", -4, "TRANSFER_OUT"),
        move(w, sku, "B-02", 4, "TRANSFER_IN"),
      ]);
      expect(await ledger.balance(w, sku, "A-01")).toBe(6);
      expect(await ledger.balance(w, sku, "B-02")).toBe(4);
    });

    it("is atomic: a failing leg rolls back the whole batch", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);
      // First leg is valid; second withdraws from a location with no stock.
      await expect(
        ledger.append([
          move(w, sku, "A-01", -4, "TRANSFER_OUT"),
          move(w, sku, "B-02", -1, "TRANSFER_OUT"),
        ]),
      ).rejects.toBeInstanceOf(InsufficientStockError);
      expect(await ledger.balance(w, sku, "A-01")).toBe(10);
      expect(await ledger.balance(w, sku, "B-02")).toBe(0);
    });

    it("never lets concurrent withdrawals overdraw stock", async () => {
      const ledger = await factory();
      const [w, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(w, sku, "A-01", 10)]);

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () => ledger.append([move(w, sku, "A-01", -1, "ISSUE")])),
      );

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(10);
      for (const r of results) {
        if (r.status === "rejected") expect(r.reason).toBeInstanceOf(InsufficientStockError);
      }
      expect(await ledger.balance(w, sku, "A-01")).toBe(0);
    });

    it("reserves only available stock and makes a repeated reservation request idempotent", async () => {
      const ledger = await factory();
      const [warehouseId, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(warehouseId, sku, "A-01", 10), move(warehouseId, sku, "B-02", 8)]);
      const referenceId = randomUUID();
      const request = {
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 7,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId,
      };

      const first = await ledger.reserve(request);
      const retry = await ledger.reserve(request);
      expect(retry.id).toBe(first.id);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(3);
      expect(await ledger.availabilityForSku(warehouseId, sku)).toEqual([
        { locationId: "A-01", onHand: 10, available: 3 },
        { locationId: "B-02", onHand: 8, available: 8 },
      ]);
      expect(
        await ledger.activeReservationsForReference(
          warehouseId,
          "OUTBOUND_ORDER_LINE",
          referenceId,
        ),
      ).toEqual([first]);
      await expect(
        ledger.reserve({ ...request, reservationKey: randomUUID(), quantity: 4 }),
      ).rejects.toBeInstanceOf(InsufficientAvailableStockError);
      await expect(ledger.reserve({ ...request, quantity: 6 })).rejects.toBeInstanceOf(
        ReservationConflictError,
      );
    });

    it("does not allow movements to consume reserved stock and restores availability on release", async () => {
      const ledger = await factory();
      const [warehouseId, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(warehouseId, sku, "A-01", 10)]);
      const reservation = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 7,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: randomUUID(),
      });

      await expect(
        ledger.append([move(warehouseId, sku, "A-01", -4, "TRANSFER_OUT")]),
      ).rejects.toBeInstanceOf(InsufficientAvailableStockError);
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(10);
      await ledger.releaseReservation(reservation.id);
      await ledger.releaseReservation(reservation.id);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(10);
      expect(
        await ledger.activeReservationsForReference(
          warehouseId,
          "OUTBOUND_ORDER_LINE",
          reservation.referenceId,
        ),
      ).toEqual([]);
      await ledger.append([move(warehouseId, sku, "A-01", -10, "ISSUE")]);
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(0);
    });

    it("atomically issues picked stock and releases the unpicked reservation balance", async () => {
      const ledger = await factory();
      const [warehouseId, sku, orderLineId] = [newWarehouse(), uniqueSku(), randomUUID()];
      await ledger.append([move(warehouseId, sku, "A-01", 10)]);
      const reservation = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 6,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: orderLineId,
      });

      const settled = await ledger.settleReservation(
        {
          id: reservation.id,
          warehouseId,
          sku,
          locationId: "A-01",
          quantity: reservation.quantity,
          orderLineId,
          consumedQuantity: 4,
          pickTaskId: randomUUID(),
          createdBy: null,
        },
        null,
      );

      expect(settled).toMatchObject({
        status: "RELEASED",
        quantity: 6,
        consumedQuantity: 4,
      });
      expect(settled.releasedAt).toBeInstanceOf(Date);
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(6);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(6);
      expect(
        await ledger.activeReservationsForReference(
          warehouseId,
          "OUTBOUND_ORDER_LINE",
          orderLineId,
        ),
      ).toEqual([]);
      const fullReservation = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 6,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: orderLineId,
      });
      const consumed = await ledger.settleReservation(
        {
          id: fullReservation.id,
          warehouseId,
          sku,
          locationId: "A-01",
          quantity: fullReservation.quantity,
          orderLineId,
          consumedQuantity: 6,
          pickTaskId: randomUUID(),
          createdBy: null,
        },
        null,
      );
      expect(consumed).toMatchObject({ status: "CONSUMED", consumedQuantity: 6 });
      expect(consumed.consumedAt).toBeInstanceOf(Date);
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(0);
    });

    it("keeps picked stock reserved without issuing it until packing closes", async () => {
      const ledger = await factory();
      const [warehouseId, sku, orderLineId] = [newWarehouse(), uniqueSku(), randomUUID()];
      await ledger.append([move(warehouseId, sku, "A-01", 10)]);
      const reservation = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 6,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: orderLineId,
      });

      const retained = await ledger.retainReservationForPick(
        {
          id: reservation.id,
          warehouseId,
          sku,
          locationId: "A-01",
          allocatedQuantity: 6,
          pickedQuantity: 4,
          orderLineId,
          createdBy: null,
        },
        null,
      );
      expect(retained).toMatchObject({ status: "ACTIVE", quantity: 4, consumedQuantity: 0 });
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(10);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(6);

      const issued = await ledger.settleReservation(
        {
          id: reservation.id,
          warehouseId,
          sku,
          locationId: "A-01",
          quantity: 4,
          orderLineId,
          consumedQuantity: 4,
          pickTaskId: randomUUID(),
          createdBy: null,
        },
        null,
      );
      expect(issued).toMatchObject({ status: "CONSUMED", quantity: 4, consumedQuantity: 4 });
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(6);

      const zeroPickReservation = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 2,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: randomUUID(),
      });
      const released = await ledger.retainReservationForPick(
        {
          id: zeroPickReservation.id,
          warehouseId,
          sku,
          locationId: "A-01",
          allocatedQuantity: 2,
          pickedQuantity: 0,
          orderLineId: zeroPickReservation.referenceId,
          createdBy: null,
        },
        null,
      );
      expect(released).toMatchObject({ status: "RELEASED", consumedQuantity: 0 });
      expect(await ledger.balance(warehouseId, sku, "A-01")).toBe(6);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(6);
    });

    it("expires reservations and serializes concurrent reservations", async () => {
      const ledger = await factory();
      const [warehouseId, sku] = [newWarehouse(), uniqueSku()];
      await ledger.append([move(warehouseId, sku, "A-01", 10)]);
      const expiring = await ledger.reserve({
        reservationKey: randomUUID(),
        warehouseId,
        sku,
        locationId: "A-01",
        quantity: 2,
        referenceType: "OUTBOUND_ORDER_LINE",
        referenceId: randomUUID(),
        expiresAt: new Date(Date.now() + 500),
      });
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(8);
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(10);

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, index) =>
          ledger.reserve({
            reservationKey: randomUUID(),
            warehouseId,
            sku,
            locationId: "A-01",
            quantity: 2,
            referenceType: "OUTBOUND_ORDER_LINE",
            referenceId: `line-${index}`,
          }),
        ),
      );
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
      expect(await ledger.available(warehouseId, sku, "A-01")).toBe(0);
      expect(expiring.status).toBe("ACTIVE");
    });
  });
}
