import { describe, expect, it } from "vitest";
import type { Result } from "../../shared/kernel/index.js";
import { createCatalogModule } from "../../modules/catalog/index.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../../modules/catalog/domain/errors.js";

function must<T>(result: Result<T, Error>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function expectError(
  result: Result<unknown, Error>,
  kind: new (...args: never[]) => Error,
  label = "",
) {
  expect(result.ok, label).toBe(false);
  if (!result.ok) expect(result.error, label).toBeInstanceOf(kind);
}

async function setup() {
  const m = createCatalogModule();
  must(await m.items.create({ sku: "JAM-1", description: "Strawberry jam", baseUom: "EA" }));
  must(await m.items.create({ sku: "JAM-2", description: "Plum jam", baseUom: "EA" }));
  return m;
}
type Module = Awaited<ReturnType<typeof setup>>;

const addSupplier = async (m: Module, code: string, over: { leadTimeDays?: number | null } = {}) =>
  must(await m.suppliers.create({ code, name: `${code} Ltd`, ...over }));

describe("suppliers", () => {
  it("creates an active supplier with a trimmed name", async () => {
    const m = await setup();
    const s = must(
      await m.suppliers.create({ code: "ACME", name: "  Acme Foods  ", leadTimeDays: 14 }),
    );
    expect(s).toMatchObject({
      code: "ACME",
      name: "Acme Foods",
      status: "ACTIVE",
      leadTimeDays: 14,
      version: 1,
    });
    expect(must(await m.suppliers.get("ACME")).id).toBe(s.id);
  });

  it("enforces its rules on create", async () => {
    const m = await setup();
    const bad = async (
      over: Partial<Parameters<Module["suppliers"]["create"]>[0]>,
      label: string,
    ) =>
      expectError(
        await m.suppliers.create({ code: "OK", name: "Name", ...over }),
        RuleViolationError,
        label,
      );
    await bad({ code: "has space" }, "code format");
    await bad({ code: "" }, "empty code");
    await bad({ name: "   " }, "blank name");
    await bad({ name: "x".repeat(121) }, "long name");
    await bad({ leadTimeDays: -1 }, "negative lead time");
    await bad({ leadTimeDays: 366 }, "lead time too long");
    await bad({ leadTimeDays: 1.5 }, "fractional lead time");
    expect((await m.suppliers.list({ limit: 10 })).items).toEqual([]);
  });

  it("refuses a duplicate code, ignoring case", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    expectError(await m.suppliers.create({ code: "acme", name: "Other" }), ConflictError);
  });

  it("finds a supplier by its exact code only", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    expectError(await m.suppliers.get("acme"), NotFoundError);
    expectError(await m.suppliers.get("NOPE"), NotFoundError);
  });

  it("updates name, status and lead time, and checks the version", async () => {
    const m = await setup();
    await addSupplier(m, "ACME", { leadTimeDays: 7 });
    const updated = must(
      await m.suppliers.update("ACME", { version: 1, name: "Acme plc", leadTimeDays: null }),
    );
    expect(updated).toMatchObject({ name: "Acme plc", leadTimeDays: null, version: 2 });
    expect(must(await m.suppliers.update("ACME", { version: 2, status: "INACTIVE" })).status).toBe(
      "INACTIVE",
    );
    expectError(
      await m.suppliers.update("ACME", { version: 1, name: "Late" }),
      ConflictError,
      "stale",
    );
    expectError(
      await m.suppliers.update("NOPE", { version: 1, name: "X" }),
      NotFoundError,
      "unknown",
    );
    expectError(
      await m.suppliers.update("ACME", { version: 3, leadTimeDays: 999 }),
      RuleViolationError,
      "range",
    );
    expectError(
      await m.suppliers.update("ACME", { version: 3, name: " " }),
      RuleViolationError,
      "name",
    );
  });

  it("lists suppliers in code order with paging and a status filter", async () => {
    const m = await setup();
    for (const c of ["C", "A", "B"]) await addSupplier(m, c);
    must(await m.suppliers.update("B", { version: 1, status: "INACTIVE" }));
    expect((await m.suppliers.list({ limit: 10 })).items.map((s) => s.code)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect(
      (await m.suppliers.list({ limit: 10, status: "INACTIVE" })).items.map((s) => s.code),
    ).toEqual(["B"]);
    const page = await m.suppliers.list({ limit: 2 });
    expect(page.nextAfter).toBe("B");
    expect((await m.suppliers.list({ limit: 2, after: "B" })).items.map((s) => s.code)).toEqual([
      "C",
    ]);
  });

  it("offers other modules the supplier's code, name, state and lead time", async () => {
    const m = await setup();
    await addSupplier(m, "ACME", { leadTimeDays: 9 });
    expect(await m.getSupplier("ACME")).toMatchObject({
      code: "ACME",
      name: "ACME Ltd",
      isActive: true,
      leadTimeDays: 9,
    });
    expect(await m.supplierExists("ACME")).toBe(true);
    must(await m.suppliers.update("ACME", { version: 1, status: "INACTIVE" }));
    expect((await m.getSupplier("ACME"))?.isActive).toBe(false);
    expect(await m.supplierExists("ACME")).toBe(false); // exists means "may take new orders"
    expect(await m.getSupplier("acme")).toBeNull();
    expect(await m.supplierExists("NOPE")).toBe(false);
  });
});

describe("item suppliers", () => {
  it("makes the first supplier of an item its primary one, and later ones ordinary", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    await addSupplier(m, "BETA");
    const first = must(await m.suppliers.link("JAM-1", "ACME", { supplierSku: "AC-1" }));
    expect(first).toMatchObject({ isPrimary: true, supplierSku: "AC-1" });
    expect(first.supplier).toMatchObject({ code: "ACME", name: "ACME Ltd" });
    expect(must(await m.suppliers.link("JAM-1", "BETA", {})).isPrimary).toBe(false);
    expect(must(await m.suppliers.listForItem("JAM-1")).map((l) => l.supplier.code)).toEqual([
      "ACME",
      "BETA",
    ]);
    // Another item has its own primary.
    expect(must(await m.suppliers.link("JAM-2", "BETA", {})).isPrimary).toBe(true);
  });

  it("moves the primary mark when another supplier is made primary", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    await addSupplier(m, "BETA");
    must(await m.suppliers.link("JAM-1", "ACME", {}));
    must(await m.suppliers.link("JAM-1", "BETA", { isPrimary: true }));
    expect(
      must(await m.suppliers.listForItem("JAM-1")).map((l) => [l.supplier.code, l.isPrimary]),
    ).toEqual([
      ["BETA", true],
      ["ACME", false],
    ]);
  });

  it("is repeatable, and keeps what a repeat does not mention", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    const a = must(await m.suppliers.link("JAM-1", "ACME", { supplierSku: "AC-1" }));
    const b = must(await m.suppliers.link("JAM-1", "ACME", {})); // says nothing about the SKU or primary
    expect(b).toMatchObject({ supplierSku: "AC-1", isPrimary: true });
    expect(must(await m.suppliers.listForItem("JAM-1"))).toHaveLength(1);
    const cleared = must(await m.suppliers.link("JAM-1", "ACME", { supplierSku: null }));
    expect(cleared.supplierSku).toBeNull();
    expect(cleared.version).toBeGreaterThan(a.version);
  });

  it("lets the primary mark be taken off without naming a new one", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    must(await m.suppliers.link("JAM-1", "ACME", {}));
    expect(must(await m.suppliers.link("JAM-1", "ACME", { isPrimary: false })).isPrimary).toBe(
      false,
    );
  });

  it("says what is missing and enforces its rules", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    expectError(await m.suppliers.link("NOPE", "ACME", {}), NotFoundError, "item");
    expectError(await m.suppliers.link("JAM-1", "NOPE", {}), NotFoundError, "supplier");
    expectError(
      await m.suppliers.link("JAM-1", "ACME", { supplierSku: "  " }),
      RuleViolationError,
      "blank sku",
    );
    expectError(
      await m.suppliers.link("JAM-1", "ACME", { supplierSku: "x".repeat(101) }),
      RuleViolationError,
      "long sku",
    );
    expectError(await m.suppliers.listForItem("NOPE"), NotFoundError);
  });

  it("refuses a new link to an inactive supplier but lets an existing one be managed", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    must(await m.suppliers.link("JAM-1", "ACME", {}));
    must(await m.suppliers.update("ACME", { version: 1, status: "INACTIVE" }));
    expectError(await m.suppliers.link("JAM-2", "ACME", {}), RuleViolationError, "new link");
    must(await m.suppliers.link("JAM-1", "ACME", { supplierSku: "AC-9" })); // existing link
    must(await m.suppliers.unlink("JAM-1", "ACME"));
  });

  it("unlinks a supplier, and says so when it was not linked", async () => {
    const m = await setup();
    await addSupplier(m, "ACME");
    must(await m.suppliers.link("JAM-1", "ACME", {}));
    must(await m.suppliers.unlink("JAM-1", "ACME"));
    expect(must(await m.suppliers.listForItem("JAM-1"))).toEqual([]);
    expectError(await m.suppliers.unlink("JAM-1", "ACME"), NotFoundError, "not linked");
    expectError(await m.suppliers.unlink("NOPE", "ACME"), NotFoundError, "item");
    expectError(await m.suppliers.unlink("JAM-1", "NOPE"), NotFoundError, "supplier");
  });
});
