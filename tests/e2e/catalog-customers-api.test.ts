import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../apps/api/src/http.js";
import { createCatalogModule } from "../../modules/catalog/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  id?: string;
  items?: Array<Record<string, unknown>>;
  nextAfter?: string | null;
};

async function start() {
  const m = createCatalogModule();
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

const street = { type: "SHIP", lines: ["12 Corniche Road"], city: "Alexandria", country: "EG" };
const NO_SUCH = "00000000-0000-4000-8000-000000000000";

describe("customer API", () => {
  it("creates, reads, lists and updates a customer", async () => {
    const base = await start();
    const created = await call(base, "POST", "/customers", {
      code: "NILE",
      name: "Nile Retail",
      defaultCarrierService: "STD-GROUND",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      code: "NILE",
      status: "ACTIVE",
      defaultCarrierService: "STD-GROUND",
      version: 1,
    });

    expect((await call(base, "GET", "/customers/NILE")).body).toMatchObject({ code: "NILE" });
    const list = await call(base, "GET", "/customers?limit=10");
    expect(list.status).toBe(200);
    expect(list.body?.items).toHaveLength(1);
    expect(list.body?.nextAfter).toBeNull();

    const patched = await call(base, "PATCH", "/customers/NILE", {
      version: 1,
      status: "INACTIVE",
      defaultCarrierService: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      status: "INACTIVE",
      defaultCarrierService: null,
      version: 2,
    });
    expect((await call(base, "GET", "/customers?status=ACTIVE")).body?.items).toHaveLength(0);
  });

  it("validates the request: 400, 404, 409", async () => {
    const base = await start();
    await call(base, "POST", "/customers", { code: "NILE", name: "Nile" });
    expect((await call(base, "POST", "/customers", { code: "bad code", name: "X" })).status).toBe(
      400,
    );
    expect((await call(base, "POST", "/customers", { code: "OK" })).status).toBe(400);
    expect(
      (await call(base, "POST", "/customers", { code: "OK", name: "X", extra: 1 })).status,
    ).toBe(400);
    expect((await call(base, "POST", "/customers", { code: "nile", name: "Again" })).status).toBe(
      409,
    );
    expect((await call(base, "GET", "/customers/NOPE")).status).toBe(404);
    expect((await call(base, "GET", "/customers?limit=0")).status).toBe(400);
    expect((await call(base, "PATCH", "/customers/NILE", { name: "No version" })).status).toBe(400);
    expect((await call(base, "PATCH", "/customers/NILE", { version: 1 })).status).toBe(400);
    expect(
      (await call(base, "PATCH", "/customers/NILE", { version: 1, code: "RENAMED" })).status,
    ).toBe(400);
    expect((await call(base, "PATCH", "/customers/NILE", { version: 1, name: "A" })).status).toBe(
      200,
    );
    expect((await call(base, "PATCH", "/customers/NILE", { version: 1, name: "B" })).status).toBe(
      409,
    );
    expect((await call(base, "PATCH", "/customers/NOPE", { version: 1, name: "B" })).status).toBe(
      404,
    );
  });
});

describe("customer address API", () => {
  it("adds, lists, edits and removes addresses, and moves the default", async () => {
    const base = await start();
    await call(base, "POST", "/customers", { code: "NILE", name: "Nile" });

    const first = await call(base, "POST", "/customers/NILE/addresses", street);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      type: "SHIP",
      lines: ["12 Corniche Road"],
      city: "Alexandria",
      country: "EG",
      isDefault: true,
      version: 1,
    });
    const second = await call(base, "POST", "/customers/NILE/addresses", {
      ...street,
      city: "Cairo",
      isDefault: true,
    });
    expect(second.body).toMatchObject({ isDefault: true });
    await call(base, "POST", "/customers/NILE/addresses", { ...street, type: "BILL" });

    const ships = await call(base, "GET", "/customers/NILE/addresses?type=SHIP");
    expect(ships.body?.items?.map((a) => [a.city, a.isDefault])).toEqual([
      ["Cairo", true],
      ["Alexandria", false],
    ]);
    expect((await call(base, "GET", "/customers/NILE/addresses")).body?.items).toHaveLength(3);

    const edited = await call(base, "PATCH", `/customers/NILE/addresses/${second.body?.id}`, {
      version: 1,
      postal: "11511",
      country: "eg",
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ postal: "11511", country: "EG", version: 2 });

    expect((await call(base, "DELETE", `/customers/NILE/addresses/${first.body?.id}`)).status).toBe(
      204,
    );
    expect((await call(base, "DELETE", `/customers/NILE/addresses/${first.body?.id}`)).status).toBe(
      404,
    );
  });

  it("validates the request: 400, 404, 409 and 422", async () => {
    const base = await start();
    await call(base, "POST", "/customers", { code: "NILE", name: "Nile" });
    await call(base, "POST", "/customers", { code: "OTHER", name: "Other" });
    const a = (await call(base, "POST", "/customers/NILE/addresses", street)).body;

    expect(
      (await call(base, "POST", "/customers/NILE/addresses", { ...street, type: "HOME" })).status,
    ).toBe(400);
    expect(
      (await call(base, "POST", "/customers/NILE/addresses", { ...street, lines: [] })).status,
    ).toBe(400);
    expect(
      (
        await call(base, "POST", "/customers/NILE/addresses", {
          ...street,
          lines: ["1", "2", "3", "4", "5"],
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(base, "POST", "/customers/NILE/addresses", { ...street, country: "EGY" })).status,
    ).toBe(400);
    expect(
      (await call(base, "POST", "/customers/NILE/addresses", { ...street, extra: 1 })).status,
    ).toBe(400);
    expect((await call(base, "POST", "/customers/NILE/addresses", { type: "SHIP" })).status).toBe(
      400,
    );
    expect((await call(base, "POST", "/customers/NOPE/addresses", street)).status).toBe(404);
    expect(
      (await call(base, "POST", "/customers/NILE/addresses", { ...street, country: "E1" })).status,
    ).toBe(422);
    expect((await call(base, "GET", "/customers/NILE/addresses?type=HOME")).status).toBe(400);

    expect(
      (await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, { city: "No version" }))
        .status,
    ).toBe(400);
    expect(
      (await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, { version: 1 })).status,
    ).toBe(400);
    expect(
      (
        await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, {
          version: 1,
          type: "BILL",
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(base, "PATCH", "/customers/NILE/addresses/not-a-uuid", { version: 1, city: "X" }))
        .status,
    ).toBe(400);
    expect(
      (await call(base, "PATCH", `/customers/NILE/addresses/${NO_SUCH}`, { version: 1, city: "X" }))
        .status,
    ).toBe(404);
    expect(
      (await call(base, "PATCH", `/customers/OTHER/addresses/${a?.id}`, { version: 1, city: "X" }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, {
          version: 1,
          lines: ["  "],
        })
      ).status,
    ).toBe(422);
    expect(
      (await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, { version: 1, city: "A" }))
        .status,
    ).toBe(200);
    expect(
      (await call(base, "PATCH", `/customers/NILE/addresses/${a?.id}`, { version: 1, city: "B" }))
        .status,
    ).toBe(409);
    expect((await call(base, "DELETE", `/customers/OTHER/addresses/${a?.id}`)).status).toBe(404);
  });
});
