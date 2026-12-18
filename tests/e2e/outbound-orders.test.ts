import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import { createOutboundModule, type OutboundMasterData } from "../../modules/outbound/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  number?: string;
  version?: number;
  status?: string;
  lines?: Array<Record<string, unknown>>;
  holds?: Array<Record<string, unknown>>;
  statusHistory?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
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

async function start() {
  const app = express();
  app.use(express.json());
  app.use("/outbound", createOutboundModule({ masterData }).router);
  app.use(errorHandler);
  return serve(app);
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
    const base = await start();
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
    const base = await start();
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
    const base = await start();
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
      422,
    );
    expect((await call(base, "POST", "/orders", orderInput())).status).toBe(201);
  });
});
