import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runInContext } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import { createCatalogModule, InMemoryCatalogRepository } from "../../modules/catalog/index.js";
import { createIdentityModule, ScryptPasswordHasher } from "../../modules/identity/index.js";
import { AdjustStock } from "../../modules/inventory/application/adjust-stock.js";
import { TransferStock } from "../../modules/inventory/application/transfer-stock.js";
import type { StockCountSnapshot, StockLedger } from "../../modules/inventory/application/ports.js";
import type { StockMovement } from "../../modules/inventory/domain/stock-movement.js";
import type {
  ReserveStockInput,
  StockAvailability,
  StockReservation,
} from "../../modules/inventory/domain/stock-reservation.js";
import {
  createLocationsModule,
  InMemoryLocationsRepository,
} from "../../modules/locations/index.js";

const ann = randomUUID();
const bob = randomUUID();
const as = <T>(actorId: string | null, fn: () => Promise<T>) =>
  runInContext({ actorId, correlationId: "req-12345678" }, fn);

function must<T>(result: Result<T, Error>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

/** Remembers what it is given, which the contract-tested ledgers do not let you read back. */
class CaptureLedger implements StockLedger {
  movements: StockMovement[] = [];
  async append(movements: StockMovement[]) {
    this.movements.push(...movements);
  }
  async balance(warehouseId: string, sku: string, locationId: string) {
    return this.movements
      .filter((m) => m.warehouseId === warehouseId && m.sku === sku && m.locationId === locationId)
      .reduce((sum, m) => sum + m.quantityDelta, 0);
  }
  async available(warehouseId: string, sku: string, locationId: string) {
    return this.balance(warehouseId, sku, locationId);
  }
  async availabilityForSku(_warehouseId: string, _sku: string): Promise<StockAvailability[]> {
    return [];
  }
  async reserve(_input: ReserveStockInput): Promise<StockReservation> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async reserveForReplenishment(): Promise<StockReservation | null> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async releaseReservation(_id: string): Promise<StockReservation> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async completeReplenishmentTransfer(): Promise<void> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async retainReservationForPick(): Promise<StockReservation> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async settleReservation(): Promise<StockReservation> {
    throw new Error("CaptureLedger does not support reservations");
  }
  async activeReservationsForReference(
    _warehouseId: string,
    _referenceType: string,
    _referenceId: string,
  ): Promise<StockReservation[]> {
    return [];
  }
  async captureCountSnapshots(): Promise<StockCountSnapshot[]> {
    return [];
  }
  async applyCountVariances(): Promise<StockMovement[]> {
    return [];
  }
}

describe("who made the change", () => {
  it("records the acting user on every stock movement", async () => {
    const ledger = new CaptureLedger();
    const [adjust, transfer] = [new AdjustStock(ledger), new TransferStock(ledger)];
    const w = randomUUID();
    await as(ann, async () => {
      must(
        await adjust.execute({
          warehouseId: w,
          sku: "S",
          locationId: "A",
          delta: 10,
          reason: "count",
        }),
      );
      must(await transfer.execute({ warehouseId: w, sku: "S", from: "A", to: "B", quantity: 4 }));
    });
    expect(ledger.movements).toHaveLength(3);
    for (const m of ledger.movements) expect(m.createdBy, m.type).toBe(ann);
  });

  it("records nobody for a movement made outside a request or with nobody signed in", async () => {
    const ledger = new CaptureLedger();
    const adjust = new AdjustStock(ledger);
    const w = randomUUID();
    must(
      await adjust.execute({
        warehouseId: w,
        sku: "S",
        locationId: "A",
        delta: 1,
        reason: "script",
      }),
    );
    await as(null, async () =>
      must(
        await adjust.execute({
          warehouseId: w,
          sku: "S",
          locationId: "A",
          delta: 1,
          reason: "job",
        }),
      ),
    );
    expect(ledger.movements.map((m) => m.createdBy)).toEqual([null, null]);
  });

  it("records who created and who last changed a warehouse", async () => {
    const m = createLocationsModule({ repository: new InMemoryLocationsRepository() });
    const created = await as(ann, async () =>
      must(await m.warehouses.create({ code: "MAIN", name: "Main" })),
    );
    expect(created).toMatchObject({ createdBy: ann, updatedBy: null });

    const renamed = await as(bob, async () =>
      must(await m.warehouses.update(created.id, { version: 1, name: "Main site" })),
    );
    expect(renamed).toMatchObject({ createdBy: ann, updatedBy: bob, version: 2 });
  });

  it("records who created and who renamed a category, and who added a unit of measure", async () => {
    const m = createCatalogModule({ repository: new InMemoryCatalogRepository() });
    const category = await as(ann, async () =>
      must(await m.categories.create({ code: "FOOD", name: "Food" })),
    );
    expect(category).toMatchObject({ createdBy: ann, updatedBy: null });
    const renamed = await as(bob, async () =>
      must(await m.categories.rename("FOOD", { version: 1, name: "Foodstuffs" })),
    );
    expect(renamed).toMatchObject({ createdBy: ann, updatedBy: bob });

    const uom = await as(bob, async () => must(await m.uoms.create({ code: "BX", name: "Box" })));
    expect(uom.createdBy).toBe(bob);
  });

  it("records who created and who last changed a user", async () => {
    const identity = createIdentityModule({
      hasher: new ScryptPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
    });
    const user = await as(ann, async () =>
      must(
        await identity.users.create({
          username: "new.person",
          displayName: "N",
          password: "a long enough passphrase",
        }),
      ),
    );
    expect(user).toMatchObject({ createdBy: ann, updatedBy: null });
    const updated = await as(bob, async () =>
      must(await identity.users.update(user.id, { version: 1, displayName: "Renamed" })),
    );
    expect(updated).toMatchObject({ createdBy: ann, updatedBy: bob });
  });

  it("leaves the user empty for the first administrator, made from the command line", async () => {
    const identity = createIdentityModule({
      hasher: new ScryptPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
    });
    const first = must(
      await identity.users.create({
        username: "first.admin",
        displayName: "A",
        password: "a long enough passphrase",
      }),
    );
    expect(first.createdBy).toBeNull();
  });
});
