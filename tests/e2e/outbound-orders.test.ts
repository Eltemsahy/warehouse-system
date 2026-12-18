import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import {
  createOutboundModule,
  type OutboundMasterData,
  type OutboundStock,
} from "../../modules/outbound/index.js";
import { createInventoryModule, InMemoryLedger } from "../../modules/inventory/index.js";
import { createMovement } from "../../modules/inventory/domain/stock-movement.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  number?: string;
  version?: number;
  status?: string;
  lines?: Array<Record<string, unknown>>;
  holds?: Array<Record<string, unknown>>;
  statusHistory?: Array<Record<string, unknown>>;
  allocations?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  orders?: Array<Record<string, unknown>>;
  pickList?: Array<Record<string, unknown>>;
};

const WAREHOUSE = "11111111-1111-4111-8111-111111111111";
const masterData: OutboundMasterData = {
  warehouse: async (id) => (id === WAREHOUSE ? { isActive: true } : null),
  customer: async (code) => (code === "ACME" ? { isActive: true } : null),
  item: async (sku) =>
    sku.startsWith("WIDGET-")
      ? {
          isActive: true,
          baseUom: "EA",
          units: [
            { uom: "EA", qtyInBase: 1 },
            { uom: "CS", qtyInBase: 12 },
          ],
        }
      : null,
};

async function start(stock: Array<{ sku: string; locationId: string; quantity: number }> = []) {
  const ledger = new InMemoryLedger();
  await ledger.append(
    stock.map(({ sku, locationId, quantity }) =>
      createMovement({
        warehouseId: WAREHOUSE,
        sku,
        locationId,
        quantityDelta: quantity,
        type: "RECEIPT",
      }),
    ),
  );
  const inventory = createInventoryModule({ ledger });
  const outboundStock: OutboundStock = {
    availabilityForSku: async (warehouseId, sku) =>
      (await inventory.getAvailabilityForSku(warehouseId, sku)).map(
        ({ locationId, available }) => ({ locationId, available }),
      ),
    activeReservationsForOrderLine: (warehouseId, orderLineId) =>
      inventory.activeReservationsForReference(warehouseId, "OUTBOUND_ORDER_LINE", orderLineId),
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
  };
  const app = express();
  app.use(express.json());
  app.use("/outbound", createOutboundModule({ masterData, stock: outboundStock }).router);
  app.use(errorHandler);
  return { base: await serve(app), inventory };
}

async function call(base: string, method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}/outbound/warehouses/${WAREHOUSE}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as ApiBody) : null,
  };
}

const address = {
  lines: ["12 Warehouse Road"],
  city: "Cairo",
  region: null,
  postal: "11511",
  country: "EG",
};

const orderInput = (over: Record<string, unknown> = {}) => ({
  customerCode: "ACME",
  externalRef: "WEB-4711",
  shipTo: address,
  billTo: address,
  requiredShipDate: "2026-12-31",
  lines: [
    { sku: "WIDGET-1", orderedQty: 4 },
    { sku: "WIDGET-2", uom: "CS", orderedQty: 2 },
  ],
  ...over,
});

describe("outbound order API", () => {
  it("creates an order with address snapshots and converted line quantities", async () => {
    const { base } = await start();
    const created = await call(base, "POST", "/orders", orderInput());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      number: "OB-00000001",
      customerCode: "ACME",
      status: "OPEN",
      version: 1,
      shipTo: address,
      billTo: address,
      lines: [
        { lineNo: 1, sku: "WIDGET-1", uom: "EA", orderedQty: 4, orderedBaseQty: 4 },
        { lineNo: 2, sku: "WIDGET-2", uom: "CS", orderedQty: 2, orderedBaseQty: 24 },
      ],
      statusHistory: [{ fromStatus: null, toStatus: "OPEN" }],
    });
    expect((await call(base, "GET", "/orders/OB-00000001")).body?.number).toBe("OB-00000001");
    expect((await call(base, "GET", "/orders?customerCode=ACME")).body?.items).toHaveLength(1);
  });

  it("tracks multiple holds and only reopens the order after all are released", async () => {
    const { base } = await start();
    await call(base, "POST", "/orders", orderInput());
    const first = await call(base, "POST", "/orders/OB-00000001/holds", {
      version: 1,
      reason: "Address verification",
    });
    expect(first.body).toMatchObject({ status: "ON_HOLD", version: 2 });
    const firstHold = first.body?.holds?.[0]?.id as string;
    const second = await call(base, "POST", "/orders/OB-00000001/holds", {
      version: 2,
      reason: "Payment review",
    });
    expect(second.body?.version).toBe(3);
    const secondHold = second.body?.holds?.[1]?.id as string;

    const partial = await call(base, "DELETE", `/orders/OB-00000001/holds/${firstHold}`, {
      version: 3,
    });
    expect(partial.body).toMatchObject({ status: "ON_HOLD", version: 4 });
    const released = await call(base, "DELETE", `/orders/OB-00000001/holds/${secondHold}`, {
      version: 4,
    });
    expect(released.body).toMatchObject({ status: "OPEN", version: 5 });
    expect(released.body?.statusHistory?.map((change) => change.toStatus)).toEqual([
      "OPEN",
      "ON_HOLD",
      "OPEN",
    ]);
  });

  it("cancels open and held orders, prevents duplicate active external refs, and validates input", async () => {
    const { base } = await start();
    expect((await call(base, "POST", "/orders", orderInput({ lines: [] }))).status).toBe(400);
    expect(
      (await call(base, "POST", "/orders", orderInput({ customerCode: "MISSING" }))).status,
    ).toBe(422);
    expect(
      (await call(base, "POST", "/orders", orderInput({ shipTo: { ...address, country: "eg" } })))
        .status,
    ).toBe(400);
    expect((await call(base, "POST", "/orders", orderInput({ externalRef: "   " }))).status).toBe(
      422,
    );

    await call(base, "POST", "/orders", orderInput());
    expect((await call(base, "POST", "/orders", orderInput())).status).toBe(409);
    const cancelled = await call(base, "POST", "/orders/OB-00000001/cancel", { version: 1 });
    expect(cancelled.body).toMatchObject({ status: "CANCELLED", version: 2 });
    expect(cancelled.body?.statusHistory?.map((change) => change.toStatus)).toEqual([
      "OPEN",
      "CANCELLED",
    ]);
    expect((await call(base, "POST", "/orders/OB-00000001/cancel", { version: 2 })).status).toBe(
      200,
    );
    expect((await call(base, "POST", "/orders", orderInput())).status).toBe(201);
  });

  it("partially allocates shortages, retries after replenishment, and releases reservations on cancellation", async () => {
    const { base, inventory } = await start([{ sku: "WIDGET-1", locationId: "A-01", quantity: 2 }]);
    await call(base, "POST", "/orders", orderInput());

    const backordered = await call(base, "POST", "/orders/OB-00000001/allocate", { version: 1 });
    expect(backordered.body).toMatchObject({
      status: "BACKORDERED",
      version: 2,
      allocations: [{ lineNo: 1, sku: "WIDGET-1", locationId: "A-01", quantity: 2 }],
    });
    expect(await inventory.getAvailable(WAREHOUSE, "WIDGET-1", "A-01")).toBe(0);

    const firstRestock = await inventory.adjust.execute({
      warehouseId: WAREHOUSE,
      sku: "WIDGET-1",
      locationId: "A-01",
      delta: 2,
      reason: "replenishment",
    });
    const secondRestock = await inventory.adjust.execute({
      warehouseId: WAREHOUSE,
      sku: "WIDGET-2",
      locationId: "B-01",
      delta: 24,
      reason: "replenishment",
    });
    expect(firstRestock.ok).toBe(true);
    expect(secondRestock.ok).toBe(true);

    const allocated = await call(base, "POST", "/orders/OB-00000001/allocate", { version: 2 });
    expect(allocated.body).toMatchObject({
      status: "ALLOCATED",
      version: 3,
      allocations: [
        { lineNo: 1, sku: "WIDGET-1", quantity: 2 },
        { lineNo: 1, sku: "WIDGET-1", quantity: 2 },
        { lineNo: 2, sku: "WIDGET-2", quantity: 24 },
      ],
    });
    expect(allocated.body?.statusHistory?.map((change) => change.toStatus)).toEqual([
      "OPEN",
      "BACKORDERED",
      "ALLOCATED",
    ]);

    const cancelled = await call(base, "POST", "/orders/OB-00000001/cancel", { version: 3 });
    expect(cancelled.body).toMatchObject({ status: "CANCELLED", version: 4, allocations: [] });
    expect(await inventory.getAvailable(WAREHOUSE, "WIDGET-1", "A-01")).toBe(4);
    expect(await inventory.getAvailable(WAREHOUSE, "WIDGET-2", "B-01")).toBe(24);
  });

  it("does not reserve the same order twice when allocation requests race", async () => {
    const { base, inventory } = await start([
      { sku: "WIDGET-1", locationId: "A-01", quantity: 4 },
      { sku: "WIDGET-2", locationId: "B-01", quantity: 24 },
    ]);
    await call(base, "POST", "/orders", orderInput());

    const results = await Promise.all([
      call(base, "POST", "/orders/OB-00000001/allocate", { version: 1 }),
      call(base, "POST", "/orders/OB-00000001/allocate", { version: 1 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const order = await call(base, "GET", "/orders/OB-00000001");
    expect(order.body).toMatchObject({ status: "ALLOCATED", version: 2 });
    expect(
      order.body?.allocations?.reduce(
        (total, allocation) => total + Number(allocation.quantity),
        0,
      ),
    ).toBe(28);
    expect(await inventory.getAvailable(WAREHOUSE, "WIDGET-1", "A-01")).toBe(0);
    expect(await inventory.getAvailable(WAREHOUSE, "WIDGET-2", "B-01")).toBe(0);
  });

  it("releases fully allocated orders into a wave with a persisted location-sorted pick list", async () => {
    const { base } = await start([
      { sku: "WIDGET-1", locationId: "A-01", quantity: 4 },
      { sku: "WIDGET-2", locationId: "B-01", quantity: 24 },
    ]);
    await call(base, "POST", "/orders", orderInput());
    const allocated = await call(base, "POST", "/orders/OB-00000001/allocate", { version: 1 });
    expect(allocated.body?.status).toBe("ALLOCATED");

    const released = await call(base, "POST", "/waves", {
      orderNumbers: ["OB-00000001"],
    });
    expect(released.status).toBe(201);
    expect(released.body).toMatchObject({
      number: "WV-00000001",
      status: "RELEASED",
      orders: [{ number: "OB-00000001" }],
      pickList: [
        { orderNumber: "OB-00000001", lineNo: 1, sku: "WIDGET-1", locationId: "A-01", quantity: 4 },
        {
          orderNumber: "OB-00000001",
          lineNo: 2,
          sku: "WIDGET-2",
          locationId: "B-01",
          quantity: 24,
        },
      ],
    });
    const picking = await call(base, "GET", "/orders/OB-00000001");
    expect(picking.body).toMatchObject({
      status: "PICKING",
      version: 3,
      statusHistory: [{ toStatus: "OPEN" }, { toStatus: "ALLOCATED" }, { toStatus: "PICKING" }],
    });
    expect(picking.body?.allocations).toHaveLength(2);
    expect((await call(base, "GET", "/waves")).body?.items).toMatchObject([
      { number: "WV-00000001", status: "RELEASED" },
    ]);
    expect(
      (await call(base, "GET", "/waves/WV-00000001")).body?.pickList?.map(
        ({ locationId }) => locationId,
      ),
    ).toEqual(["A-01", "B-01"]);
    expect(
      (
        await call(base, "POST", "/waves", {
          orderNumbers: ["OB-00000001"],
        })
      ).status,
    ).toBe(422);
  });

  it("rejects a mixed eligible and ineligible wave without changing any order", async () => {
    const { base } = await start([
      { sku: "WIDGET-1", locationId: "A-01", quantity: 4 },
      { sku: "WIDGET-2", locationId: "B-01", quantity: 24 },
    ]);
    await call(base, "POST", "/orders", orderInput());
    await call(base, "POST", "/orders", orderInput({ externalRef: "WEB-4712" }));
    await call(base, "POST", "/orders/OB-00000001/allocate", { version: 1 });

    const rejected = await call(base, "POST", "/waves", {
      orderNumbers: ["OB-00000001", "OB-00000002"],
    });
    expect(rejected.status).toBe(422);
    expect((await call(base, "GET", "/orders/OB-00000001")).body).toMatchObject({
      status: "ALLOCATED",
      version: 2,
    });
    expect((await call(base, "GET", "/waves")).body?.items).toEqual([]);
  });
});
