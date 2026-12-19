import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { asActor } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import { createInventoryModule, InMemoryLedger } from "../../modules/inventory/index.js";

const must = <T>(result: Result<T, Error>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

const countAs = <T>(actorId: string, work: () => Promise<T>) => asActor(actorId, work);

describe("inventory cycle counts", () => {
  it("hides expected stock until submit and requires an independent variance approver", async () => {
    const inventory = createInventoryModule({ ledger: new InMemoryLedger() });
    const warehouseId = randomUUID();
    const counterId = randomUUID();
    const approverId = randomUUID();
    await countAs(counterId, async () =>
      must(
        await inventory.adjust.execute({
          warehouseId,
          sku: "SKU-1",
          locationId: "A-01",
          delta: 10,
          reason: "initial stock",
        }),
      ),
    );

    const started = await countAs(counterId, async () =>
      must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      ),
    );
    expect(started.status).toBe("COUNTING");
    expect(started.lines).toEqual([{ sku: "SKU-1", countedQuantity: null }]);

    const submitted = await countAs(counterId, async () =>
      must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku: "SKU-1", countedQuantity: 8 },
        ]),
      ),
    );
    expect(submitted).toMatchObject({
      status: "PENDING_APPROVAL",
      submittedBy: counterId,
      lines: [{ sku: "SKU-1", expectedQuantity: 10, countedQuantity: 8, variance: -2 }],
    });

    const selfApproval = await countAs(counterId, () =>
      inventory.cycleCounts.approve(warehouseId, started.id, submitted.version),
    );
    expect(selfApproval.ok).toBe(false);
    if (!selfApproval.ok) expect(selfApproval.error.message).toContain("different signed-in user");
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(10);

    const approved = await countAs(approverId, async () =>
      must(await inventory.cycleCounts.approve(warehouseId, started.id, submitted.version)),
    );
    expect(approved).toMatchObject({ status: "APPROVED", approvedBy: approverId });
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(8);
  });

  it("marks the count stale when stock moves after counting starts", async () => {
    const inventory = createInventoryModule({ ledger: new InMemoryLedger() });
    const warehouseId = randomUUID();
    const counterId = randomUUID();
    const started = await countAs(counterId, async () =>
      must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      ),
    );
    await inventory.adjust.execute({
      warehouseId,
      sku: "SKU-1",
      locationId: "A-01",
      delta: 2,
      reason: "receipt during count",
    });

    const submitted = await countAs(counterId, () =>
      inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
        { sku: "SKU-1", countedQuantity: 2 },
      ]),
    );
    expect(submitted.ok).toBe(false);
    if (!submitted.ok) expect(submitted.error.statusCode).toBe(409);

    const stale = must(await inventory.cycleCounts.get(warehouseId, started.id));
    expect(stale.status).toBe("STALE");
    expect(stale.lines).toEqual([{ sku: "SKU-1", countedQuantity: null }]);
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(2);
  });

  it("stales a submitted count if stock changes before approval", async () => {
    const inventory = createInventoryModule({ ledger: new InMemoryLedger() });
    const warehouseId = randomUUID();
    const counterId = randomUUID();
    const approverId = randomUUID();
    await inventory.adjust.execute({
      warehouseId,
      sku: "SKU-1",
      locationId: "A-01",
      delta: 5,
      reason: "initial stock",
    });
    const pending = await countAs(counterId, async () => {
      const started = must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      );
      return must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku: "SKU-1", countedQuantity: 4 },
        ]),
      );
    });
    await inventory.adjust.execute({
      warehouseId,
      sku: "SKU-1",
      locationId: "A-01",
      delta: 1,
      reason: "receipt before approval",
    });

    const result = await countAs(approverId, () =>
      inventory.cycleCounts.approve(warehouseId, pending.id, pending.version),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.statusCode).toBe(409);
    expect(must(await inventory.cycleCounts.get(warehouseId, pending.id)).status).toBe("STALE");
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(6);
  });

  it("completes zero-variance counts without approval and rejects a variance without posting it", async () => {
    const inventory = createInventoryModule({ ledger: new InMemoryLedger() });
    const warehouseId = randomUUID();
    const counterId = randomUUID();
    const reviewerId = randomUUID();
    await countAs(counterId, async () =>
      must(
        await inventory.adjust.execute({
          warehouseId,
          sku: "SKU-1",
          locationId: "A-01",
          delta: 4,
          reason: "initial stock",
        }),
      ),
    );

    const completeCount = await countAs(counterId, async () => {
      const started = must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      );
      return must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku: "SKU-1", countedQuantity: 4 },
        ]),
      );
    });
    expect(completeCount.status).toBe("COMPLETED");
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(4);

    const pending = await countAs(counterId, async () => {
      const started = must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      );
      return must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku: "SKU-1", countedQuantity: 3 },
        ]),
      );
    });
    const rejected = await countAs(reviewerId, async () =>
      must(
        await inventory.cycleCounts.reject(
          warehouseId,
          pending.id,
          pending.version,
          "Please recount this bin",
        ),
      ),
    );
    expect(rejected).toMatchObject({
      status: "REJECTED",
      rejectedBy: reviewerId,
      rejectionReason: "Please recount this bin",
    });
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(4);
  });

  it("keeps a negative variance pending when it would reduce reserved stock", async () => {
    const inventory = createInventoryModule({ ledger: new InMemoryLedger() });
    const warehouseId = randomUUID();
    const counterId = randomUUID();
    const approverId = randomUUID();
    await countAs(counterId, async () =>
      must(
        await inventory.adjust.execute({
          warehouseId,
          sku: "SKU-1",
          locationId: "A-01",
          delta: 5,
          reason: "initial stock",
        }),
      ),
    );
    const reservation = await inventory.reserve({
      reservationKey: randomUUID(),
      warehouseId,
      sku: "SKU-1",
      locationId: "A-01",
      quantity: 4,
      referenceType: "TEST",
      referenceId: randomUUID(),
    });
    const pending = await countAs(counterId, async () => {
      const started = must(
        await inventory.cycleCounts.start({
          warehouseId,
          locationId: "A-01",
          skus: ["SKU-1"],
        }),
      );
      return must(
        await inventory.cycleCounts.submit(warehouseId, started.id, started.version, [
          { sku: "SKU-1", countedQuantity: 3 },
        ]),
      );
    });

    const result = await countAs(approverId, () =>
      inventory.cycleCounts.approve(warehouseId, pending.id, pending.version),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("reserved stock");
    expect(must(await inventory.cycleCounts.get(warehouseId, pending.id)).status).toBe(
      "PENDING_APPROVAL",
    );
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(5);

    await inventory.releaseReservation(reservation.id);
    const approved = await countAs(approverId, async () =>
      must(await inventory.cycleCounts.approve(warehouseId, pending.id, pending.version)),
    );
    expect(approved.status).toBe("APPROVED");
    expect(await inventory.getBalance(warehouseId, "SKU-1", "A-01")).toBe(3);
  });
});
