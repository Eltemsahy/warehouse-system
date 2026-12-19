import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { PgUnitOfWork } from "../../shared/database/index.js";
import { asActor } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import {
  createInventoryModule,
  PgCycleCountRepository,
  PgReplenishmentRepository,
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
      replenishmentRepository: new PgReplenishmentRepository(pool),
      unitOfWork: new PgUnitOfWork(pool),
    });

  it("reserves replenishment stock and atomically transfers it when the task completes", async () => {
    const warehouseId = randomUUID();
    const sku = `SKU-${randomUUID()}`;
    const actorId = randomUUID();
    const inventory = createInventoryModule({
      ledger: new PgStockLedger(pool),
      cycleCountRepository: new PgCycleCountRepository(pool),
      replenishmentRepository: new PgReplenishmentRepository(pool),
      unitOfWork: new PgUnitOfWork(pool),
      replenishmentReferences: {
        getLocation: async (_warehouse, locationId) =>
          locationId === "PICK"
            ? {
                isActive: true,
                status: "AVAILABLE",
                isPickable: true,
                isStorable: true,
              }
            : locationId === "BULK"
              ? {
                  isActive: true,
                  status: "AVAILABLE",
                  isPickable: false,
                  isStorable: true,
                }
              : null,
        getItem: async () => ({ isActive: true }),
      },
    });
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "PICK",
      delta: 2,
      reason: "seed pick face",
    });
    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "BULK",
      delta: 20,
      reason: "seed storage",
    });
    const rule = must(
      await asActor(actorId, () =>
        inventory.replenishment.createRule({
          warehouseId,
          sku,
          destinationLocationId: "PICK",
          minimumQuantity: 5,
          maximumQuantity: 15,
        }),
      ),
    );

    const evaluations = await asActor(actorId, () =>
      Promise.all([
        inventory.replenishment.evaluate(warehouseId),
        inventory.replenishment.evaluate(warehouseId),
      ]),
    );
    const tasks = evaluations.flatMap((result) => must(result).created);
    expect(tasks).toHaveLength(1);
    const [task] = tasks;
    expect(task).toMatchObject({ ruleId: rule.id, quantity: 13, status: "OPEN" });
    expect(await inventory.getAvailable(warehouseId, sku, "BULK")).toBe(7);

    await inventory.adjust.execute({
      warehouseId,
      sku,
      locationId: "PICK",
      delta: 1,
      reason: "receipt before replenishment task completion",
    });
    const staleTask = await asActor(actorId, () =>
      inventory.replenishment.completeTask(warehouseId, task!.id, task!.version),
    );
    expect(staleTask.ok).toBe(false);
    if (!staleTask.ok) expect(staleTask.error.statusCode).toBe(409);
    expect(must(await inventory.replenishment.getTask(warehouseId, task!.id)).status).toBe("OPEN");

    must(
      await asActor(actorId, () =>
        inventory.replenishment.cancelTask(warehouseId, task!.id, task!.version),
      ),
    );
    const reevaluated = must(
      await asActor(actorId, () => inventory.replenishment.evaluate(warehouseId)),
    );
    expect(reevaluated.created).toHaveLength(1);
    const [replacement] = reevaluated.created;
    expect(replacement?.quantity).toBe(12);
    const completed = must(
      await asActor(actorId, () =>
        inventory.replenishment.completeTask(warehouseId, replacement!.id, replacement!.version),
      ),
    );
    expect(completed.status).toBe("COMPLETED");
    expect(await inventory.getBalance(warehouseId, sku, "BULK")).toBe(8);
    expect(await inventory.getBalance(warehouseId, sku, "PICK")).toBe(15);
    expect(
      await inventory.activeReservationsForReference(
        warehouseId,
        "REPLENISHMENT_TASK",
        replacement!.id,
      ),
    ).toEqual([]);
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
