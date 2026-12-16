import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { InboundRepository } from "../../modules/inbound/application/ports.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../../modules/inbound/domain/errors.js";
import type {
  Asn,
  AsnLine,
  InboundOrder,
  InboundOrderLine,
} from "../../modules/inbound/domain/model.js";

type RepoFactory = () => InboundRepository | Promise<InboundRepository>;
const uniq = () => randomUUID().slice(0, 8);

/** The InboundRepository contract (ADR 0009). Every adapter must pass this exact suite. */
export function inboundRepositoryContract(
  name: string,
  factory: RepoFactory,
  opts: { skip?: boolean } = {},
) {
  const suite = opts.skip ? describe.skip : describe;

  suite(`InboundRepository contract: ${name}`, () => {
    const audit = () => ({
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: null,
      updatedBy: null,
      version: 1,
    });

    async function order(
      repo: InboundRepository,
      over: Partial<InboundOrder> = {},
    ): Promise<InboundOrder> {
      const type = over.type ?? "PO";
      return {
        id: randomUUID(),
        warehouseId: randomUUID(),
        number: await repo.nextOrderNumber(),
        type,
        supplierCode: type === "PO" ? `SUP-${uniq()}` : null,
        status: "EXPECTED",
        expectedDate: null,
        externalRef: null,
        ...audit(),
        ...over,
      };
    }
    const line = (
      orderId: string,
      lineNo: number,
      over: Partial<InboundOrderLine> = {},
    ): InboundOrderLine => ({
      id: randomUUID(),
      orderId,
      lineNo,
      sku: `SKU-${uniq()}`,
      uom: "EA",
      expectedQty: 10,
      expectedBaseQty: 10,
      status: "OPEN",
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: null,
      updatedBy: null,
      ...over,
    });
    async function stored(
      repo: InboundRepository,
      over: Partial<InboundOrder> = {},
      lineCount = 2,
    ) {
      const o = await order(repo, over);
      return repo.insertOrder(
        o,
        Array.from({ length: lineCount }, (_, i) => line(o.id, i + 1)),
      );
    }

    it("hands out order numbers that look right and only go up", async () => {
      const repo = await factory();
      const numbers = [
        await repo.nextOrderNumber(),
        await repo.nextOrderNumber(),
        await repo.nextOrderNumber(),
      ];
      for (const n of numbers) expect(/^IB-\d{8,}$/.test(n), n).toBe(true);
      const values = numbers.map((n) => Number(n.slice(3)));
      expect(values[1]).toBeGreaterThan(values[0] ?? 0);
      expect(values[2]).toBeGreaterThan(values[1] ?? 0);
    });

    it("stores an order with its lines and reads the whole thing back", async () => {
      const repo = await factory();
      const o = await order(repo, {
        expectedDate: "2026-03-01",
        externalRef: "PO-4711",
        supplierCode: "ACME",
      });
      const lines = [
        line(o.id, 1, { sku: "JAM-1", uom: "CS", expectedQty: 5, expectedBaseQty: 60 }),
        line(o.id, 2, { sku: "JAM-2" }),
      ];
      const saved = await repo.insertOrder(o, lines);
      expect(saved).toMatchObject({
        id: o.id,
        warehouseId: o.warehouseId,
        number: o.number,
        type: "PO",
        supplierCode: "ACME",
        status: "EXPECTED",
        expectedDate: "2026-03-01",
        externalRef: "PO-4711",
        version: 1,
      });
      expect(
        saved.lines.map((l) => [
          l.lineNo,
          l.sku,
          l.uom,
          l.expectedQty,
          l.expectedBaseQty,
          l.status,
        ]),
      ).toEqual([
        [1, "JAM-1", "CS", 5, 60, "OPEN"],
        [2, "JAM-2", "EA", 10, 10, "OPEN"],
      ]);
      const read = await repo.getOrder(o.warehouseId, o.number);
      expect(read?.lines).toHaveLength(2);
      expect(read?.expectedDate).toBe("2026-03-01"); // a date stays a date, whatever the time zone
    });

    it("stores a transfer without a supplier or date", async () => {
      const repo = await factory();
      const saved = await stored(repo, { type: "TRANSFER", supplierCode: null });
      expect(saved).toMatchObject({
        type: "TRANSFER",
        supplierCode: null,
        expectedDate: null,
        externalRef: null,
      });
    });

    it("finds an order by warehouse and exact number only", async () => {
      const repo = await factory();
      const saved = await stored(repo);
      expect((await repo.getOrder(saved.warehouseId, saved.number))?.id).toBe(saved.id);
      expect(await repo.getOrder(randomUUID(), saved.number)).toBeNull(); // another warehouse
      expect(await repo.getOrder(saved.warehouseId, "IB-99999999")).toBeNull();
    });

    it("allows one open order per warehouse, type and external reference", async () => {
      const repo = await factory();
      const first = await stored(repo, { externalRef: `PO-${uniq()}` });
      const clash = await order(repo, {
        warehouseId: first.warehouseId,
        externalRef: first.externalRef,
      });
      await expect(repo.insertOrder(clash, [line(clash.id, 1)])).rejects.toBeInstanceOf(
        ConflictError,
      );
      expect(await repo.getOrder(clash.warehouseId, clash.number)).toBeNull(); // nothing was stored

      await stored(repo, {
        warehouseId: first.warehouseId,
        type: "TRANSFER",
        supplierCode: null,
        externalRef: first.externalRef,
      }); // another type
      await stored(repo, { externalRef: first.externalRef }); // another warehouse
      await stored(repo, { warehouseId: first.warehouseId, externalRef: null });
      await stored(repo, { warehouseId: first.warehouseId, externalRef: null }); // any number without one
    });

    it("frees the external reference when the order is cancelled", async () => {
      const repo = await factory();
      const first = await stored(repo, { externalRef: `PO-${uniq()}` });
      await repo.updateOrder({ ...first, status: "CANCELLED" }, 1);
      await stored(repo, { warehouseId: first.warehouseId, externalRef: first.externalRef });
    });

    it("refuses to give an order an external reference that another open order has", async () => {
      const repo = await factory();
      const a = await stored(repo, { externalRef: `PO-${uniq()}` });
      const b = await stored(repo, { warehouseId: a.warehouseId, externalRef: null });
      await expect(
        repo.updateOrder({ ...b, externalRef: a.externalRef }, 1),
      ).rejects.toBeInstanceOf(ConflictError);
      expect((await repo.getOrder(b.warehouseId, b.number))?.version).toBe(1);
    });

    it("lists a warehouse's orders in number order, filtered and paged", async () => {
      const repo = await factory();
      const w = randomUUID();
      const a = await stored(repo, { warehouseId: w, supplierCode: "ACME" });
      const b = await stored(repo, { warehouseId: w, type: "TRANSFER", supplierCode: null });
      const c = await stored(repo, { warehouseId: w, supplierCode: "BETA" });
      await repo.updateOrder({ ...c, status: "CANCELLED" }, 1);
      await stored(repo); // another warehouse

      const numbers = async (f: Partial<Parameters<InboundRepository["listOrders"]>[0]> = {}) =>
        (await repo.listOrders({ warehouseId: w, limit: 50, ...f })).items.map((o) => o.number);
      expect(await numbers()).toEqual([a.number, b.number, c.number]);
      expect(await numbers({ status: "CANCELLED" })).toEqual([c.number]);
      expect(await numbers({ type: "TRANSFER" })).toEqual([b.number]);
      expect(await numbers({ supplierCode: "ACME" })).toEqual([a.number]);

      const page = await repo.listOrders({ warehouseId: w, limit: 2 });
      expect(page.items.map((o) => o.number)).toEqual([a.number, b.number]);
      expect(page.nextAfter).toBe(b.number);
      expect(await numbers({ limit: 2, after: b.number })).toEqual([c.number]);
    });

    it("updates the date, reference and status, bumps the version, and never touches what identifies the order", async () => {
      const repo = await factory();
      const saved = await stored(repo, { supplierCode: "ACME" });
      const updated = await repo.updateOrder(
        {
          ...saved,
          expectedDate: "2026-04-02",
          externalRef: "REF-1",
          status: "ARRIVING",
          number: "IB-00000000",
          type: "TRANSFER",
          supplierCode: "OTHER",
          warehouseId: randomUUID(),
        },
        1,
      );
      expect(updated).toMatchObject({
        number: saved.number,
        type: "PO",
        supplierCode: "ACME",
        warehouseId: saved.warehouseId,
        expectedDate: "2026-04-02",
        externalRef: "REF-1",
        status: "ARRIVING",
        version: 2,
      });
      expect(updated.lines).toHaveLength(2);
      const cleared = await repo.updateOrder(
        { ...updated, expectedDate: null, externalRef: null },
        2,
      );
      expect(cleared).toMatchObject({ expectedDate: null, externalRef: null, version: 3 });
    });

    it("rejects a stale version and an unknown order on update", async () => {
      const repo = await factory();
      const saved = await stored(repo);
      await repo.updateOrder({ ...saved, expectedDate: "2026-04-02" }, 1);
      await expect(
        repo.updateOrder({ ...saved, expectedDate: "2026-04-03" }, 1),
      ).rejects.toBeInstanceOf(ConflictError);
      await expect(repo.updateOrder({ ...saved, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });

    it("cancels the lines that are not yet received along with the order", async () => {
      const repo = await factory();
      const o = await order(repo);
      await repo.insertOrder(o, [line(o.id, 1), line(o.id, 2, { status: "RECEIVED" })]);
      const cancelled = await repo.updateOrder({ ...o, status: "CANCELLED" }, 1);
      expect(cancelled.status).toBe("CANCELLED");
      expect(cancelled.lines.map((l) => l.status)).toEqual(["CANCELLED", "RECEIVED"]);
    });

    it("adds a line with the next free number, even after one was removed", async () => {
      const repo = await factory();
      const saved = await stored(repo, {}, 3);
      const afterRemove = await repo.removeLine(saved.id, 2, 1, null);
      expect(afterRemove.lines.map((l) => l.lineNo)).toEqual([1, 3]); // numbers stay
      const added = await repo.addLine(saved.id, line(saved.id, 0, { sku: "NEW-1" }), 2, null);
      expect(added.lines.map((l) => [l.lineNo, l.sku]).slice(-1)).toEqual([[4, "NEW-1"]]);
      expect(added.version).toBe(3);
    });

    it("changes a line's unit and quantities but never its SKU", async () => {
      const repo = await factory();
      const saved = await stored(repo);
      const sku = saved.lines[0]?.sku;
      const updated = await repo.updateLine(
        saved.id,
        1,
        { uom: "CS", expectedQty: 3, expectedBaseQty: 36, updatedBy: null },
        1,
      );
      expect(updated.version).toBe(2);
      expect(updated.lines[0]).toMatchObject({
        lineNo: 1,
        sku,
        uom: "CS",
        expectedQty: 3,
        expectedBaseQty: 36,
      });
      expect(updated.lines[1]?.expectedQty).toBe(10); // the other line is untouched
    });

    it("answers a stale version or an unknown order or line, and a failed line change leaves the order as it was", async () => {
      const repo = await factory();
      const saved = await stored(repo);
      const change = { uom: "EA", expectedQty: 4, expectedBaseQty: 4, updatedBy: null };
      await repo.updateLine(saved.id, 1, change, 1);
      await expect(repo.updateLine(saved.id, 1, change, 1)).rejects.toBeInstanceOf(ConflictError);
      await expect(repo.updateLine(saved.id, 9, change, 2)).rejects.toBeInstanceOf(NotFoundError);
      await expect(repo.removeLine(saved.id, 9, 2, null)).rejects.toBeInstanceOf(NotFoundError);
      await expect(repo.updateLine(randomUUID(), 1, change, 1)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(repo.addLine(randomUUID(), line(saved.id, 0), 1, null)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(repo.addLine(saved.id, line(saved.id, 0), 1, null)).rejects.toBeInstanceOf(
        ConflictError,
      );
      expect((await repo.getOrder(saved.warehouseId, saved.number))?.version).toBe(2); // none of the failures counted
    });

    it("removes a line and bumps the version", async () => {
      const repo = await factory();
      const saved = await stored(repo);
      const after = await repo.removeLine(saved.id, 1, 1, null);
      expect(after.lines.map((l) => l.lineNo)).toEqual([2]);
      expect(after.version).toBe(2);
    });

    describe("ASNs", () => {
      async function asn(
        repo: InboundRepository,
        o: InboundOrder,
        over: Partial<Asn> = {},
      ): Promise<Asn> {
        return {
          id: randomUUID(),
          warehouseId: o.warehouseId,
          orderId: o.id,
          orderNumber: o.number,
          number: await repo.nextAsnNumber(),
          carrier: null,
          tracking: null,
          eta: null,
          status: "ANNOUNCED",
          ...audit(),
          ...over,
        };
      }
      /** An ASN line for the order line, copying its SKU and unit as the service does. */
      const asnLine = (
        a: Asn,
        lineNo: number,
        target: InboundOrderLine,
        over: Partial<AsnLine> = {},
      ): AsnLine => ({
        id: randomUUID(),
        asnId: a.id,
        lineNo,
        orderLineId: target.id,
        orderLineNo: target.lineNo,
        sku: target.sku,
        uom: target.uom,
        qty: 4,
        qtyBase: 4,
        lotCode: null,
        expiryDate: null,
        createdAt: new Date(),
        createdBy: null,
        ...over,
      });
      async function announce(
        repo: InboundRepository,
        o: InboundOrderWithLinesLike,
        over: Partial<Asn> = {},
        lineOver: Partial<AsnLine> = {},
      ) {
        const a = await asn(repo, o, over);
        const target = o.lines[0];
        if (!target) throw new Error("the order needs a line");
        return repo.insertAsn(a, [asnLine(a, 1, target, lineOver)]);
      }
      type InboundOrderWithLinesLike = InboundOrder & { lines: InboundOrderLine[] };

      it("hands out ASN numbers that look right and only go up", async () => {
        const repo = await factory();
        const numbers = [await repo.nextAsnNumber(), await repo.nextAsnNumber()];
        for (const n of numbers) expect(/^AS-\d{8,}$/.test(n), n).toBe(true);
        expect(Number((numbers[1] ?? "").slice(3))).toBeGreaterThan(
          Number((numbers[0] ?? "").slice(3)),
        );
      });

      it("stores an ASN with its lines and reads it back, with the order line numbers", async () => {
        const repo = await factory();
        const o = await stored(repo, {}, 2);
        const a = await asn(repo, o, {
          carrier: "DHL",
          tracking: "TRK-1",
          eta: new Date("2026-03-02T09:30:00Z"),
        });
        const [l1, l2] = o.lines;
        if (!l1 || !l2) throw new Error("two lines expected");
        const saved = await repo.insertAsn(a, [
          asnLine(a, 1, l2, { qty: 3, qtyBase: 36, lotCode: "LOT-7", expiryDate: "2027-01-31" }),
          asnLine(a, 2, l1),
        ]);
        expect(saved).toMatchObject({
          id: a.id,
          warehouseId: o.warehouseId,
          orderId: o.id,
          orderNumber: o.number,
          number: a.number,
          carrier: "DHL",
          tracking: "TRK-1",
          status: "ANNOUNCED",
          version: 1,
        });
        expect(saved.eta?.toISOString()).toBe("2026-03-02T09:30:00.000Z");
        expect(
          saved.lines.map((l) => [
            l.lineNo,
            l.orderLineNo,
            l.sku,
            l.qty,
            l.qtyBase,
            l.lotCode,
            l.expiryDate,
          ]),
        ).toEqual([
          [1, 2, l2.sku, 3, 36, "LOT-7", "2027-01-31"],
          [2, 1, l1.sku, 4, 4, null, null],
        ]);
        expect((await repo.getAsn(o.warehouseId, a.number))?.lines).toHaveLength(2);
        expect(await repo.getAsn(randomUUID(), a.number)).toBeNull(); // another warehouse
        expect(await repo.getAsn(o.warehouseId, "AS-99999999")).toBeNull();
      });

      it("moves an Expected order to Arriving, once, and leaves an Arriving order alone", async () => {
        const repo = await factory();
        const o = await stored(repo);
        await announce(repo, o);
        const arriving = await repo.getOrder(o.warehouseId, o.number);
        expect(arriving).toMatchObject({ status: "ARRIVING", version: 2 });
        await announce(repo, o, { tracking: "TRK-2" });
        expect((await repo.getOrder(o.warehouseId, o.number))?.version).toBe(2); // unchanged by the second ASN
      });

      it("takes an ASN while the order is receiving, and refuses once it is received, cancelled or in another warehouse", async () => {
        const repo = await factory();
        const receiving = await stored(repo);
        await repo.updateOrder({ ...receiving, status: "RECEIVING" }, 1);
        await announce(repo, receiving);
        expect((await repo.getOrder(receiving.warehouseId, receiving.number))?.status).toBe(
          "RECEIVING",
        );

        for (const status of ["RECEIVED", "PUTAWAY_COMPLETE", "CANCELLED"] as const) {
          const o = await stored(repo);
          let current = o.version;
          if (status === "CANCELLED") await repo.updateOrder({ ...o, status }, current);
          else {
            await repo.updateOrder({ ...o, status: "RECEIVING" }, current++);
            await repo.updateOrder({ ...o, status: "RECEIVED" }, current + 0);
            if (status === "PUTAWAY_COMPLETE")
              await repo.updateOrder({ ...o, status }, current + 1);
          }
          const a = await asn(repo, o);
          const target = o.lines[0];
          if (!target) throw new Error("line expected");
          await expect(repo.insertAsn(a, [asnLine(a, 1, target)]), status).rejects.toBeInstanceOf(
            RuleViolationError,
          );
        }

        const o = await stored(repo);
        const a = await asn(repo, o, { warehouseId: randomUUID() });
        await expect(
          repo.insertAsn(a, [asnLine(a, 1, o.lines[0] as InboundOrderLine)]),
        ).rejects.toBeInstanceOf(NotFoundError);
      });

      it("refuses a line that is not on the order, or does not match its order line, and stores nothing", async () => {
        const repo = await factory();
        const [o, other] = [await stored(repo), await stored(repo)];
        const [mine, theirs] = [o.lines[0], other.lines[0]];
        if (!mine || !theirs) throw new Error("lines expected");

        const a = await asn(repo, o);
        await expect(repo.insertAsn(a, [asnLine(a, 1, theirs)])).rejects.toBeInstanceOf(
          RuleViolationError,
        ); // another order's line
        const b = await asn(repo, o);
        await expect(
          repo.insertAsn(b, [asnLine(b, 1, mine, { sku: "OTHER-SKU" })]),
        ).rejects.toBeInstanceOf(RuleViolationError);
        const c = await asn(repo, o);
        await expect(
          repo.insertAsn(c, [asnLine(c, 1, mine, { uom: "CS" })]),
        ).rejects.toBeInstanceOf(RuleViolationError);

        for (const x of [a, b, c]) expect(await repo.getAsn(o.warehouseId, x.number)).toBeNull();
        expect((await repo.getOrder(o.warehouseId, o.number))?.status).toBe("EXPECTED"); // the order did not move
      });

      it("allows one live ASN per order, carrier and tracking number, and frees it when cancelled", async () => {
        const repo = await factory();
        const o = await stored(repo);
        const first = await announce(repo, o, { carrier: "DHL", tracking: "TRK-1" });
        await expect(
          announce(repo, o, { carrier: "dhl", tracking: "TRK-1" }),
        ).rejects.toBeInstanceOf(ConflictError); // carrier ignores case
        await announce(repo, o, { carrier: "UPS", tracking: "TRK-1" }); // another carrier
        await announce(repo, o, { carrier: "DHL", tracking: "TRK-2" }); // another number
        await announce(repo, o, { tracking: null });
        await announce(repo, o, { tracking: null }); // any number without one
        const elsewhere = await stored(repo);
        await announce(repo, elsewhere, { carrier: "DHL", tracking: "TRK-1" }); // one shipment, another order

        await repo.updateAsn({ ...first, status: "CANCELLED" }, 1);
        await announce(repo, o, { carrier: "DHL", tracking: "TRK-1" });
      });

      it("lists a warehouse's ASNs in number order, filtered by status and order, and paged", async () => {
        const repo = await factory();
        const w = randomUUID();
        const [o1, o2] = [
          await stored(repo, { warehouseId: w }),
          await stored(repo, { warehouseId: w }),
        ];
        const a = await announce(repo, o1);
        const b = await announce(repo, o2);
        const c = await announce(repo, o1);
        await repo.updateAsn({ ...c, status: "CANCELLED" }, 1);
        await announce(repo, await stored(repo)); // another warehouse

        const numbers = async (f: Partial<Parameters<InboundRepository["listAsns"]>[0]> = {}) =>
          (await repo.listAsns({ warehouseId: w, limit: 50, ...f })).items.map((x) => x.number);
        expect(await numbers()).toEqual([a.number, b.number, c.number]);
        expect(await numbers({ status: "CANCELLED" })).toEqual([c.number]);
        expect(await numbers({ orderNumber: o1.number })).toEqual([a.number, c.number]);
        const page = await repo.listAsns({ warehouseId: w, limit: 2 });
        expect(page.items.map((x) => x.number)).toEqual([a.number, b.number]);
        expect(page.nextAfter).toBe(b.number);
        expect(await numbers({ limit: 2, after: b.number })).toEqual([c.number]);
      });

      it("updates the carrier, tracking and ETA, bumps the version, and never touches what identifies the ASN", async () => {
        const repo = await factory();
        const o = await stored(repo);
        const saved = await announce(repo, o);
        const updated = await repo.updateAsn(
          {
            ...saved,
            carrier: "UPS",
            tracking: "TRK-9",
            eta: new Date("2026-04-01T08:00:00Z"),
            number: "AS-00000000",
            orderNumber: "IB-00000000",
            warehouseId: randomUUID(),
            orderId: randomUUID(),
          },
          1,
        );
        expect(updated).toMatchObject({
          carrier: "UPS",
          tracking: "TRK-9",
          version: 2,
          number: saved.number,
          orderNumber: o.number,
          warehouseId: o.warehouseId,
          orderId: o.id,
        });
        expect(updated.lines).toHaveLength(1);
        const cleared = await repo.updateAsn(
          { ...updated, carrier: null, tracking: null, eta: null },
          2,
        );
        expect(cleared).toMatchObject({ carrier: null, tracking: null, eta: null, version: 3 });
      });

      it("rejects a stale version and an unknown ASN on update, and a clashing tracking number changes nothing", async () => {
        const repo = await factory();
        const o = await stored(repo);
        const a = await announce(repo, o, { carrier: "DHL", tracking: "TRK-1" });
        const b = await announce(repo, o, { carrier: "DHL", tracking: "TRK-2" });
        await repo.updateAsn({ ...a, eta: new Date("2026-04-01T08:00:00Z") }, 1);
        await expect(repo.updateAsn({ ...a, carrier: "UPS" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateAsn({ ...a, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(repo.updateAsn({ ...b, tracking: "TRK-1" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        expect((await repo.getAsn(o.warehouseId, b.number))?.version).toBe(1);
      });

      it("takes an Arriving order back to Expected when its last live ASN is cancelled, and not before", async () => {
        const repo = await factory();
        const o = await stored(repo);
        const first = await announce(repo, o, { tracking: "A" });
        const second = await announce(repo, o, { tracking: "B" });
        expect((await repo.getOrder(o.warehouseId, o.number))?.status).toBe("ARRIVING");

        await repo.updateAsn({ ...first, status: "CANCELLED" }, 1);
        expect((await repo.getOrder(o.warehouseId, o.number))?.status).toBe("ARRIVING"); // another is still live
        const back = await repo.updateAsn({ ...second, status: "CANCELLED" }, 1);
        expect(back.status).toBe("CANCELLED");
        const order = await repo.getOrder(o.warehouseId, o.number);
        expect(order?.status).toBe("EXPECTED");
        expect(order?.version).toBe(3); // 1 when created, 2 on moving to Arriving, 3 on moving back
      });

      it("leaves an order that is already receiving as it is when an ASN is cancelled", async () => {
        const repo = await factory();
        const o = await stored(repo);
        const a = await announce(repo, o);
        const arriving = (await repo.getOrder(o.warehouseId, o.number)) as InboundOrder;
        await repo.updateOrder({ ...arriving, status: "RECEIVING" }, arriving.version);
        await repo.updateAsn({ ...a, status: "CANCELLED" }, 1);
        expect((await repo.getOrder(o.warehouseId, o.number))?.status).toBe("RECEIVING");
      });
    });
  });
}
