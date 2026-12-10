import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import { createInboundModule, type MasterData } from "../../modules/inbound/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  number?: string;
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
  supplier: async (code) => (code === "ACME" ? { isActive: true } : null),
  item: async (sku) => (sku.startsWith("JAM-") ? { isActive: true, baseUom: "EA", units } : null),
};

async function start() {
  const app = express();
  app.use(express.json());
  app.use("/inbound", createInboundModule({ masterData }).router);
  app.use(errorHandler);
  return serve(app);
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

const order = (over: Record<string, unknown> = {}) => ({
  supplierCode: "ACME",
  expectedDate: "2026-03-01",
  externalRef: "PO-4711",
  lines: [
    { sku: "JAM-1", expectedQty: 10 },
    { sku: "JAM-2", uom: "CS", expectedQty: 5 },
  ],
  ...over,
});

describe("inbound order API", () => {
  it("creates an order and reads it back with its lines", async () => {
    const base = await start();
    const created = await call(base, "POST", "/orders", order());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      number: "IB-00000001",
      type: "PO",
      supplierCode: "ACME",
      status: "EXPECTED",
      expectedDate: "2026-03-01",
      externalRef: "PO-4711",
      version: 1,
    });
    expect(created.body?.lines).toEqual([
      { lineNo: 1, sku: "JAM-1", uom: "EA", expectedQty: 10, expectedBaseQty: 10, status: "OPEN" },
      { lineNo: 2, sku: "JAM-2", uom: "CS", expectedQty: 5, expectedBaseQty: 60, status: "OPEN" },
    ]);
    expect((await call(base, "GET", "/orders/IB-00000001")).body).toMatchObject({
      number: "IB-00000001",
    });
    const list = await call(base, "GET", "/orders?limit=10");
    expect(list.status).toBe(200);
    expect(list.body?.items).toHaveLength(1);
    expect(list.body?.items?.[0]).not.toHaveProperty("lines"); // the list is headers only
    expect(list.body?.nextAfter).toBeNull();
  });

  it("filters the list", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order());
    await call(base, "POST", "/orders", {
      type: "TRANSFER",
      lines: [{ sku: "JAM-1", expectedQty: 1 }],
    });
    expect((await call(base, "GET", "/orders?type=TRANSFER")).body?.items).toHaveLength(1);
    expect((await call(base, "GET", "/orders?supplierCode=ACME")).body?.items).toHaveLength(1);
    expect((await call(base, "GET", "/orders?status=CANCELLED")).body?.items).toHaveLength(0);
    expect((await call(base, "GET", "/orders?limit=1")).body?.nextAfter).toBe("IB-00000001");
  });

  it("validates a new order: 400, 409 and 422", async () => {
    const base = await start();
    expect((await call(base, "POST", "/orders", order({ lines: [] }))).status).toBe(400);
    expect((await call(base, "POST", "/orders", order({ extra: 1 }))).status).toBe(400);
    expect((await call(base, "POST", "/orders", order({ type: "RETURN" }))).status).toBe(400); // not creatable by hand
    expect(
      (await call(base, "POST", "/orders", order({ expectedDate: "01/03/2026" }))).status,
    ).toBe(400);
    expect(
      (await call(base, "POST", "/orders", order({ lines: [{ sku: "JAM-1", expectedQty: 0 }] })))
        .status,
    ).toBe(400);
    expect((await call(base, "POST", "/orders", order({ lines: [{ sku: "JAM-1" }] }))).status).toBe(
      400,
    );
    expect((await call(base, "POST", "/orders", order({ supplierCode: "NOPE" }))).status).toBe(422);
    expect((await call(base, "POST", "/orders", order({ supplierCode: null }))).status).toBe(422);
    expect(
      (await call(base, "POST", "/orders", order({ expectedDate: "2026-02-30" }))).status,
    ).toBe(422);
    expect(
      (await call(base, "POST", "/orders", order({ lines: [{ sku: "NOPE", expectedQty: 1 }] })))
        .status,
    ).toBe(422);
    expect((await call(base, "POST", "/orders", order())).status).toBe(201);
    expect((await call(base, "POST", "/orders", order())).status).toBe(409); // same external reference
  });

  it("refuses an unknown warehouse with 422 and a malformed one with 400", async () => {
    const base = await start();
    const other = await fetch(
      `${base}/inbound/warehouses/22222222-2222-4222-8222-222222222222/orders`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(order()),
      },
    );
    expect(other.status).toBe(422);
    const bad = await fetch(`${base}/inbound/warehouses/not-a-uuid/orders`);
    expect(bad.status).toBe(400);
  });

  it("answers 404 for an unknown order, or an order number that is malformed with 400", async () => {
    const base = await start();
    expect((await call(base, "GET", "/orders/IB-99999999")).status).toBe(404);
    expect((await call(base, "GET", "/orders/ORDER-1")).status).toBe(400);
    expect(
      (await call(base, "PATCH", "/orders/IB-99999999", { version: 1, expectedDate: null })).status,
    ).toBe(404);
    expect((await call(base, "POST", "/orders/IB-99999999/cancel", { version: 1 })).status).toBe(
      404,
    );
  });

  it("changes the header with the version, and refuses a stale one", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order());
    const patched = await call(base, "PATCH", "/orders/IB-00000001", {
      version: 1,
      expectedDate: "2026-04-01",
      externalRef: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      expectedDate: "2026-04-01",
      externalRef: null,
      version: 2,
    });
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001", { version: 1, expectedDate: null })).status,
    ).toBe(409);
    expect((await call(base, "PATCH", "/orders/IB-00000001", { expectedDate: null })).status).toBe(
      400,
    ); // no version
    expect((await call(base, "PATCH", "/orders/IB-00000001", { version: 2 })).status).toBe(400); // nothing to change
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001", { version: 2, number: "IB-00000009" }))
        .status,
    ).toBe(400);
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001", { version: 2, expectedDate: "2026-02-30" }))
        .status,
    ).toBe(422);
  });

  it("cancels an order, cancelling its lines, and refuses to cancel twice", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order());
    const cancelled = await call(base, "POST", "/orders/IB-00000001/cancel", { version: 1 });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body?.status).toBe("CANCELLED");
    expect(cancelled.body?.lines?.map((l) => l.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect((await call(base, "POST", "/orders/IB-00000001/cancel", { version: 2 })).status).toBe(
      422,
    );
    expect((await call(base, "POST", "/orders/IB-00000001/cancel", {})).status).toBe(400);
  });

  it("adds, changes and removes lines", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order());

    const added = await call(base, "POST", "/orders/IB-00000001/lines", {
      version: 1,
      sku: "JAM-2",
      expectedQty: 3,
    });
    expect(added.status).toBe(201);
    expect(added.body?.version).toBe(2);
    expect(added.body?.lines).toHaveLength(3);

    const changed = await call(base, "PATCH", "/orders/IB-00000001/lines/3", {
      version: 2,
      uom: "CS",
      expectedQty: 2,
    });
    expect(changed.status).toBe(200);
    expect(changed.body?.lines?.[2]).toMatchObject({
      lineNo: 3,
      uom: "CS",
      expectedQty: 2,
      expectedBaseQty: 24,
    });

    const removed = await call(base, "DELETE", "/orders/IB-00000001/lines/1?version=3");
    expect(removed.status).toBe(200);
    expect(removed.body?.lines?.map((l) => l.lineNo)).toEqual([2, 3]);
  });

  it("validates line requests: 400, 404, 409 and 422", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order({ lines: [{ sku: "JAM-1", expectedQty: 1 }] }));

    expect(
      (await call(base, "POST", "/orders/IB-00000001/lines", { sku: "JAM-1", expectedQty: 1 }))
        .status,
    ).toBe(400); // no version
    expect(
      (
        await call(base, "POST", "/orders/IB-00000001/lines", {
          version: 1,
          sku: "JAM-1",
          expectedQty: 1,
          extra: 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(base, "POST", "/orders/IB-00000001/lines", {
          version: 1,
          sku: "NOPE",
          expectedQty: 1,
        })
      ).status,
    ).toBe(422);
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001/lines/1", { version: 1, sku: "JAM-2" }))
        .status,
    ).toBe(400); // the SKU never changes
    expect((await call(base, "PATCH", "/orders/IB-00000001/lines/1", { version: 1 })).status).toBe(
      400,
    );
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001/lines/0", { version: 1, expectedQty: 1 }))
        .status,
    ).toBe(400);
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001/lines/9", { version: 1, expectedQty: 1 }))
        .status,
    ).toBe(404);
    expect(
      (await call(base, "PATCH", "/orders/IB-00000001/lines/1", { version: 1, uom: "BX" })).status,
    ).toBe(422);
    expect((await call(base, "DELETE", "/orders/IB-00000001/lines/1")).status).toBe(400); // no version
    expect((await call(base, "DELETE", "/orders/IB-00000001/lines/1?version=1")).status).toBe(422); // the last line
    expect((await call(base, "DELETE", "/orders/IB-00000001/lines/9?version=1")).status).toBe(404);
    expect(
      (
        await call(base, "POST", "/orders/IB-00000001/lines", {
          version: 1,
          sku: "JAM-2",
          expectedQty: 1,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(base, "POST", "/orders/IB-00000001/lines", {
          version: 1,
          sku: "JAM-2",
          expectedQty: 1,
        })
      ).status,
    ).toBe(409);
  });

  it("locks the lines of a cancelled order", async () => {
    const base = await start();
    await call(base, "POST", "/orders", order());
    await call(base, "POST", "/orders/IB-00000001/cancel", { version: 1 });
    expect(
      (
        await call(base, "POST", "/orders/IB-00000001/lines", {
          version: 2,
          sku: "JAM-1",
          expectedQty: 1,
        })
      ).status,
    ).toBe(422);
  });
});
