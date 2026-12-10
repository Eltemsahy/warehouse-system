import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runInContext } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import { OrderService } from "../../modules/inbound/application/order-service.js";
import type { ItemUnit, MasterData } from "../../modules/inbound/application/ports.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../../modules/inbound/domain/errors.js";
import { InMemoryInboundRepository } from "../../modules/inbound/infrastructure/in-memory-inbound-repository.js";

const WH = "11111111-1111-4111-8111-111111111111";
const OTHER_WH = "22222222-2222-4222-8222-222222222222";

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

const units: ItemUnit[] = [
  { uom: "EA", qtyInBase: 1 },
  { uom: "CS", qtyInBase: 12 },
  { uom: "PL", qtyInBase: 5000 },
];

/** Master data the tests can change: a warehouse or two, two suppliers, three items. */
function setup() {
  const warehouses = new Map([
    [WH, { isActive: true }],
    [OTHER_WH, { isActive: true }],
  ]);
  const suppliers = new Map([
    ["ACME", { isActive: true }],
    ["GONE", { isActive: false }],
  ]);
  const items = new Map([
    ["JAM-1", { isActive: true, baseUom: "EA", units }],
    ["JAM-2", { isActive: true, baseUom: "EA", units }],
    ["OLD-1", { isActive: false, baseUom: "EA", units }],
  ]);
  const master: MasterData = {
    warehouse: async (id) => warehouses.get(id) ?? null,
    supplier: async (code) => suppliers.get(code) ?? null,
    item: async (sku) => items.get(sku) ?? null,
  };
  const repo = new InMemoryInboundRepository();
  return { svc: new OrderService(repo, master), repo, warehouses };
}

const po = (over: Record<string, unknown> = {}) => ({
  supplierCode: "ACME",
  lines: [{ sku: "JAM-1", expectedQty: 10 }],
  ...over,
});

describe("creating an order", () => {
  it("creates a purchase order with numbered lines, working out the base quantity", async () => {
    const { svc } = setup();
    const order = must(
      await svc.create(
        WH,
        po({
          expectedDate: "2026-03-01",
          externalRef: " PO-4711 ",
          lines: [
            { sku: "JAM-1", expectedQty: 10 },
            { sku: "JAM-2", uom: "CS", expectedQty: 5 },
          ],
        }),
      ),
    );
    expect(order).toMatchObject({
      number: "IB-00000001",
      warehouseId: WH,
      type: "PO",
      supplierCode: "ACME",
      status: "EXPECTED",
      expectedDate: "2026-03-01",
      externalRef: "PO-4711",
      version: 1,
    });
    expect(
      order.lines.map((l) => [l.lineNo, l.sku, l.uom, l.expectedQty, l.expectedBaseQty, l.status]),
    ).toEqual([
      [1, "JAM-1", "EA", 10, 10, "OPEN"], // no unit given: the item's base unit
      [2, "JAM-2", "CS", 5, 60, "OPEN"],
    ]);
  });

  it("numbers orders in turn, and creates a transfer without a supplier", async () => {
    const { svc } = setup();
    must(await svc.create(WH, po()));
    const transfer = must(
      await svc.create(WH, { type: "TRANSFER", lines: [{ sku: "JAM-1", expectedQty: 1 }] }),
    );
    expect(transfer).toMatchObject({ number: "IB-00000002", type: "TRANSFER", supplierCode: null });
  });

  it("enforces its rules and stores nothing when one is broken", async () => {
    const { svc } = setup();
    const bad = async (
      input: Parameters<OrderService["create"]>[1],
      label: string,
      warehouse = WH,
    ) => expectError(await svc.create(warehouse, input), RuleViolationError, label);

    await bad(po({ type: "RETURN" }), "return type");
    await bad(po({ lines: [] }), "no lines");
    await bad(
      po({ lines: Array.from({ length: 1001 }, () => ({ sku: "JAM-1", expectedQty: 1 })) }),
      "too many lines",
    );
    await bad(po({ expectedDate: "2026-02-30" }), "impossible date");
    await bad(po({ externalRef: "   " }), "blank reference");
    await bad(po(), "unknown warehouse", randomUUID());
    await bad(po({ supplierCode: null }), "purchase order without supplier");
    await bad(po({ supplierCode: "NOPE" }), "unknown supplier");
    await bad(po({ supplierCode: "GONE" }), "inactive supplier");
    await bad(
      { type: "TRANSFER", supplierCode: "ACME", lines: [{ sku: "JAM-1", expectedQty: 1 }] },
      "transfer with supplier",
    );
    await bad(po({ lines: [{ sku: "JAM-1", expectedQty: 0 }] }), "zero quantity");
    await bad(po({ lines: [{ sku: "JAM-1", expectedQty: 1.5 }] }), "fractional quantity");
    await bad(po({ lines: [{ sku: "JAM-1", expectedQty: 1_000_001 }] }), "quantity too large");
    await bad(
      po({ lines: [{ sku: "JAM-1", uom: "PL", expectedQty: 1_000_000 }] }),
      "base quantity too large",
    );
    await bad(po({ lines: [{ sku: "NOPE", expectedQty: 1 }] }), "unknown SKU");
    await bad(po({ lines: [{ sku: "OLD-1", expectedQty: 1 }] }), "inactive SKU");
    await bad(po({ lines: [{ sku: "JAM-1", uom: "BX", expectedQty: 1 }] }), "unknown unit");
    expect((await svc.list({ warehouseId: WH, limit: 10 })).items).toEqual([]);
  });

  it("says which line is wrong", async () => {
    const { svc } = setup();
    const result = await svc.create(
      WH,
      po({
        lines: [
          { sku: "JAM-1", expectedQty: 1 },
          { sku: "NOPE", expectedQty: 1 },
        ],
      }),
    );
    expect(!result.ok && result.error.message).toContain("line 2");
  });

  it("refuses an inactive warehouse", async () => {
    const { svc, warehouses } = setup();
    warehouses.set(WH, { isActive: false });
    expectError(await svc.create(WH, po()), RuleViolationError);
  });

  it("catches an order sent twice by its external reference, and lets it through once cancelled", async () => {
    const { svc } = setup();
    const first = must(await svc.create(WH, po({ externalRef: "PO-1" })));
    expectError(await svc.create(WH, po({ externalRef: "PO-1" })), ConflictError, "repeat");
    must(await svc.create(OTHER_WH, po({ externalRef: "PO-1" }))); // another warehouse
    must(
      await svc.create(WH, {
        type: "TRANSFER",
        externalRef: "PO-1",
        lines: [{ sku: "JAM-1", expectedQty: 1 }],
      }),
    ); // another type
    must(await svc.cancel(WH, first.number, 1));
    must(await svc.create(WH, po({ externalRef: "PO-1" })));
  });
});

describe("reading orders", () => {
  it("finds an order only in its own warehouse", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po()));
    expect(must(await svc.get(WH, order.number)).id).toBe(order.id);
    expectError(await svc.get(OTHER_WH, order.number), NotFoundError, "other warehouse");
    expectError(await svc.get(WH, "IB-99999999"), NotFoundError, "unknown number");
  });

  it("lists in number order with filters and paging, within the warehouse", async () => {
    const { svc } = setup();
    const a = must(await svc.create(WH, po()));
    const b = must(
      await svc.create(WH, { type: "TRANSFER", lines: [{ sku: "JAM-1", expectedQty: 1 }] }),
    );
    const c = must(await svc.create(WH, po()));
    must(await svc.cancel(WH, c.number, 1));
    must(await svc.create(OTHER_WH, po()));

    const numbers = async (f: Record<string, unknown> = {}) =>
      (await svc.list({ warehouseId: WH, limit: 10, ...f })).items.map((o) => o.number);
    expect(await numbers()).toEqual([a.number, b.number, c.number]);
    expect(await numbers({ status: "CANCELLED" })).toEqual([c.number]);
    expect(await numbers({ type: "TRANSFER" })).toEqual([b.number]);
    expect(await numbers({ supplierCode: "ACME" })).toEqual([a.number, c.number]);
    const page = await svc.list({ warehouseId: WH, limit: 2 });
    expect(page.nextAfter).toBe(b.number);
    expect(await numbers({ limit: 2, after: b.number })).toEqual([c.number]);
  });
});

describe("changing an order", () => {
  it("changes the expected date and reference, and clears them with null", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po()));
    const updated = must(
      await svc.update(WH, order.number, {
        version: 1,
        expectedDate: "2026-05-01",
        externalRef: " PO-9 ",
      }),
    );
    expect(updated).toMatchObject({ expectedDate: "2026-05-01", externalRef: "PO-9", version: 2 });
    const cleared = must(
      await svc.update(WH, order.number, { version: 2, expectedDate: null, externalRef: null }),
    );
    expect(cleared).toMatchObject({ expectedDate: null, externalRef: null, version: 3 });
  });

  it("enforces its rules and checks the version", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po({ externalRef: "PO-1" })));
    must(await svc.create(WH, po({ externalRef: "PO-2" })));
    expectError(
      await svc.update(WH, order.number, { version: 1, expectedDate: "2026-13-01" }),
      RuleViolationError,
      "date",
    );
    expectError(
      await svc.update(WH, order.number, { version: 1, externalRef: " " }),
      RuleViolationError,
      "reference",
    );
    expectError(
      await svc.update(WH, order.number, { version: 1, externalRef: "PO-2" }),
      ConflictError,
      "reference in use",
    );
    must(await svc.update(WH, order.number, { version: 1, expectedDate: "2026-05-01" }));
    expectError(
      await svc.update(WH, order.number, { version: 1, expectedDate: "2026-05-02" }),
      ConflictError,
      "stale",
    );
    expectError(
      await svc.update(WH, "IB-99999999", { version: 1, expectedDate: null }),
      NotFoundError,
      "unknown",
    );
    expectError(
      await svc.update(OTHER_WH, order.number, { version: 2, expectedDate: null }),
      NotFoundError,
      "other warehouse",
    );
  });

  it("lets the header change while goods are arriving or being received, and not afterwards", async () => {
    const { svc, repo } = setup();
    const order = must(await svc.create(WH, po()));
    let current = await repo.updateOrder({ ...order, status: "ARRIVING" }, 1);
    must(
      await svc.update(WH, order.number, { version: current.version, expectedDate: "2026-05-01" }),
    );
    current = (await repo.getOrder(WH, order.number)) ?? current;
    current = await repo.updateOrder({ ...current, status: "RECEIVING" }, current.version);
    must(
      await svc.update(WH, order.number, { version: current.version, expectedDate: "2026-05-02" }),
    );
    current = (await repo.getOrder(WH, order.number)) ?? current;
    current = await repo.updateOrder({ ...current, status: "RECEIVED" }, current.version);
    expectError(
      await svc.update(WH, order.number, { version: current.version, expectedDate: "2026-05-03" }),
      RuleViolationError,
    );
  });
});

describe("cancelling an order", () => {
  it("cancels an expected order and its lines", async () => {
    const { svc } = setup();
    const order = must(
      await svc.create(
        WH,
        po({
          lines: [
            { sku: "JAM-1", expectedQty: 1 },
            { sku: "JAM-2", expectedQty: 2 },
          ],
        }),
      ),
    );
    const cancelled = must(await svc.cancel(WH, order.number, 1));
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.lines.map((l) => l.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(cancelled.version).toBe(2);
  });

  it("cancels an order that is arriving, but not one that is already being received or is cancelled", async () => {
    const { svc, repo } = setup();
    const arriving = must(await svc.create(WH, po()));
    await repo.updateOrder({ ...arriving, status: "ARRIVING" }, 1);
    must(await svc.cancel(WH, arriving.number, 2));

    const receiving = must(await svc.create(WH, po()));
    const moved = await repo.updateOrder({ ...receiving, status: "RECEIVING" }, 1);
    expectError(
      await svc.cancel(WH, receiving.number, moved.version),
      RuleViolationError,
      "receiving",
    );
    expectError(await svc.cancel(WH, arriving.number, 3), RuleViolationError, "already cancelled");
  });

  it("checks the version and the order", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po()));
    expectError(await svc.cancel(WH, order.number, 7), ConflictError, "stale");
    expectError(await svc.cancel(WH, "IB-99999999", 1), NotFoundError, "unknown");
    expectError(await svc.cancel(OTHER_WH, order.number, 1), NotFoundError, "other warehouse");
  });
});

describe("changing lines", () => {
  const three = {
    lines: [
      { sku: "JAM-1", expectedQty: 1 },
      { sku: "JAM-2", expectedQty: 2 },
      { sku: "JAM-1", uom: "CS", expectedQty: 3 },
    ],
  };

  it("adds a line, numbering it after the last one, even when an earlier one was removed", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po(three)));
    const removed = must(await svc.removeLine(WH, order.number, 2, 1));
    expect(removed.lines.map((l) => l.lineNo)).toEqual([1, 3]);
    const added = must(
      await svc.addLine(WH, order.number, 2, { sku: "JAM-2", uom: "CS", expectedQty: 4 }),
    );
    expect(added.lines.map((l) => l.lineNo)).toEqual([1, 3, 4]);
    expect(added.lines[2]).toMatchObject({
      sku: "JAM-2",
      uom: "CS",
      expectedQty: 4,
      expectedBaseQty: 48,
    });
    expect(added.version).toBe(3);
  });

  it("changes a line's unit and quantity, working out the base quantity again", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po()));
    const updated = must(
      await svc.updateLine(WH, order.number, 1, { version: 1, uom: "CS", expectedQty: 7 }),
    );
    expect(updated.lines[0]).toMatchObject({
      uom: "CS",
      expectedQty: 7,
      expectedBaseQty: 84,
      sku: "JAM-1",
    });
    const qtyOnly = must(await svc.updateLine(WH, order.number, 1, { version: 2, expectedQty: 2 }));
    expect(qtyOnly.lines[0]).toMatchObject({ uom: "CS", expectedQty: 2, expectedBaseQty: 24 }); // the unit is kept
  });

  it("removes a line, but never the last one", async () => {
    const { svc } = setup();
    const order = must(
      await svc.create(
        WH,
        po({
          lines: [
            { sku: "JAM-1", expectedQty: 1 },
            { sku: "JAM-2", expectedQty: 1 },
          ],
        }),
      ),
    );
    must(await svc.removeLine(WH, order.number, 1, 1));
    expectError(await svc.removeLine(WH, order.number, 2, 2), RuleViolationError, "last line");
  });

  it("checks lines against the master data and the version, and says what is missing", async () => {
    const { svc } = setup();
    const order = must(await svc.create(WH, po()));
    expectError(
      await svc.addLine(WH, order.number, 1, { sku: "NOPE", expectedQty: 1 }),
      RuleViolationError,
      "unknown SKU",
    );
    expectError(
      await svc.addLine(WH, order.number, 1, { sku: "JAM-1", uom: "BX", expectedQty: 1 }),
      RuleViolationError,
      "unknown unit",
    );
    expectError(
      await svc.addLine(WH, order.number, 1, { sku: "JAM-1", expectedQty: 0 }),
      RuleViolationError,
      "quantity",
    );
    expectError(
      await svc.updateLine(WH, order.number, 1, { version: 1, expectedQty: 0 }),
      RuleViolationError,
      "quantity",
    );
    expectError(
      await svc.updateLine(WH, order.number, 1, { version: 1, uom: "BX" }),
      RuleViolationError,
      "unit",
    );
    expectError(
      await svc.updateLine(WH, order.number, 9, { version: 1, expectedQty: 1 }),
      NotFoundError,
      "unknown line",
    );
    expectError(await svc.removeLine(WH, order.number, 9, 1), NotFoundError, "unknown line");
    must(await svc.addLine(WH, order.number, 1, { sku: "JAM-2", expectedQty: 1 }));
    expectError(
      await svc.addLine(WH, order.number, 1, { sku: "JAM-2", expectedQty: 1 }),
      ConflictError,
      "stale",
    );
    expectError(
      await svc.addLine(WH, "IB-99999999", 1, { sku: "JAM-1", expectedQty: 1 }),
      NotFoundError,
      "unknown order",
    );
  });

  it("locks the lines once goods are on their way", async () => {
    const { svc, repo } = setup();
    const order = must(await svc.create(WH, po(three)));
    const moved = await repo.updateOrder({ ...order, status: "ARRIVING" }, 1);
    expectError(
      await svc.addLine(WH, order.number, moved.version, { sku: "JAM-1", expectedQty: 1 }),
      RuleViolationError,
      "add",
    );
    expectError(
      await svc.updateLine(WH, order.number, 1, { version: moved.version, expectedQty: 5 }),
      RuleViolationError,
      "update",
    );
    expectError(
      await svc.removeLine(WH, order.number, 1, moved.version),
      RuleViolationError,
      "remove",
    );
  });
});

describe("who changed an order", () => {
  it("stamps the acting user on a new order and its lines, and on every change", async () => {
    const { svc } = setup();
    const [ann, bob] = [randomUUID(), randomUUID()];
    const as = <T>(actorId: string, fn: () => Promise<T>) =>
      runInContext({ actorId, correlationId: "req-12345678" }, fn);
    const order = await as(ann, async () => must(await svc.create(WH, po())));
    expect(order).toMatchObject({ createdBy: ann, updatedBy: null });
    expect(order.lines[0]?.createdBy).toBe(ann);

    const edited = await as(bob, async () =>
      must(await svc.update(WH, order.number, { version: 1, expectedDate: "2026-05-01" })),
    );
    expect(edited).toMatchObject({ createdBy: ann, updatedBy: bob });
    const lineAdded = await as(ann, async () =>
      must(await svc.addLine(WH, order.number, 2, { sku: "JAM-2", expectedQty: 1 })),
    );
    expect(lineAdded).toMatchObject({ updatedBy: ann });
    expect(lineAdded.lines[1]?.createdBy).toBe(ann);
  });
});
