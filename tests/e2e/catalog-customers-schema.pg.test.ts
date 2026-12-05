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

describe.skipIf(!enabled)("catalog customer schema (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());
  const uniq = () => randomUUID().slice(0, 8);

  const addCustomer = (code = `CUS-${uniq()}`, extra = "", value = "") =>
    pool.query(
      `INSERT INTO catalog.customer (id, code, name${extra}) VALUES ($1, $2, 'C'${value})`,
      [randomUUID(), code],
    );

  async function customerId(): Promise<string> {
    const id = randomUUID();
    await pool.query("INSERT INTO catalog.customer (id, code, name) VALUES ($1, $2, 'C')", [
      id,
      `CUS-${uniq()}`,
    ]);
    return id;
  }

  const addAddress = (
    owner: string,
    over: {
      type?: string;
      lines?: string[];
      city?: string;
      region?: string | null;
      postal?: string | null;
      country?: string;
      isDefault?: boolean;
    } = {},
  ) =>
    pool.query(
      `INSERT INTO catalog.customer_address (id, customer_id, type, lines, city, region, postal, country, is_default)
       VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9)`,
      [
        randomUUID(),
        owner,
        over.type ?? "SHIP",
        over.lines ?? ["1 Main Street"],
        over.city ?? "Alexandria",
        over.region ?? null,
        over.postal ?? null,
        over.country ?? "EG",
        over.isDefault ?? false,
      ],
    );

  it("keeps customer codes well formed and unique ignoring case", async () => {
    for (const bad of ["has space", "", "x".repeat(65), "semi;colon"]) {
      expect(await sqlState(addCustomer(bad)), JSON.stringify(bad)).toBe(CHECK_VIOLATION);
    }
    const code = `Mixed-${uniq()}`;
    expect(await sqlState(addCustomer(code))).toBeUndefined();
    expect(await sqlState(addCustomer(code.toUpperCase()))).toBe(UNIQUE_VIOLATION);
  });

  it("refuses an unknown status and a malformed carrier service", async () => {
    expect(await sqlState(addCustomer(`CUS-${uniq()}`, ", status", ", 'PAUSED'"))).toBe(
      CHECK_VIOLATION,
    );
    expect(
      await sqlState(addCustomer(`CUS-${uniq()}`, ", default_carrier_service", ", 'bad service'")),
    ).toBe(CHECK_VIOLATION);
    expect(
      await sqlState(addCustomer(`CUS-${uniq()}`, ", default_carrier_service", ", 'STD-GROUND'")),
    ).toBeUndefined();
  });

  it("refuses to change a customer code", async () => {
    const code = `CUS-${uniq()}`;
    await addCustomer(code);
    expect(
      await sqlState(
        pool.query("UPDATE catalog.customer SET code = $2 WHERE code = $1", [
          code,
          `CUS-${uniq()}`,
        ]),
      ),
    ).toBe(INTEGRITY_VIOLATION);
  });

  it("only stores addresses for customers that exist, of a known type", async () => {
    expect(await sqlState(addAddress(randomUUID()))).toBe(FOREIGN_KEY_VIOLATION);
    const owner = await customerId();
    expect(await sqlState(addAddress(owner, { type: "HOME" }))).toBe(CHECK_VIOLATION);
    expect(await sqlState(addAddress(owner, { type: "BILL" }))).toBeUndefined();
  });

  it("keeps one to four address lines, none empty or over 100 characters", async () => {
    const owner = await customerId();
    for (const lines of [[], ["1", "2", "3", "4", "5"], ["   "], ["x".repeat(101)], ["ok", ""]]) {
      expect(await sqlState(addAddress(owner, { lines })), JSON.stringify(lines)).toBe(
        CHECK_VIOLATION,
      );
    }
    expect(await sqlState(addAddress(owner, { lines: ["1", "2", "3", "4"] }))).toBeUndefined();
    expect(await sqlState(addAddress(owner, { lines: ["x".repeat(100)] }))).toBeUndefined();
  });

  it("checks the city, region, postal code and country", async () => {
    const owner = await customerId();
    expect(await sqlState(addAddress(owner, { city: "   " }))).toBe(CHECK_VIOLATION);
    expect(await sqlState(addAddress(owner, { region: "" }))).toBe(CHECK_VIOLATION);
    expect(await sqlState(addAddress(owner, { postal: "x".repeat(21) }))).toBe(CHECK_VIOLATION);
    for (const country of ["eg", "EGY", "E", "E1", ""]) {
      expect(await sqlState(addAddress(owner, { country })), JSON.stringify(country)).toBe(
        CHECK_VIOLATION,
      );
    }
    expect(
      await sqlState(addAddress(owner, { region: "Alexandria", postal: "21500", country: "EG" })),
    ).toBeUndefined();
  });

  it("allows only one default address per customer and type", async () => {
    const [owner, other] = [await customerId(), await customerId()];
    expect(await sqlState(addAddress(owner, { isDefault: true }))).toBeUndefined();
    expect(await sqlState(addAddress(owner, { isDefault: true }))).toBe(UNIQUE_VIOLATION);
    expect(await sqlState(addAddress(owner, { isDefault: false }))).toBeUndefined(); // any number of ordinary ones
    expect(await sqlState(addAddress(owner, { type: "BILL", isDefault: true }))).toBeUndefined(); // its own type
    expect(await sqlState(addAddress(other, { isDefault: true }))).toBeUndefined(); // another customer
  });
});
