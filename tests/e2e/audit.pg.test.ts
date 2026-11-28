import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createMovement } from "../../modules/inventory/domain/stock-movement.js";
import { PgStockLedger } from "../../modules/inventory/infrastructure/pg-stock-ledger.js";

const enabled = process.env.LEDGER_DRIVER === "postgres";
const INTEGRITY_VIOLATION = "23000"; // raised by the append-only trigger

async function sqlState(statement: Promise<unknown>): Promise<string | undefined> {
  try {
    await statement;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
}

describe.skipIf(!enabled)("audit trail (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  it("keeps the acting user on a stock movement, and null when there was none", async () => {
    const ledger = new PgStockLedger(pool);
    const [warehouseId, sku, actor] = [
      randomUUID(),
      `SKU-${randomUUID().slice(0, 8)}`,
      randomUUID(),
    ];
    await ledger.append([
      createMovement({
        warehouseId,
        sku,
        locationId: "A-01",
        quantityDelta: 5,
        type: "ADJUSTMENT",
        reason: "count",
        createdBy: actor,
      }),
    ]);
    await ledger.append([
      createMovement({
        warehouseId,
        sku,
        locationId: "A-01",
        quantityDelta: 1,
        type: "ADJUSTMENT",
        reason: "script",
      }),
    ]);
    const { rows } = await pool.query<{ created_by: string | null; quantity_delta: number }>(
      "SELECT created_by::text, quantity_delta FROM inventory.stock_movements WHERE warehouse_id = $1 AND sku = $2 ORDER BY quantity_delta DESC",
      [warehouseId, sku],
    );
    expect(rows.map((r) => r.created_by)).toEqual([actor, null]);
  });

  it("never lets an audit entry be changed or removed", async () => {
    const entity = `thing.${randomUUID().slice(0, 8)}`;
    expect(
      await sqlState(
        pool.query(
          "INSERT INTO platform.audit_log (occurred_at, action, entity) VALUES (now(), 'POST /x', $1)",
          [entity],
        ),
      ),
    ).toBeUndefined();
    expect(
      await sqlState(
        pool.query("UPDATE platform.audit_log SET action = 'edited' WHERE entity = $1", [entity]),
      ),
    ).toBe(INTEGRITY_VIOLATION);
    expect(
      await sqlState(pool.query("DELETE FROM platform.audit_log WHERE entity = $1", [entity])),
    ).toBe(INTEGRITY_VIOLATION);
  });

  it("gives ADMIN, and only ADMIN, the permission to read the trail", async () => {
    const { rows } = await pool.query<{ code: string }>(
      `SELECT r.code FROM identity.role r
         JOIN identity.role_permission rp ON rp.role_id = r.id
         JOIN identity.permission p ON p.id = rp.permission_id
        WHERE p.code = 'audit.read'`,
    );
    expect(rows.map((r) => r.code)).toEqual(["ADMIN"]);
  });
});
