import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

const enabled = process.env.LEDGER_DRIVER === "postgres";
const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const INTEGRITY_VIOLATION = "23000"; // raised by the immutability trigger

async function sqlState(statement: Promise<unknown>): Promise<string | undefined> {
  try {
    await statement;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe.skipIf(!enabled)("catalog supplier schema (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());
  const uniq = () => randomUUID().slice(0, 8);

  const addSupplier = (code = `SUP-${uniq()}`, extra = "", value = "") =>
    pool.query(
      `INSERT INTO catalog.supplier (id, code, name${extra}) VALUES ($1, $2, 'S'${value})`,
      [randomUUID(), code],
    );

  async function addItem(): Promise<string> {
    const uom = (await pool.query<{ id: string }>("SELECT id FROM catalog.uom WHERE code = 'EA'"))
      .rows[0]?.id;
    const id = randomUUID();
    await pool.query(
      "INSERT INTO catalog.item (id, sku, description, base_uom_id) VALUES ($1, $2, 'T', $3)",
      [id, `SKU-${uniq()}`, uom],
    );
    return id;
  }
  async function supplierId(): Promise<string> {
    const id = randomUUID();
    await pool.query("INSERT INTO catalog.supplier (id, code, name) VALUES ($1, $2, 'S')", [
      id,
      `SUP-${uniq()}`,
    ]);
    return id;
  }
  const link = (itemId: string, sId: string, primary = false, sku: string | null = null) =>
    pool.query(
      "INSERT INTO catalog.item_supplier (id, item_id, supplier_id, supplier_sku, is_primary) VALUES ($1, $2, $3, $4, $5)",
      [randomUUID(), itemId, sId, sku, primary],
    );

  it("keeps supplier codes well formed and unique ignoring case", async () => {
    for (const bad of ["has space", "", "x".repeat(65), "semi;colon"]) {
      expect(await sqlState(addSupplier(bad)), JSON.stringify(bad)).toBe(CHECK_VIOLATION);
    }
    const code = `Mixed-${uniq()}`;
    expect(await sqlState(addSupplier(code))).toBeUndefined();
    expect(await sqlState(addSupplier(code.toUpperCase()))).toBe(UNIQUE_VIOLATION);
  });

  it("refuses an unknown status and a lead time out of range", async () => {
    expect(await sqlState(addSupplier(`SUP-${uniq()}`, ", status", ", 'PAUSED'"))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(addSupplier(`SUP-${uniq()}`, ", lead_time_days", ", -1"))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(addSupplier(`SUP-${uniq()}`, ", lead_time_days", ", 366"))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(addSupplier(`SUP-${uniq()}`, ", lead_time_days", ", 0"))).toBeUndefined();
    expect(
      await sqlState(addSupplier(`SUP-${uniq()}`, ", lead_time_days", ", 365")),
    ).toBeUndefined();
  });

  it("refuses to change a supplier code", async () => {
    const code = `SUP-${uniq()}`;
    await addSupplier(code);
    expect(
      await sqlState(
        pool.query("UPDATE catalog.supplier SET code = $2 WHERE code = $1", [
          code,
          `SUP-${uniq()}`,
        ]),
      ),
    ).toBe(INTEGRITY_VIOLATION);
  });

  it("links an item to a supplier once, and only for rows that exist", async () => {
    const [item, supplier] = [await addItem(), await supplierId()];
    expect(await sqlState(link(randomUUID(), supplier))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(link(item, randomUUID()))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(link(item, supplier))).toBeUndefined();
    expect(await sqlState(link(item, supplier))).toBe(UNIQUE_VIOLATION);
  });

  it("allows only one primary supplier per item", async () => {
    const item = await addItem();
    const [a, b, c] = [await supplierId(), await supplierId(), await supplierId()];
    expect(await sqlState(link(item, a, true))).toBeUndefined();
    expect(await sqlState(link(item, b, true))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(link(item, b, false))).toBeUndefined();
    expect(await sqlState(link(item, c, false))).toBeUndefined(); // any number of ordinary ones
    expect(await sqlState(link(await addItem(), a, true))).toBeUndefined(); // another item has its own
  });

  it("keeps the supplier's own SKU between 1 and 100 characters, or empty", async () => {
    const supplier = await supplierId();
    expect(await sqlState(link(await addItem(), supplier, false, "   "))).toBe(CHECK_VIOLATION);
    expect(await sqlState(link(await addItem(), supplier, false, "x".repeat(101)))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(link(await addItem(), supplier, false, "AC-1"))).toBeUndefined();
    expect(await sqlState(link(await addItem(), supplier, false, null))).toBeUndefined();
  });
});
