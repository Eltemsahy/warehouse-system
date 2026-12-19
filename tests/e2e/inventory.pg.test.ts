import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { PgUnitOfWork } from "../../shared/database/index.js";
import { asActor } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import {
  createInventoryModule,
  PgCycleCountRepository,
  PgStockLedger,
} from "../../modules/inventory/index.js";

const enabled = process.env.LEDGER_DRIVER === "postgres";
const must = <T>(result: Result<T, Error>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

describe.skipIf(!enabled)("inventory (postgres)", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  const newInventory = () =>
    createInventoryModule({
      ledger: new PgStockLedger(pool),
      cycleCountRepository: new PgCycleCountRepository(pool),
      unitOfWork: new PgUnitOfWork(pool),
    });

  it("never lets concurrent withdrawals overdraw stock", async () => {
    const inv = newInventory();
    const [warehouseId, sku] = [randomUUID(), `SKU-${randomUUID()}`];
    await inv.adjust.execute({ warehouseId, sku, locationId: "A-01", delta: 10, reason: "seed" });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        inv.adjust.execute({ warehouseId, sku, locationId: "A-01", delta: -1, reason: "race" }),
      ),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(10);
    expect(await inv.getBalance(warehouseId, sku, "A-01")).toBe(0);
  });

  it("transfers stock from an existing balance", async () => {
    const inv = newInventory();
    const [warehouseId, sku] = [randomUUID(), `SKU-${randomUUID()}`];
    await inv.adjust.execute({ warehouseId, sku, locationId: "A-01", delta: 10, reason: "seed" });

    const result = await inv.transfer.execute({
      warehouseId,
      sku,
      from: "A-01",
      to: "B-02",
      quantity: 4,
    });

    expect(result.ok).toBe(true);
    expect(await inv.getBalance(warehouseId, sku, "A-01")).toBe(6);
    expect(await inv.getBalance(warehouseId, sku, "B-02")).toBe(4);
  });

  it("keeps two warehouses with the same location code apart", async () => {
    const inv = newInventory();
    const [w1, w2, sku] = [randomUUID(), randomUUID(), `SKU-${randomUUID()}`];
    await inv.adjust.execute({
      warehouseId: w1,
      sku,
      locationId: "A-01",
      delta: 10,
      reason: "seed",
    });
    await inv.adjust.execute({
      warehouseId: w2,
      sku,
      locationId: "A-01",
      delta: 3,
      reason: "seed",
    });

    expect(await inv.getBalance(w1, sku, "A-01")).toBe(10);
    expect(await inv.getBalance(w2, sku, "A-01")).toBe(3);
  });

  it("posts a submitted variance atomically after independent approval", async () => {
    const inventory = newInventory();
    const [warehouseId, sku, counterId, approverId] = [
      randomUUID(),
      `SKU-${randomUUID()}`,
      randomUUID(),
      randomUUID(),
    ];
    await asActor(counterId, async () =>
      must(
        await inventory.adjust.execute({
          warehouseId,
          sku,
          locationId: "A-01",
          delta: 9,
          reason: "seed",
        }),
      ),
    );
    const started = await asActor(counterId, async () =>
      must(await inventory.cycleCounts.start({ warehouseId, locationId: "A-01", skus: [sku] })),
    );
    const submitted = await asActor(counterId, async () =>
      must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku, countedQuantity: 7 },
        ]),
      ),
    );
    const approved = await asActor(approverId, async () =>
      must(await inventory.cycleCounts.approve(warehouseId, started.id, submitted.version)),
    );

    expect(approved).toMatchObject({ status: "APPROVED", approvedBy: approverId });
    expect(await inventory.getBalance(warehouseId, sku, "A-01")).toBe(7);
  });

  it("stales a count rather than applying a variance over intervening movements", async () => {
    const inventory = newInventory();
    const [warehouseId, sku, counterId] = [randomUUID(), `SKU-${randomUUID()}`, randomUUID()];
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "A-01",
      delta: 5,
      reason: "seed",
    });
    const started = await asActor(counterId, async () =>
      must(await inventory.cycleCounts.start({ warehouseId, locationId: "A-01", skus: [sku] })),
    );
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "A-01",
      delta: 1,
      reason: "receipt during count",
    });
    const submitted = await asActor(counterId, () =>
      inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
        { sku, countedQuantity: 5 },
      ]),
    );
    const stale = must(await inventory.cycleCounts.get(warehouseId, started.id));

    expect(submitted.ok).toBe(false);
    if (!submitted.ok) expect(submitted.error.statusCode).toBe(409);
    expect(stale.status).toBe("STALE");
    expect(await inventory.getBalance(warehouseId, sku, "A-01")).toBe(6);
  });

  it("rolls back approval when stock changes after submission", async () => {
    const inventory = newInventory();
    const [warehouseId, sku, counterId, approverId] = [
      randomUUID(),
      `SKU-${randomUUID()}`,
      randomUUID(),
      randomUUID(),
    ];
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "A-01",
      delta: 5,
      reason: "seed",
    });
    const pending = await asActor(counterId, async () => {
      const started = must(
        await inventory.cycleCounts.start({ warehouseId, locationId: "A-01", skus: [sku] }),
      );
      return must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku, countedQuantity: 4 },
        ]),
      );
    });
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "A-01",
      delta: 1,
      reason: "receipt before approval",
    });

    const result = await asActor(approverId, () =>
      inventory.cycleCounts.approve(warehouseId, pending.id, pending.version),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.statusCode).toBe(409);
    expect(must(await inventory.cycleCounts.get(warehouseId, pending.id)).status).toBe("STALE");
    expect(await inventory.getBalance(warehouseId, sku, "A-01")).toBe(6);
  });
});
