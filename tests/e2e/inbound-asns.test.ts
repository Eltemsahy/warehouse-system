import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runInContext } from "../../shared/context/index.js";
import type { Result } from "../../shared/kernel/index.js";
import { AsnService } from "../../modules/inbound/application/asn-service.js";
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
];

async function setup() {
  const master: MasterData = {
    warehouse: async () => ({ isActive: true }),
    supplier: async () => ({ isActive: true }),
    item: async () => ({ isActive: true, baseUom: "EA", units }),
  };
  const repo = new InMemoryInboundRepository();
  const orders = new OrderService(repo, master);
  const asns = new AsnService(repo);
  const order = must(
    await orders.create(WH, {
      supplierCode: "ACME",
      lines: [
        { sku: "JAM-1", expectedQty: 10 },
        { sku: "JAM-2", uom: "CS", expectedQty: 5 },
      ],
    }),
  );
  return { orders, asns, repo, order };
}

const lines = [{ orderLineNo: 1, qty: 4 }];
const orderStatus = async (s: Awaited<ReturnType<typeof setup>>) =>
  must(await s.orders.get(WH, s.order.number)).status;

describe("announcing a shipment", () => {
  it("creates an ASN whose lines take their SKU and unit from the order lines", async () => {
    const s = await setup();
    const asn = must(
      await s.asns.create(WH, s.order.number, {
        carrier: " DHL ",
        tracking: " TRK-1 ",
        eta: "2026-03-02T09:30:00Z",
        lines: [
          { orderLineNo: 2, qty: 3, lotCode: "LOT-7", expiryDate: "2027-01-31" },
          { orderLineNo: 1, qty: 4 },
        ],
      }),
    );
    expect(asn).toMatchObject({
      number: "AS-00000001",
      orderNumber: s.order.number,
      carrier: "DHL",
      tracking: "TRK-1",
      status: "ANNOUNCED",
      version: 1,
    });
    expect(asn.eta?.toISOString()).toBe("2026-03-02T09:30:00.000Z");
    expect(
      asn.lines.map((l) => [
        l.lineNo,
        l.orderLineNo,
        l.sku,
        l.uom,
        l.qty,
        l.qtyBase,
        l.lotCode,
        l.expiryDate,
      ]),
    ).toEqual([
      [1, 2, "JAM-2", "CS", 3, 36, "LOT-7", "2027-01-31"], // cases: three of twelve
      [2, 1, "JAM-1", "EA", 4, 4, null, null],
    ]);
  });

  it("moves an Expected order to Arriving", async () => {
    const s = await setup();
    must(await s.asns.create(WH, s.order.number, { lines }));
    expect(await orderStatus(s)).toBe("ARRIVING");
  });

  it("takes several ASNs for one order, and several lines for one order line", async () => {
    const s = await setup();
    const first = must(
      await s.asns.create(WH, s.order.number, {
        tracking: "A",
        lines: [
          { orderLineNo: 1, qty: 3, lotCode: "L1" },
          { orderLineNo: 1, qty: 2, lotCode: "L2" },
        ],
      }),
    );
    const second = must(await s.asns.create(WH, s.order.number, { tracking: "B", lines }));
    expect(first.lines).toHaveLength(2);
    expect([first.number, second.number]).toEqual(["AS-00000001", "AS-00000002"]);
    expect(await orderStatus(s)).toBe("ARRIVING");
  });

  it("enforces its rules and stores nothing when one is broken", async () => {
    const s = await setup();
    const bad = async (input: Parameters<AsnService["create"]>[2], label: string) =>
      expectError(await s.asns.create(WH, s.order.number, input), RuleViolationError, label);

    await bad({ lines: [] }, "no lines");
    await bad(
      { lines: Array.from({ length: 1001 }, () => ({ orderLineNo: 1, qty: 1 })) },
      "too many lines",
    );
    await bad({ carrier: "  ", lines }, "blank carrier");
    await bad({ tracking: "x".repeat(101), lines }, "long tracking number");
    for (const eta of [
      "tomorrow",
      "2026-03-02",
      "2026-03-02T09:30:00",
      "2026-13-02T09:30:00Z",
      "2026-03-02 09:30:00Z",
    ]) {
      await bad({ eta, lines }, `eta ${eta}`);
    }
    await bad({ lines: [{ orderLineNo: 9, qty: 1 }] }, "unknown order line");
    await bad({ lines: [{ orderLineNo: 1, qty: 0 }] }, "zero quantity");
    await bad({ lines: [{ orderLineNo: 1, qty: 1.5 }] }, "fractional quantity");
    await bad({ lines: [{ orderLineNo: 1, qty: 1_000_001 }] }, "quantity too large");
    await bad({ lines: [{ orderLineNo: 1, qty: 1, lotCode: "bad lot" }] }, "lot code");
    await bad({ lines: [{ orderLineNo: 1, qty: 1, expiryDate: "2027-02-30" }] }, "expiry date");
    expect((await s.asns.list({ warehouseId: WH, limit: 10 })).items).toEqual([]);
    expect(await orderStatus(s)).toBe("EXPECTED");
  });

  it("says which line is wrong", async () => {
    const s = await setup();
    const result = await s.asns.create(WH, s.order.number, {
      lines: [
        { orderLineNo: 1, qty: 1 },
        { orderLineNo: 7, qty: 1 },
      ],
    });
    expect(!result.ok && result.error.message).toContain("line 2");
  });

  it("answers for an unknown order or one in another warehouse", async () => {
    const s = await setup();
    expectError(await s.asns.create(WH, "IB-99999999", { lines }), NotFoundError, "unknown");
    expectError(
      await s.asns.create(OTHER_WH, s.order.number, { lines }),
      NotFoundError,
      "other warehouse",
    );
  });

  it("takes no ASN for an order that is cancelled or already received", async () => {
    const s = await setup();
    must(await s.orders.cancel(WH, s.order.number, 1));
    expectError(
      await s.asns.create(WH, s.order.number, { lines }),
      RuleViolationError,
      "cancelled",
    );

    const done = must(
      await s.orders.create(WH, {
        supplierCode: "ACME",
        lines: [{ sku: "JAM-1", expectedQty: 1 }],
      }),
    );
    let v = done.version;
    for (const status of ["RECEIVING", "RECEIVED"] as const) {
      const current = must(await s.orders.get(WH, done.number));
      await s.repo.updateOrder({ ...current, status }, v++);
    }
    expectError(await s.asns.create(WH, done.number, { lines }), RuleViolationError, "received");
  });

  it("catches the same notice sent twice, and frees the tracking number when it is cancelled", async () => {
    const s = await setup();
    const first = must(
      await s.asns.create(WH, s.order.number, { carrier: "DHL", tracking: "TRK-1", lines }),
    );
    expectError(
      await s.asns.create(WH, s.order.number, { carrier: "dhl", tracking: "TRK-1", lines }),
      ConflictError,
      "repeat",
    );
    must(await s.asns.create(WH, s.order.number, { carrier: "UPS", tracking: "TRK-1", lines })); // another carrier
    const other = must(
      await s.orders.create(WH, {
        supplierCode: "ACME",
        lines: [{ sku: "JAM-1", expectedQty: 1 }],
      }),
    );
    must(await s.asns.create(WH, other.number, { carrier: "DHL", tracking: "TRK-1", lines })); // one shipment, two orders
    must(await s.asns.cancel(WH, first.number, 1));
    must(await s.asns.create(WH, s.order.number, { carrier: "DHL", tracking: "TRK-1", lines }));
  });
});

describe("reading ASNs", () => {
  it("finds an ASN only in its own warehouse", async () => {
    const s = await setup();
    const asn = must(await s.asns.create(WH, s.order.number, { lines }));
    expect(must(await s.asns.get(WH, asn.number)).id).toBe(asn.id);
    expectError(await s.asns.get(OTHER_WH, asn.number), NotFoundError, "other warehouse");
    expectError(await s.asns.get(WH, "AS-99999999"), NotFoundError, "unknown");
  });

  it("lists in number order, by status or order, and pages", async () => {
    const s = await setup();
    const other = must(
      await s.orders.create(WH, {
        supplierCode: "ACME",
        lines: [{ sku: "JAM-1", expectedQty: 1 }],
      }),
    );
    const a = must(await s.asns.create(WH, s.order.number, { tracking: "A", lines }));
    const b = must(await s.asns.create(WH, other.number, { lines }));
    const c = must(await s.asns.create(WH, s.order.number, { tracking: "C", lines }));
    must(await s.asns.cancel(WH, c.number, 1));

    const numbers = async (f: Record<string, unknown> = {}) =>
      (await s.asns.list({ warehouseId: WH, limit: 10, ...f })).items.map((x) => x.number);
    expect(await numbers()).toEqual([a.number, b.number, c.number]);
    expect(await numbers({ status: "CANCELLED" })).toEqual([c.number]);
    expect(await numbers({ orderNumber: s.order.number })).toEqual([a.number, c.number]);
    const page = await s.asns.list({ warehouseId: WH, limit: 2 });
    expect(page.nextAfter).toBe(b.number);
    expect(await numbers({ limit: 2, after: b.number })).toEqual([c.number]);
  });
});

describe("changing an ASN", () => {
  it("changes the carrier, tracking number and ETA, and clears them with null", async () => {
    const s = await setup();
    const asn = must(await s.asns.create(WH, s.order.number, { lines }));
    const updated = must(
      await s.asns.update(WH, asn.number, {
        version: 1,
        carrier: " UPS ",
        tracking: "TRK-9",
        eta: "2026-04-01T08:00:00+02:00",
      }),
    );
    expect(updated).toMatchObject({ carrier: "UPS", tracking: "TRK-9", version: 2 });
    expect(updated.eta?.toISOString()).toBe("2026-04-01T06:00:00.000Z");
    const cleared = must(
      await s.asns.update(WH, asn.number, { version: 2, carrier: null, tracking: null, eta: null }),
    );
    expect(cleared).toMatchObject({ carrier: null, tracking: null, eta: null, version: 3 });
  });

  it("enforces its rules and checks the version", async () => {
    const s = await setup();
    const a = must(
      await s.asns.create(WH, s.order.number, { carrier: "DHL", tracking: "T1", lines }),
    );
    must(await s.asns.create(WH, s.order.number, { carrier: "DHL", tracking: "T2", lines }));
    expectError(
      await s.asns.update(WH, a.number, { version: 1, tracking: " " }),
      RuleViolationError,
      "blank tracking",
    );
    expectError(
      await s.asns.update(WH, a.number, { version: 1, eta: "soon" }),
      RuleViolationError,
      "eta",
    );
    expectError(
      await s.asns.update(WH, a.number, { version: 1, tracking: "T2" }),
      ConflictError,
      "tracking in use",
    );
    must(await s.asns.update(WH, a.number, { version: 1, eta: "2026-04-01T08:00:00Z" }));
    expectError(
      await s.asns.update(WH, a.number, { version: 1, eta: null }),
      ConflictError,
      "stale",
    );
    expectError(
      await s.asns.update(WH, "AS-99999999", { version: 1, eta: null }),
      NotFoundError,
      "unknown",
    );
    expectError(
      await s.asns.update(OTHER_WH, a.number, { version: 2, eta: null }),
      NotFoundError,
      "other warehouse",
    );
  });

  it("changes only an ASN that is still Announced", async () => {
    const s = await setup();
    const a = must(await s.asns.create(WH, s.order.number, { lines }));
    await s.repo.updateAsn({ ...a, status: "ARRIVED" }, 1);
    expectError(await s.asns.update(WH, a.number, { version: 2, eta: null }), RuleViolationError);
  });
});

describe("cancelling an ASN", () => {
  it("cancels it and takes the order back to Expected when it was the last one", async () => {
    const s = await setup();
    const asn = must(await s.asns.create(WH, s.order.number, { lines }));
    expect(await orderStatus(s)).toBe("ARRIVING");
    const cancelled = must(await s.asns.cancel(WH, asn.number, 1));
    expect(cancelled).toMatchObject({ status: "CANCELLED", version: 2 });
    expect(await orderStatus(s)).toBe("EXPECTED");
    // The lines can be changed again, now that nothing is announced.
    must(
      await s.orders.addLine(
        WH,
        s.order.number,
        must(await s.orders.get(WH, s.order.number)).version,
        { sku: "JAM-2", expectedQty: 1 },
      ),
    );
  });

  it("leaves the order Arriving while another ASN is live", async () => {
    const s = await setup();
    const a = must(await s.asns.create(WH, s.order.number, { tracking: "A", lines }));
    must(await s.asns.create(WH, s.order.number, { tracking: "B", lines }));
    must(await s.asns.cancel(WH, a.number, 1));
    expect(await orderStatus(s)).toBe("ARRIVING");
  });

  it("refuses to cancel twice, or an ASN that has arrived, and checks the version", async () => {
    const s = await setup();
    const a = must(await s.asns.create(WH, s.order.number, { tracking: "A", lines }));
    const b = must(await s.asns.create(WH, s.order.number, { tracking: "B", lines }));
    expectError(await s.asns.cancel(WH, a.number, 5), ConflictError, "stale");
    must(await s.asns.cancel(WH, a.number, 1));
    expectError(await s.asns.cancel(WH, a.number, 2), RuleViolationError, "twice");
    await s.repo.updateAsn({ ...b, status: "ARRIVED" }, 1);
    expectError(await s.asns.cancel(WH, b.number, 2), RuleViolationError, "arrived");
    expectError(await s.asns.cancel(WH, "AS-99999999", 1), NotFoundError, "unknown");
  });

  it("does not cancel an ASN when its order is cancelled, which receiving will have to reconcile", async () => {
    const s = await setup();
    const asn = must(await s.asns.create(WH, s.order.number, { lines }));
    must(
      await s.orders.cancel(
        WH,
        s.order.number,
        must(await s.orders.get(WH, s.order.number)).version,
      ),
    );
    expect(must(await s.asns.get(WH, asn.number)).status).toBe("ANNOUNCED");
  });
});

describe("who announced a shipment", () => {
  it("stamps the acting user on the ASN, its lines and each change", async () => {
    const s = await setup();
    const [ann, bob] = [randomUUID(), randomUUID()];
    const as = <T>(actorId: string, fn: () => Promise<T>) =>
      runInContext({ actorId, correlationId: "req-12345678" }, fn);
    const asn = await as(ann, async () => must(await s.asns.create(WH, s.order.number, { lines })));
    expect(asn).toMatchObject({ createdBy: ann, updatedBy: null });
    expect(asn.lines[0]?.createdBy).toBe(ann);
    const updated = await as(bob, async () =>
      must(await s.asns.update(WH, asn.number, { version: 1, carrier: "DHL" })),
    );
    expect(updated).toMatchObject({ createdBy: ann, updatedBy: bob });
  });
});
