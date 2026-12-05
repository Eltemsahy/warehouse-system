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

type Module = ReturnType<typeof createCatalogModule>;
const street = { lines: ["12 Corniche Road"], city: "Alexandria", country: "EG" };

async function setup() {
  const m = createCatalogModule();
  must(await m.customers.create({ code: "NILE", name: "Nile Retail" }));
  return m;
}
const ship = (m: Module, over: Record<string, unknown> = {}) =>
  m.customers.addAddress("NILE", { type: "SHIP", ...street, ...over });

describe("customers", () => {
  it("creates an active customer with a trimmed name", async () => {
    const m = createCatalogModule();
    const c = must(
      await m.customers.create({
        code: "NILE",
        name: "  Nile Retail  ",
        defaultCarrierService: "STD-GROUND",
      }),
    );
    expect(c).toMatchObject({
      code: "NILE",
      name: "Nile Retail",
      status: "ACTIVE",
      defaultCarrierService: "STD-GROUND",
      version: 1,
    });
    expect(must(await m.customers.get("NILE")).id).toBe(c.id);
  });

  it("enforces its rules on create", async () => {
    const m = createCatalogModule();
    const bad = async (
      over: Partial<Parameters<Module["customers"]["create"]>[0]>,
      label: string,
    ) =>
      expectError(
        await m.customers.create({ code: "OK", name: "Name", ...over }),
        RuleViolationError,
        label,
      );
    await bad({ code: "has space" }, "code format");
    await bad({ name: "   " }, "blank name");
    await bad({ name: "x".repeat(121) }, "long name");
    await bad({ defaultCarrierService: "bad service" }, "carrier service format");
    expect((await m.customers.list({ limit: 10 })).items).toEqual([]);
  });

  it("refuses a duplicate code ignoring case, and finds only the exact code", async () => {
    const m = await setup();
    expectError(await m.customers.create({ code: "nile", name: "Other" }), ConflictError);
    expectError(await m.customers.get("nile"), NotFoundError);
    expectError(await m.customers.get("NOPE"), NotFoundError);
  });

  it("updates name, status and carrier service, and checks the version", async () => {
    const m = await setup();
    const updated = must(
      await m.customers.update("NILE", {
        version: 1,
        name: "Nile plc",
        defaultCarrierService: "EXPRESS",
      }),
    );
    expect(updated).toMatchObject({
      name: "Nile plc",
      defaultCarrierService: "EXPRESS",
      version: 2,
    });
    expect(
      must(await m.customers.update("NILE", { version: 2, defaultCarrierService: null }))
        .defaultCarrierService,
    ).toBeNull();
    expect(must(await m.customers.update("NILE", { version: 3, status: "INACTIVE" })).status).toBe(
      "INACTIVE",
    );
    expectError(
      await m.customers.update("NILE", { version: 1, name: "Late" }),
      ConflictError,
      "stale",
    );
    expectError(
      await m.customers.update("NOPE", { version: 1, name: "X" }),
      NotFoundError,
      "unknown",
    );
    expectError(
      await m.customers.update("NILE", { version: 4, name: " " }),
      RuleViolationError,
      "name",
    );
    expectError(
      await m.customers.update("NILE", { version: 4, defaultCarrierService: "no good" }),
      RuleViolationError,
      "carrier",
    );
  });

  it("lists in code order with paging and a status filter", async () => {
    const m = createCatalogModule();
    for (const c of ["C", "A", "B"]) must(await m.customers.create({ code: c, name: c }));
    must(await m.customers.update("B", { version: 1, status: "INACTIVE" }));
    expect((await m.customers.list({ limit: 10 })).items.map((c) => c.code)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect(
      (await m.customers.list({ limit: 10, status: "INACTIVE" })).items.map((c) => c.code),
    ).toEqual(["B"]);
    const page = await m.customers.list({ limit: 2 });
    expect(page.nextAfter).toBe("B");
    expect((await m.customers.list({ limit: 2, after: "B" })).items.map((c) => c.code)).toEqual([
      "C",
    ]);
  });

  it("offers other modules the customer, and whether it may take orders", async () => {
    const m = await setup();
    expect(await m.getCustomer("NILE")).toMatchObject({
      code: "NILE",
      name: "Nile Retail",
      isActive: true,
      defaultCarrierService: null,
    });
    expect(await m.customerExists("NILE")).toBe(true);
    must(await m.customers.update("NILE", { version: 1, status: "INACTIVE" }));
    expect((await m.getCustomer("NILE"))?.isActive).toBe(false);
    expect(await m.customerExists("NILE")).toBe(false);
    expect(await m.getCustomer("nile")).toBeNull();
    expect(await m.customerExists("NOPE")).toBe(false);
  });
});

describe("customer addresses", () => {
  it("adds an address, trimming it and upper-casing the country", async () => {
    const m = await setup();
    const a = must(
      await ship(m, {
        lines: ["  12 Corniche Road ", "Floor 3"],
        city: " Alexandria ",
        region: " Alexandria Governorate ",
        postal: " 21500 ",
        country: "eg",
      }),
    );
    expect(a).toMatchObject({
      type: "SHIP",
      lines: ["12 Corniche Road", "Floor 3"],
      city: "Alexandria",
      region: "Alexandria Governorate",
      postal: "21500",
      country: "EG",
      isDefault: true,
      version: 1,
    });
  });

  it("makes the first address of a type the default, and later ones ordinary", async () => {
    const m = await setup();
    expect(must(await ship(m)).isDefault).toBe(true);
    expect(must(await ship(m)).isDefault).toBe(false);
    expect(must(await m.customers.addAddress("NILE", { type: "BILL", ...street })).isDefault).toBe(
      true,
    ); // its own type
  });

  it("moves the default mark when another address is made the default", async () => {
    const m = await setup();
    const first = must(await ship(m));
    const second = must(await ship(m, { isDefault: true }));
    const list = must(await m.customers.listAddresses("NILE", "SHIP"));
    expect(list.map((a) => [a.id, a.isDefault])).toEqual([
      [second.id, true],
      [first.id, false],
    ]);
  });

  it("offers the default address to other modules, and null when there is none", async () => {
    const m = await setup();
    expect(await m.getDefaultAddress("NILE", "SHIP")).toBeNull();
    must(await ship(m));
    expect(await m.getDefaultAddress("NILE", "SHIP")).toMatchObject({
      type: "SHIP",
      lines: ["12 Corniche Road"],
      city: "Alexandria",
      country: "EG",
    });
    expect(await m.getDefaultAddress("NILE", "BILL")).toBeNull();
    expect(await m.getDefaultAddress("NOPE", "SHIP")).toBeNull();
  });

  it("enforces its rules", async () => {
    const m = await setup();
    const bad = async (over: Record<string, unknown>, label: string) =>
      expectError(await ship(m, over), RuleViolationError, label);
    await bad({ lines: [] }, "no lines");
    await bad({ lines: ["1", "2", "3", "4", "5"] }, "too many lines");
    await bad({ lines: ["   "] }, "blank line");
    await bad({ lines: ["x".repeat(101)] }, "long line");
    await bad({ city: " " }, "blank city");
    await bad({ postal: "x".repeat(21) }, "long postal code");
    await bad({ country: "EGY" }, "country length");
    await bad({ country: "E1" }, "country letters");
    await bad({ type: "HOME" }, "type");
    expectError(
      await m.customers.addAddress("NOPE", { type: "SHIP", ...street }),
      NotFoundError,
      "unknown customer",
    );
    expect(must(await m.customers.listAddresses("NILE"))).toEqual([]);
  });

  it("edits an address in place, keeping what is not mentioned, and clears optional fields with null", async () => {
    const m = await setup();
    const a = must(await ship(m, { region: "Alexandria", postal: "21500" }));
    const edited = must(
      await m.customers.updateAddress("NILE", a.id, { version: 1, city: "Cairo", postal: null }),
    );
    expect(edited).toMatchObject({
      id: a.id,
      city: "Cairo",
      region: "Alexandria",
      postal: null,
      lines: a.lines,
      country: "EG",
      version: 2,
    });
    expect(
      must(
        await m.customers.updateAddress("NILE", a.id, {
          version: 2,
          country: "us",
          lines: ["1 Wall St"],
        }),
      ),
    ).toMatchObject({ country: "US", lines: ["1 Wall St"] });
  });

  it("enforces its rules on edit, and checks the version and the owner", async () => {
    const m = await setup();
    must(await m.customers.create({ code: "OTHER", name: "Other" }));
    const a = must(await ship(m));
    expectError(
      await m.customers.updateAddress("NILE", a.id, { version: 1, lines: [] }),
      RuleViolationError,
      "lines",
    );
    expectError(
      await m.customers.updateAddress("NILE", a.id, { version: 1, country: "EGY" }),
      RuleViolationError,
      "country",
    );
    must(await m.customers.updateAddress("NILE", a.id, { version: 1, city: "First" }));
    expectError(
      await m.customers.updateAddress("NILE", a.id, { version: 1, city: "Late" }),
      ConflictError,
      "stale",
    );
    expectError(
      await m.customers.updateAddress("OTHER", a.id, { version: 2, city: "X" }),
      NotFoundError,
      "someone else's address",
    );
    expectError(
      await m.customers.updateAddress("NOPE", a.id, { version: 2, city: "X" }),
      NotFoundError,
      "unknown customer",
    );
    expectError(
      await m.customers.updateAddress("NILE", "00000000-0000-4000-8000-000000000000", {
        version: 1,
        city: "X",
      }),
      NotFoundError,
      "unknown address",
    );
  });

  it("lets the default be taken off an address without naming a new one", async () => {
    const m = await setup();
    const a = must(await ship(m));
    expect(
      must(await m.customers.updateAddress("NILE", a.id, { version: 1, isDefault: false }))
        .isDefault,
    ).toBe(false);
    expect(await m.getDefaultAddress("NILE", "SHIP")).toBeNull();
  });

  it("removes an address, leaving no default until one is set, and says so when it is gone", async () => {
    const m = await setup();
    must(await m.customers.create({ code: "OTHER", name: "Other" }));
    const a = must(await ship(m));
    expectError(
      await m.customers.removeAddress("OTHER", a.id),
      NotFoundError,
      "someone else's address",
    );
    must(await m.customers.removeAddress("NILE", a.id));
    expect(await m.getDefaultAddress("NILE", "SHIP")).toBeNull();
    expect(must(await ship(m)).isDefault).toBe(true); // the next one becomes the default again
    expectError(await m.customers.removeAddress("NILE", a.id), NotFoundError, "already removed");
    expectError(await m.customers.removeAddress("NOPE", a.id), NotFoundError, "unknown customer");
  });
});
