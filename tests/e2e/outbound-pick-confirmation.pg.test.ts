import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  PgUnitOfWork,
  type DatabaseTransaction,
  type UnitOfWork,
} from "../../shared/database/index.js";
import { createInventoryModule, PgStockLedger } from "../../modules/inventory/index.js";
import { createMovement } from "../../modules/inventory/domain/stock-movement.js";
import { OrderService } from "../../modules/outbound/application/order-service.js";
import { PackingService } from "../../modules/outbound/application/packing-service.js";
import { PickWaveService } from "../../modules/outbound/application/pick-wave-service.js";
import type { OutboundStock } from "../../modules/outbound/application/ports.js";
import { PgOutboundRepository } from "../../modules/outbound/infrastructure/pg-outbound-repository.js";
import { PgIdempotencyStore } from "../../shared/http/pg-idempotency-store.js";

const postgresEnabled = process.env.LEDGER_DRIVER === "postgres";
const pool = postgresEnabled
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : undefined;
const database = () => {
  if (!pool) throw new Error("Postgres pool not initialized");
  return pool;
};

afterAll(async () => {
  await pool?.end();
});

const suite = postgresEnabled ? describe : describe.skip;

suite("PostgreSQL outbound pick confirmation", () => {
  async function scenario() {
    const pool = database();
    const ledger = new PgStockLedger(pool);
    const inventory = createInventoryModule({ ledger });
    const repository = new PgOutboundRepository(pool);
    const idempotencyStore = new PgIdempotencyStore(pool);
    const unitOfWork = new PgUnitOfWork(pool);
    const warehouseId = randomUUID();
    const sku = `SKU-${randomUUID()}`;
    const stock: OutboundStock = {
      availabilityForSku: async (warehouse, item) =>
        (await inventory.getAvailabilityForSku(warehouse, item)).map(
          ({ locationId, available }) => ({ locationId, available }),
        ),
      activeReservationsForOrderLine: async (warehouse, orderLineId) =>
        inventory.activeReservationsForReference(warehouse, "OUTBOUND_ORDER_LINE", orderLineId),
      reserve: async (input) => {
        const reservation = await inventory.reserveIfAvailable({
          ...input,
          referenceType: "OUTBOUND_ORDER_LINE",
          referenceId: input.orderLineId,
          expiresAt: null,
        });
        return reservation
          ? {
              id: reservation.id,
              locationId: reservation.locationId,
              quantity: reservation.quantity,
              expiresAt: reservation.expiresAt,
            }
          : null;
      },
      release: async (reservationId, by) => {
        await inventory.releaseReservation(reservationId, by);
      },
      retainReservationForPick: async (input, transaction) =>
        (await inventory.retainReservationForPick(
          {
            id: input.reservationId,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.locationId,
            allocatedQuantity: input.allocatedQuantity,
            pickedQuantity: input.pickedQuantity,
            orderLineId: input.orderLineId,
            createdBy: input.createdBy,
          },
          transaction,
        )) !== null,
      settleReservation: async (input, transaction) =>
        (await inventory.settleReservation(
          {
            id: input.reservationId,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.locationId,
            quantity: input.quantity,
            orderLineId: input.orderLineId,
            consumedQuantity: input.consumedQuantity,
            pickTaskId: input.pickTaskId,
            createdBy: input.createdBy,
          },
          transaction,
        )) !== null,
    };
    const orders = new OrderService(
      repository,
      {
        warehouse: async () => ({ isActive: true }),
        customer: async () => ({ isActive: true }),
        item: async () => ({
          isActive: true,
          baseUom: "EA",
          units: [{ uom: "EA", qtyInBase: 1 }],
        }),
      },
      stock,
    );
    const waves = new PickWaveService(
      repository,
      orders,
      stock,
      unitOfWork,
      (key, userId, status, body, transaction) =>
        idempotencyStore.complete(key, userId, status, body, transaction),
    );
    const packing = new PackingService(repository, stock, unitOfWork);
    await ledger.append([
      createMovement({
        warehouseId,
        sku,
        locationId: "A-01",
        quantityDelta: 2,
        type: "RECEIPT",
      }),
    ]);
    const created = await orders.create(warehouseId, {
      customerCode: "PICK-TEST",
      externalRef: randomUUID(),
      shipTo: {
        lines: ["12 Test Street"],
        city: "Cairo",
        region: null,
        postal: null,
        country: "EG",
      },
      lines: [{ sku, orderedQty: 2 }],
    });
    if (!created.ok) throw created.error;
    const allocated = await orders.allocate(warehouseId, created.value.number, 1);
    if (!allocated.ok) throw allocated.error;
    const wave = await waves.create(warehouseId, [created.value.number]);
    if (!wave.ok) throw wave.error;
    return {
      warehouseId,
      sku,
      ledger,
      stock,
      orders,
      waves,
      packing,
      unitOfWork,
      repository,
      idempotencyStore,
      wave: wave.value,
      task: wave.value.pickList[0],
    };
  }

  it("retains picked stock until a verified packing session posts the issue", async () => {
    const state = await scenario();
    if (!state.task) throw new Error("expected a pick task");
    const key = randomUUID();
    const userId = `pick-test-${randomUUID()}`;
    const hash = randomUUID();
    expect(await state.idempotencyStore.begin(key, userId, hash, 60_000)).toEqual({
      kind: "claimed",
    });

    const confirmed = await state.waves.confirmTask(
      state.warehouseId,
      state.wave.number,
      state.task.id,
      1,
      state.task.quantity,
      key,
      userId,
    );
    if (!confirmed.ok) throw confirmed.error;
    expect(confirmed.value).toMatchObject({ status: "COMPLETED" });
    expect(await state.ledger.balance(state.warehouseId, state.sku, "A-01")).toBe(2);
    expect(
      await state.repository.getOrder(state.warehouseId, state.task.orderNumber),
    ).toMatchObject({ status: "PICKED" });

    const replay = await state.idempotencyStore.begin(key, userId, hash, 60_000);
    expect(replay).toMatchObject({
      kind: "replay",
      status: 200,
      body: JSON.parse(JSON.stringify(confirmed.value)),
    });
    const cartonType = await state.packing.createCartonType({
      code: `BOX-${randomUUID()}`,
      name: "Standard box",
    });
    if (!cartonType.ok) throw cartonType.error;
    const pickedOrder = await state.repository.getOrder(state.warehouseId, state.task.orderNumber);
    if (!pickedOrder) throw new Error("expected a picked order");
    const session = await state.packing.start(
      state.warehouseId,
      state.task.orderNumber,
      pickedOrder.version,
    );
    if (!session.ok || !session.value.packingSession)
      throw session.ok ? new Error("expected a packing session") : session.error;
    const added = await state.packing.addCarton(
      state.warehouseId,
      state.task.orderNumber,
      session.value.packingSession.id,
      session.value.packingSession.version,
      cartonType.value.code,
      [{ lineNo: 1, baseQuantity: Number(state.task.quantity) }],
    );
    if (!added.ok || !added.value.packingSession)
      throw added.ok ? new Error("expected packing carton details") : added.error;
    const failingUnitOfWork: UnitOfWork = {
      execute: <T>(work: (transaction: DatabaseTransaction) => Promise<T>) =>
        state.unitOfWork.execute(async (transaction) => {
          await work(transaction);
          throw new Error("forced packing unit-of-work failure");
        }),
    };
    const failingPacking = new PackingService(state.repository, state.stock, failingUnitOfWork);
    await expect(
      failingPacking.close(
        state.warehouseId,
        state.task.orderNumber,
        added.value.packingSession.id,
        added.value.packingSession.version,
      ),
    ).rejects.toThrow("forced packing unit-of-work failure");
    expect(await state.ledger.balance(state.warehouseId, state.sku, "A-01")).toBe(2);
    expect(
      await state.ledger.activeReservationsForReference(
        state.warehouseId,
        "OUTBOUND_ORDER_LINE",
        state.task.orderLineId,
      ),
    ).toMatchObject([{ id: state.task.reservationId, quantity: state.task.quantity }]);
    expect(
      await state.repository.getOrder(state.warehouseId, state.task.orderNumber),
    ).toMatchObject({ status: "PICKED", packingSession: { status: "OPEN", version: 2 } });
    const packed = await state.packing.close(
      state.warehouseId,
      state.task.orderNumber,
      added.value.packingSession.id,
      added.value.packingSession.version,
    );
    if (!packed.ok) throw packed.error;
    expect(packed.value).toMatchObject({
      status: "PACKED",
      packingSession: { status: "CLOSED" },
    });
    expect(await state.ledger.balance(state.warehouseId, state.sku, "A-01")).toBe(0);
  });

  it("rolls back reservation trimming, pick state, and idempotency completion on failure", async () => {
    const state = await scenario();
    if (!state.task) throw new Error("expected a pick task");
    const key = randomUUID();
    const userId = `pick-test-${randomUUID()}`;
    const hash = randomUUID();
    expect(await state.idempotencyStore.begin(key, userId, hash, 60_000)).toEqual({
      kind: "claimed",
    });
    const failingWaves = new PickWaveService(
      state.repository,
      state.orders,
      state.stock,
      new PgUnitOfWork(database()),
      async (idempotencyKey, principal, status, body, transaction) => {
        await state.idempotencyStore.complete(idempotencyKey, principal, status, body, transaction);
        throw new Error("forced unit-of-work failure");
      },
    );

    await expect(
      failingWaves.confirmTask(
        state.warehouseId,
        state.wave.number,
        state.task.id,
        1,
        state.task.quantity - 1,
        key,
        userId,
      ),
    ).rejects.toThrow("forced unit-of-work failure");
    expect(await state.ledger.balance(state.warehouseId, state.sku, "A-01")).toBe(2);
    expect(
      await state.ledger.activeReservationsForReference(
        state.warehouseId,
        "OUTBOUND_ORDER_LINE",
        state.task.orderLineId,
      ),
    ).toMatchObject([{ id: state.task.reservationId, quantity: state.task.quantity }]);
    expect(
      await state.repository.getPickTaskForConfirmation(
        state.warehouseId,
        state.wave.number,
        state.task.id,
        null,
      ),
    ).toMatchObject({
      wave: { status: "RELEASED" },
      task: { status: "OPEN", version: 1 },
      order: { status: "PICKING" },
    });
    expect(await state.idempotencyStore.begin(key, userId, hash, 60_000)).toEqual({
      kind: "in_progress",
    });
    await state.idempotencyStore.release(key, userId);
  });
});
