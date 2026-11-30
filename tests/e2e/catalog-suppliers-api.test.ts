import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import { createCatalogModule } from "../../modules/catalog/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  items?: Array<Record<string, unknown>>;
  nextAfter?: string | null;
};

async function start() {
  const m = createCatalogModule();
  await m.items.create({ sku: "JAM-1", description: "Strawberry jam", baseUom: "EA" });
  const app = express();
  app.use(express.json());
  app.use("/catalog", m.router);
  app.use(errorHandler);
  return serve(app);
}

async function call(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/catalog${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as ApiBody) : null };
}

describe("supplier API", () => {
  it("creates, reads, lists and updates a supplier", async () => {
    const base = await start();
    const created = await call(base, "POST", "/suppliers", {
      code: "ACME",
      name: "Acme Foods",
      leadTimeDays: 14,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      code: "ACME",
      name: "Acme Foods",
      status: "ACTIVE",
      leadTimeDays: 14,
      version: 1,
    });

    expect((await call(base, "GET", "/suppliers/ACME")).body).toMatchObject({ code: "ACME" });
    const list = await call(base, "GET", "/suppliers?limit=10");
    expect(list.status).toBe(200);
    expect(list.body?.items).toHaveLength(1);
    expect(list.body?.nextAfter).toBeNull();

    const patched = await call(base, "PATCH", "/suppliers/ACME", {
      version: 1,
      status: "INACTIVE",
      leadTimeDays: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ status: "INACTIVE", leadTimeDays: null, version: 2 });
    expect((await call(base, "GET", "/suppliers?status=ACTIVE")).body?.items).toHaveLength(0);
  });

  it("validates the request: 400, 404, 409 and 422", async () => {
    const base = await start();
    await call(base, "POST", "/suppliers", { code: "ACME", name: "Acme" });

    expect((await call(base, "POST", "/suppliers", { code: "bad code", name: "X" })).status).toBe(
      400,
    );
    expect((await call(base, "POST", "/suppliers", { code: "OK" })).status).toBe(400);
    expect(
      (await call(base, "POST", "/suppliers", { code: "OK", name: "X", extra: 1 })).status,
    ).toBe(400);
    expect(
      (await call(base, "POST", "/suppliers", { code: "OK", name: "X", leadTimeDays: 400 })).status,
    ).toBe(400);
    expect((await call(base, "POST", "/suppliers", { code: "acme", name: "Again" })).status).toBe(
      409,
    );
    expect((await call(base, "GET", "/suppliers/NOPE")).status).toBe(404);
    expect((await call(base, "GET", "/suppliers?limit=0")).status).toBe(400);
    expect((await call(base, "PATCH", "/suppliers/ACME", { name: "No version" })).status).toBe(400);
    expect((await call(base, "PATCH", "/suppliers/ACME", { version: 1 })).status).toBe(400);
    expect(
      (await call(base, "PATCH", "/suppliers/ACME", { version: 1, code: "RENAMED" })).status,
    ).toBe(400);
    expect((await call(base, "PATCH", "/suppliers/ACME", { version: 1, name: "A" })).status).toBe(
      200,
    );
    expect((await call(base, "PATCH", "/suppliers/ACME", { version: 1, name: "B" })).status).toBe(
      409,
    );
    expect((await call(base, "PATCH", "/suppliers/NOPE", { version: 1, name: "B" })).status).toBe(
      404,
    );
  });

  it("links, lists and unlinks the suppliers of an item", async () => {
    const base = await start();
    await call(base, "POST", "/suppliers", { code: "ACME", name: "Acme" });
    await call(base, "POST", "/suppliers", { code: "BETA", name: "Beta" });

    const first = await call(base, "PUT", "/items/JAM-1/suppliers/ACME", { supplierSku: "AC-1" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      supplier: { code: "ACME" },
      supplierSku: "AC-1",
      isPrimary: true,
    });
    expect((await call(base, "PUT", "/items/JAM-1/suppliers/BETA")).body).toMatchObject({
      isPrimary: false,
    }); // no body at all
    expect(
      (await call(base, "PUT", "/items/JAM-1/suppliers/BETA", { isPrimary: true })).body,
    ).toMatchObject({ isPrimary: true });

    const list = await call(base, "GET", "/items/JAM-1/suppliers");
    expect(list.body?.items?.map((l) => (l.supplier as { code: string }).code)).toEqual([
      "BETA",
      "ACME",
    ]);

    expect((await call(base, "PUT", "/items/JAM-1/suppliers/ACME", { surprise: 1 })).status).toBe(
      400,
    );
    expect((await call(base, "PUT", "/items/NOPE/suppliers/ACME")).status).toBe(404);
    expect((await call(base, "PUT", "/items/JAM-1/suppliers/NOPE")).status).toBe(404);
    expect((await call(base, "DELETE", "/items/JAM-1/suppliers/ACME")).status).toBe(204);
    expect((await call(base, "DELETE", "/items/JAM-1/suppliers/ACME")).status).toBe(404);
  });

  it("refuses to link an inactive supplier to another item with 422", async () => {
    const base = await start();
    await call(base, "POST", "/suppliers", { code: "ACME", name: "Acme" });
    await call(base, "PATCH", "/suppliers/ACME", { version: 1, status: "INACTIVE" });
    expect((await call(base, "PUT", "/items/JAM-1/suppliers/ACME")).status).toBe(422);
  });
});
