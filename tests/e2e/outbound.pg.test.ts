import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { OrderService } from "../../modules/outbound/application/order-service.js";
import type { OutboundMasterData } from "../../modules/outbound/application/ports.js";
import { PgOutboundRepository } from "../../modules/outbound/infrastructure/pg-outbound-repository.js";
import { ConflictError } from "../../modules/outbound/domain/errors.js";

const enabled = process.env.LEDGER_DRIVER === "postgres";

describe.skipIf(!enabled)("outbound orders (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  it("persists an order and hold lifecycle atomically, enforces versions and external-reference uniqueness", async () => {
    const warehouseId = randomUUID();
    const externalRef = `PG-${randomUUID()}`;
    const masterData: OutboundMasterData = {
      warehouse: async (id) => (id === warehouseId ? { isActive: true } : null),
      customer: async (code) => (code === "PG-CUSTOMER" ? { isActive: true } : null),
      item: async (sku) =>
        sku === "PG-SKU"
          ? {
              isActive: true,
              baseUom: "EA",
              units: [
                { uom: "EA", qtyInBase: 1 },
                { uom: "CS", qtyInBase: 12 },
              ],
            }
          : null,
    };
    const service = new OrderService(new PgOutboundRepository(pool), masterData);
    const input = {
      customerCode: "PG-CUSTOMER",
      externalRef,
      shipTo: {
        lines: ["Test Street 1"],
        city: "Cairo",
        region: null,
        postal: null,
        country: "EG",
      },
      lines: [{ sku: "PG-SKU", uom: "CS", orderedQty: 2 }],
    };
    const created = await service.create(warehouseId, input);
    expect(created.ok).toBe(true);
    if (!created.ok) throw created.error;
    expect(created.value.lines[0]).toMatchObject({
      sku: "PG-SKU",
      uom: "CS",
      orderedQty: 2,
      orderedBaseQty: 24,
    });

    const held = await service.hold(warehouseId, created.value.number, 1, "review");
    expect(held.ok).toBe(true);
    if (!held.ok) throw held.error;
    expect(held.value).toMatchObject({ status: "ON_HOLD", version: 2 });
    const holdId = held.value.holds[0]?.id;
    if (!holdId) throw new Error("expected the new hold to be returned");

    const stale = await service.releaseHold(warehouseId, created.value.number, holdId, 1);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toBeInstanceOf(ConflictError);

    const released = await service.releaseHold(warehouseId, created.value.number, holdId, 2);
    expect(released.ok).toBe(true);
    if (!released.ok) throw released.error;
    expect(released.value.status).toBe("OPEN");

    const duplicate = await service.create(warehouseId, input);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toBeInstanceOf(ConflictError);
  });
});
