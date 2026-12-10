import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

const enabled = process.env.LEDGER_DRIVER === "postgres";
const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const INTEGRITY_VIOLATION = "23000"; // raised by the immutability triggers

async function sqlState(statement: Promise<unknown>): Promise<string | undefined> {
  try {
    await statement;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe.skipIf(!enabled)("inbound schema (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  const nextNumber = async () =>
    (
      await pool.query<{ n: string }>(
        "SELECT 'IB-' || lpad(nextval('inbound.order_number_seq')::text, 8, '0') AS n",
      )
    ).rows[0]?.n ?? "";

  async function addOrder(
    over: {
      id?: string;
      warehouse?: string;
      number?: string;
      type?: string;
      supplier?: string | null;
      status?: string;
      ref?: string | null;
    } = {},
  ) {
    const type = over.type ?? "PO";
    const id = over.id ?? randomUUID();
    await pool.query(
      `INSERT INTO inbound.inbound_order (id, warehouse_id, number, type, supplier_code, status, external_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        over.warehouse ?? randomUUID(),
        over.number ?? (await nextNumber()),
        type,
        over.supplier === undefined ? (type === "PO" ? "ACME" : null) : over.supplier,
        over.status ?? "EXPECTED",
        over.ref ?? null,
      ],
    );
    return id;
  }
  const tryOrder = (over: Parameters<typeof addOrder>[0] = {}) => sqlState(addOrder(over));

  async function orderRow() {
    const id = await addOrder();
    return id;
  }
  const addLine = (
    orderId: string,
    over: {
      lineNo?: number;
      sku?: string;
      uom?: string;
      qty?: number;
      base?: number;
      status?: string;
    } = {},
  ) =>
    pool.query(
      `INSERT INTO inbound.inbound_order_line (id, order_id, line_no, sku, uom, expected_qty, expected_base_qty, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        randomUUID(),
        orderId,
        over.lineNo ?? 1,
        over.sku ?? "JAM-1",
        over.uom ?? "EA",
        over.qty ?? 10,
        over.base ?? over.qty ?? 10,
        over.status ?? "OPEN",
      ],
    );

  it("numbers orders in turn, in the IB- format, and refuses a malformed number", async () => {
    expect(/^IB-\d{8}$/.test(await nextNumber())).toBe(true);
    for (const bad of ["IB-1", "ORDER-00000001", "ib-00000001", "IB-0000000A"]) {
      expect(await tryOrder({ number: bad }), bad).toBe(CHECK_VIOLATION);
    }
  });

  it("keeps a number unique within a warehouse", async () => {
    const [warehouse, number] = [randomUUID(), await nextNumber()];
    expect(await tryOrder({ warehouse, number })).toBeUndefined();
    expect(await tryOrder({ warehouse, number })).toBe(UNIQUE_VIOLATION);
    expect(await tryOrder({ number })).toBeUndefined(); // another warehouse
  });

  it("refuses an unknown type or status", async () => {
    expect(await tryOrder({ type: "SALE" })).toBe(CHECK_VIOLATION);
    expect(await tryOrder({ status: "SHIPPED" })).toBe(CHECK_VIOLATION);
    for (const status of [
      "EXPECTED",
      "ARRIVING",
      "RECEIVING",
      "RECEIVED",
      "PUTAWAY_COMPLETE",
      "CANCELLED",
    ]) {
      expect(await tryOrder({ status }), status).toBeUndefined();
    }
  });

  it("gives a purchase order a supplier and no other type one", async () => {
    expect(await tryOrder({ type: "PO", supplier: null })).toBe(CHECK_VIOLATION);
    expect(await tryOrder({ type: "TRANSFER", supplier: "ACME" })).toBe(CHECK_VIOLATION);
    expect(await tryOrder({ type: "RETURN", supplier: "ACME" })).toBe(CHECK_VIOLATION);
    expect(await tryOrder({ type: "PO", supplier: "bad supplier" })).toBe(CHECK_VIOLATION);
    expect(await tryOrder({ type: "TRANSFER", supplier: null })).toBeUndefined();
    expect(await tryOrder({ type: "RETURN", supplier: null })).toBeUndefined();
  });

  it("allows one open order per warehouse, type and external reference", async () => {
    const [warehouse, ref] = [randomUUID(), `PO-${randomUUID().slice(0, 8)}`];
    expect(await tryOrder({ warehouse, ref })).toBeUndefined();
    expect(await tryOrder({ warehouse, ref })).toBe(UNIQUE_VIOLATION);
    expect(await tryOrder({ warehouse, ref, status: "CANCELLED" })).toBeUndefined(); // a cancelled order does not count
    expect(await tryOrder({ warehouse, ref, type: "TRANSFER", supplier: null })).toBeUndefined(); // another type
    expect(await tryOrder({ ref })).toBeUndefined(); // another warehouse
    expect(await tryOrder({ warehouse, ref: null })).toBeUndefined();
    expect(await tryOrder({ warehouse, ref: null })).toBeUndefined(); // any number without a reference
    expect(await tryOrder({ warehouse, ref: "   " })).toBe(CHECK_VIOLATION);
  });

  it("never lets what identifies an order change, while the rest can", async () => {
    const id = await orderRow();
    for (const [column, value] of [
      ["warehouse_id", randomUUID()],
      ["number", "IB-12345678"],
      ["type", "TRANSFER"],
      ["supplier_code", "OTHER"],
    ] as const) {
      expect(
        await sqlState(
          pool.query(`UPDATE inbound.inbound_order SET ${column} = $2 WHERE id = $1`, [id, value]),
        ),
        column,
      ).toBe(INTEGRITY_VIOLATION);
    }
    expect(
      await sqlState(
        pool.query(
          "UPDATE inbound.inbound_order SET status = 'ARRIVING', expected_date = '2026-05-01' WHERE id = $1",
          [id],
        ),
      ),
    ).toBeUndefined();
  });

  it("only stores lines for an existing order, numbered once", async () => {
    const id = await orderRow();
    expect(await sqlState(addLine(randomUUID()))).toBe(FOREIGN_KEY_VIOLATION);
    expect(await sqlState(addLine(id, { lineNo: 1 }))).toBeUndefined();
    expect(await sqlState(addLine(id, { lineNo: 1 }))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(addLine(id, { lineNo: 0 }))).toBe(CHECK_VIOLATION);
    expect(await sqlState(addLine(id, { lineNo: 2, sku: "JAM-1" }))).toBeUndefined(); // the same SKU may appear twice
  });

  it("checks quantities, units and line statuses", async () => {
    const id = await orderRow();
    let n = 0;
    const line = (over: Parameters<typeof addLine>[1]) =>
      sqlState(addLine(id, { lineNo: ++n, ...over }));
    expect(await line({ qty: 0 })).toBe(CHECK_VIOLATION);
    expect(await line({ qty: 1_000_001 })).toBe(CHECK_VIOLATION);
    expect(await line({ qty: 10, base: 5 })).toBe(CHECK_VIOLATION); // base units cannot be fewer than the units
    expect(await line({ sku: "bad sku" })).toBe(CHECK_VIOLATION);
    expect(await line({ uom: "bad unit" })).toBe(CHECK_VIOLATION);
    expect(await line({ status: "LOST" })).toBe(CHECK_VIOLATION);
    expect(await line({ qty: 5, base: 60, uom: "CS" })).toBeUndefined();
    expect(await line({ qty: 1_000_000, base: 2_000_000_000 })).toBeUndefined();
  });

  it("never lets a line move to another order or change its SKU", async () => {
    const [a, b] = [await orderRow(), await orderRow()];
    await addLine(a, { lineNo: 1 });
    expect(
      await sqlState(
        pool.query("UPDATE inbound.inbound_order_line SET sku = 'OTHER-1' WHERE order_id = $1", [
          a,
        ]),
      ),
    ).toBe(INTEGRITY_VIOLATION);
    expect(
      await sqlState(
        pool.query("UPDATE inbound.inbound_order_line SET order_id = $2 WHERE order_id = $1", [
          a,
          b,
        ]),
      ),
    ).toBe(INTEGRITY_VIOLATION);
    expect(
      await sqlState(
        pool.query(
          "UPDATE inbound.inbound_order_line SET expected_qty = 20, expected_base_qty = 20 WHERE order_id = $1",
          [a],
        ),
      ),
    ).toBeUndefined();
  });

  it("seeds the inbound permissions for the right roles", async () => {
    const { rows } = await pool.query<{ permission: string; role: string }>(
      `SELECT p.code AS permission, r.code AS role
         FROM identity.role_permission rp
         JOIN identity.role r ON r.id = rp.role_id
         JOIN identity.permission p ON p.id = rp.permission_id
        WHERE p.code LIKE 'inbound.%'`,
    );
    const roles = (permission: string) =>
      rows
        .filter((r) => r.permission === permission)
        .map((r) => r.role)
        .sort();
    expect(roles("inbound.manage")).toEqual(["ADMIN", "WAREHOUSE_MANAGER"]);
    expect(roles("inbound.read")).toEqual([
      "ADMIN",
      "INVENTORY_CONTROLLER",
      "PUTAWAY_OPERATOR",
      "RECEIVER",
      "WAREHOUSE_MANAGER",
    ]);
  });
});
