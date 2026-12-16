import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import { createInboundModule, type MasterData } from "../../modules/inbound/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  number?: string;
  status?: string;
  version?: number;
  lines?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  nextAfter?: string | null;
};

const WH = "11111111-1111-4111-8111-111111111111";
const units = [
  { uom: "EA", qtyInBase: 1 },
  { uom: "CS", qtyInBase: 12 },
];
const masterData: MasterData = {
  warehouse: async (id) => (id === WH ? { isActive: true } : null),
  supplier: async () => ({ isActive: true }),
  item: async () => ({ isActive: true, baseUom: "EA", units }),
};

async function start() {
  const app = express();
  app.use(express.json());
  app.use("/inbound", createInboundModule({ masterData }).router);
  app.use(errorHandler);
  const base = await serve(app);
  // An order with two lines for the ASNs to refer to.
  await call(base, "POST", "/orders", {
    supplierCode: "ACME",
    lines: [
      { sku: "JAM-1", expectedQty: 10 },
      { sku: "JAM-2", uom: "CS", expectedQty: 5 },
    ],
  });
  return base;
}

async function call(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/inbound/warehouses/${WH}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as ApiBody) : null };
}

const announce = (over: Record<string, unknown> = {}) => ({
  carrier: "DHL",
  tracking: "TRK-1",
  eta: "2026-03-02T09:30:00Z",
  lines: [
    { orderLineNo: 2, qty: 3, lotCode: "LOT-7", expiryDate: "2027-01-31" },
    { orderLineNo: 1, qty: 4 },
  ],
  ...over,
});
const ORDER = "/orders/IB-00000001";

describe("ASN API", () => {
  it("announces a shipment, moving the order to Arriving, and reads it back", async () => {
    const base = await start();
    const created = await call(base, "POST", `${ORDER}/asns`, announce());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      number: "AS-00000001",
      orderNumber: "IB-00000001",
      carrier: "DHL",
      tracking: "TRK-1",
      eta: "2026-03-02T09:30:00.000Z",
      status: "ANNOUNCED",
      version: 1,
    });
    expect(created.body?.lines).toEqual([
      {
        lineNo: 1,
        orderLineNo: 2,
        sku: "JAM-2",
        uom: "CS",
        qty: 3,
        qtyBase: 36,
        lotCode: "LOT-7",
        expiryDate: "2027-01-31",
      },
      {
        lineNo: 2,
        orderLineNo: 1,
        sku: "JAM-1",
        uom: "EA",
        qty: 4,
        qtyBase: 4,
        lotCode: null,
        expiryDate: null,
      },
    ]);
    expect((await call(base, "GET", ORDER)).body?.status).toBe("ARRIVING");
    expect((await call(base, "GET", "/asns/AS-00000001")).body).toMatchObject({
      number: "AS-00000001",
    });
  });

  it("lists the ASNs without their lines, filtered and paged", async () => {
    const base = await start();
    await call(base, "POST", `${ORDER}/asns`, announce());
    await call(base, "POST", `${ORDER}/asns`, announce({ tracking: "TRK-2" }));
    const list = await call(base, "GET", "/asns?limit=1");
    expect(list.status).toBe(200);
    expect(list.body?.items).toHaveLength(1);
    expect(list.body?.items?.[0]).not.toHaveProperty("lines");
    expect(list.body?.nextAfter).toBe("AS-00000001");
    expect((await call(base, "GET", "/asns?orderNumber=IB-00000001")).body?.items).toHaveLength(2);
    expect((await call(base, "GET", "/asns?status=CANCELLED")).body?.items).toHaveLength(0);
    expect((await call(base, "GET", "/asns?after=AS-00000001")).body?.items).toHaveLength(1);
  });

  it("validates a new ASN: 400, 404, 409 and 422", async () => {
    const base = await start();
    expect((await call(base, "POST", `${ORDER}/asns`, announce({ lines: [] }))).status).toBe(400);
    expect((await call(base, "POST", `${ORDER}/asns`, announce({ extra: 1 }))).status).toBe(400);
    expect((await call(base, "POST", `${ORDER}/asns`, announce({ eta: "tomorrow" }))).status).toBe(
      400,
    );
    expect(
      (await call(base, "POST", `${ORDER}/asns`, announce({ lines: [{ orderLineNo: 1, qty: 0 }] })))
        .status,
    ).toBe(400);
    expect(
      (
        await call(
          base,
          "POST",
          `${ORDER}/asns`,
          announce({ lines: [{ orderLineNo: 1, qty: 1, sku: "JAM-9" }] }),
        )
      ).status,
    ).toBe(400); // the SKU comes from the order
    expect((await call(base, "POST", "/orders/ORDER-1/asns", announce())).status).toBe(400);
    expect((await call(base, "POST", "/orders/IB-99999999/asns", announce())).status).toBe(404);
    expect(
      (await call(base, "POST", `${ORDER}/asns`, announce({ lines: [{ orderLineNo: 9, qty: 1 }] })))
        .status,
    ).toBe(422);
    expect(
      (
        await call(
          base,
          "POST",
          `${ORDER}/asns`,
          announce({ lines: [{ orderLineNo: 1, qty: 1, expiryDate: "2027-02-30" }] }),
        )
      ).status,
    ).toBe(422);
    expect((await call(base, "POST", `${ORDER}/asns`, announce())).status).toBe(201);
    expect((await call(base, "POST", `${ORDER}/asns`, announce())).status).toBe(409); // the same notice again
  });

  it("answers 404 for an unknown ASN, and 400 for a malformed number", async () => {
    const base = await start();
    expect((await call(base, "GET", "/asns/AS-99999999")).status).toBe(404);
    expect((await call(base, "GET", "/asns/IB-00000001")).status).toBe(400);
    expect(
      (await call(base, "PATCH", "/asns/AS-99999999", { version: 1, carrier: null })).status,
    ).toBe(404);
    expect((await call(base, "POST", "/asns/AS-99999999/cancel", { version: 1 })).status).toBe(404);
  });

  it("changes the header with the version, and refuses a stale one or anything else", async () => {
    const base = await start();
    await call(base, "POST", `${ORDER}/asns`, announce());
    const patched = await call(base, "PATCH", "/asns/AS-00000001", {
      version: 1,
      carrier: "UPS",
      eta: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ carrier: "UPS", eta: null, version: 2 });
    expect(
      (await call(base, "PATCH", "/asns/AS-00000001", { version: 1, carrier: "DHL" })).status,
    ).toBe(409);
    expect((await call(base, "PATCH", "/asns/AS-00000001", { carrier: "DHL" })).status).toBe(400); // no version
    expect((await call(base, "PATCH", "/asns/AS-00000001", { version: 2 })).status).toBe(400); // nothing to change
    expect((await call(base, "PATCH", "/asns/AS-00000001", { version: 2, lines: [] })).status).toBe(
      400,
    ); // lines are fixed
    expect(
      (await call(base, "PATCH", "/asns/AS-00000001", { version: 2, eta: "soon" })).status,
    ).toBe(400);
  });

  it("cancels an ASN and takes the order back to Expected, and refuses to cancel twice", async () => {
    const base = await start();
    await call(base, "POST", `${ORDER}/asns`, announce());
    const cancelled = await call(base, "POST", "/asns/AS-00000001/cancel", { version: 1 });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: "CANCELLED", version: 2 });
    expect((await call(base, "GET", ORDER)).body?.status).toBe("EXPECTED");
    expect((await call(base, "POST", "/asns/AS-00000001/cancel", { version: 2 })).status).toBe(422);
    expect((await call(base, "POST", "/asns/AS-00000001/cancel", {})).status).toBe(400);
  });

  it("keeps the order's lines locked while an ASN is live, and frees them once it is cancelled", async () => {
    const base = await start();
    await call(base, "POST", `${ORDER}/asns`, announce());
    const locked = await call(base, "POST", `${ORDER}/lines`, {
      version: 2,
      sku: "JAM-1",
      expectedQty: 1,
    });
    expect(locked.status).toBe(422);
    await call(base, "POST", "/asns/AS-00000001/cancel", { version: 1 });
    const free = await call(base, "POST", `${ORDER}/lines`, {
      version: 3,
      sku: "JAM-1",
      expectedQty: 1,
    });
    expect(free.status).toBe(201);
  });
});
