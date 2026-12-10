import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { InboundRepository } from "../../modules/inbound/application/ports.js";
import { ConflictError, NotFoundError } from "../../modules/inbound/domain/errors.js";
import type { InboundOrder, InboundOrderLine } from "../../modules/inbound/domain/model.js";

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
  });
}
