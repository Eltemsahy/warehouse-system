import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CatalogRepository } from "../../modules/catalog/application/ports.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../../modules/catalog/domain/errors.js";
import type {
  Item,
  ItemBarcode,
  Customer,
  CustomerAddress,
  ItemCategory,
  ItemSupplier,
  ItemUom,
  Supplier,
  Uom,
} from "../../modules/catalog/domain/model.js";

type RepoFactory = () => CatalogRepository | Promise<CatalogRepository>;

const uniq = () => randomUUID().slice(0, 8);
const audit = () => ({
  createdAt: new Date(),
  updatedAt: new Date(),
  createdBy: null,
  updatedBy: null,
  version: 1,
});

async function uomRef(repo: CatalogRepository, code = "EA") {
  const u = await repo.getUomByCode(code);
  if (!u) throw new Error(`seeded unit ${code} is missing`);
  return { id: u.id, code: u.code };
}

const category = (over: Partial<ItemCategory> = {}): ItemCategory => ({
  id: randomUUID(),
  parentId: null,
  code: `CAT-${uniq()}`,
  name: "Category",
  ...audit(),
  ...over,
});

async function item(repo: CatalogRepository, over: Partial<Item> = {}): Promise<Item> {
  return {
    id: randomUUID(),
    sku: `SKU-${uniq()}`,
    description: "A test item",
    categoryId: null,
    baseUom: await uomRef(repo),
    status: "ACTIVE",
    isLotTracked: false,
    isSerialTracked: false,
    hasExpiry: false,
    shelfLifeDays: null,
    ...audit(),
    ...over,
  };
}

async function itemUom(
  repo: CatalogRepository,
  itemId: string,
  code: string,
  qtyInBase: number,
  over: Partial<ItemUom> = {},
): Promise<ItemUom> {
  return {
    id: randomUUID(),
    itemId,
    uom: await uomRef(repo, code),
    qtyInBase,
    length: null,
    width: null,
    height: null,
    weight: null,
    ...audit(),
    ...over,
  };
}

/** Inserts an item together with its base unit (EA, quantity 1). */
async function insertWithBase(repo: CatalogRepository, over: Partial<Item> = {}) {
  const i = await item(repo, over);
  return repo.insertItem(i, [await itemUom(repo, i.id, i.baseUom.code, 1)]);
}

/**
 * The CatalogRepository contract (Implementation Plan P1-4, ADR 0004). Every adapter must pass
 * this exact suite.
 */
export function catalogRepositoryContract(
  name: string,
  factory: RepoFactory,
  opts: { skip?: boolean } = {},
) {
  const suite = opts.skip ? describe.skip : describe;

  suite(`CatalogRepository contract: ${name}`, () => {
    describe("units of measure", () => {
      it("starts with EA, CS and PL, looked up ignoring case", async () => {
        const repo = await factory();
        const codes = (await repo.listUoms()).map((u) => u.code);
        for (const code of ["EA", "CS", "PL"]) expect(codes).toContain(code);
        expect((await repo.getUomByCode("ea"))?.code).toBe("EA");
        expect(await repo.getUomByCode("NOPE")).toBeNull();
      });

      it("adds a unit and rejects a duplicate code, ignoring case", async () => {
        const repo = await factory();
        const u: Uom = { id: randomUUID(), code: `U-${uniq()}`, name: "Test unit", ...audit() };
        await repo.insertUom(u);
        await expect(
          repo.insertUom({ ...u, id: randomUUID(), code: u.code.toLowerCase() }),
        ).rejects.toBeInstanceOf(ConflictError);
      });
    });

    describe("categories", () => {
      it("stores a tree and reads it back", async () => {
        const repo = await factory();
        const root = await repo.insertCategory(category());
        const child = await repo.insertCategory(category({ parentId: root.id }));
        expect(child).toMatchObject({ parentId: root.id, version: 1 });
        expect((await repo.getCategory(root.id))?.code).toBe(root.code);
        expect((await repo.getCategoryByCode(root.code.toLowerCase()))?.id).toBe(root.id);
        expect((await repo.listCategories()).map((c) => c.id)).toContain(child.id);
      });

      it("rejects an unknown parent and a duplicate code, ignoring case", async () => {
        const repo = await factory();
        await expect(
          repo.insertCategory(category({ parentId: randomUUID() })),
        ).rejects.toBeInstanceOf(RuleViolationError);
        const c = await repo.insertCategory(category());
        await expect(
          repo.insertCategory(category({ code: c.code.toUpperCase() })),
        ).rejects.toBeInstanceOf(ConflictError);
      });

      it("renames with the version check and never changes the code", async () => {
        const repo = await factory();
        const c = await repo.insertCategory(category());
        const updated = await repo.updateCategory({ ...c, name: "Renamed", code: "HACKED" }, 1);
        expect(updated).toMatchObject({ name: "Renamed", code: c.code, version: 2 });
        await expect(repo.updateCategory({ ...c, name: "Late" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateCategory({ ...c, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      });
    });

    describe("items", () => {
      it("stores an item with its base unit and finds it by its exact SKU", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo, { hasExpiry: true, shelfLifeDays: 90 });
        expect(stored).toMatchObject({
          status: "ACTIVE",
          hasExpiry: true,
          shelfLifeDays: 90,
          categoryId: null,
          version: 1,
        });
        expect(stored.baseUom.code).toBe("EA");
        expect((await repo.getItemBySku(stored.sku))?.id).toBe(stored.id);
        expect((await repo.getItem(stored.id))?.sku).toBe(stored.sku);
        const units = await repo.listItemUoms(stored.id);
        expect(units.map((u) => [u.uom.code, u.qtyInBase])).toEqual([["EA", 1]]);
      });

      it("matches the SKU exactly: a different case finds nothing", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo, { sku: `Sku-${uniq()}` });
        expect(await repo.getItemBySku(stored.sku.toUpperCase())).toBeNull();
        expect(await repo.getItemBySku("NOPE")).toBeNull();
        expect(await repo.getItem(randomUUID())).toBeNull();
      });

      it("rejects a duplicate SKU, ignoring case", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo, { sku: `Dup-${uniq()}` });
        await expect(
          insertWithBase(repo, { sku: stored.sku.toUpperCase() }),
        ).rejects.toBeInstanceOf(ConflictError);
      });

      it("rejects an unknown base unit or category", async () => {
        const repo = await factory();
        await expect(
          repo.insertItem(await item(repo, { baseUom: { id: randomUUID(), code: "XX" } }), []),
        ).rejects.toBeInstanceOf(RuleViolationError);
        await expect(
          repo.insertItem(await item(repo, { categoryId: randomUUID() }), []),
        ).rejects.toBeInstanceOf(RuleViolationError);
      });

      it("stores nothing when one of its units is invalid", async () => {
        const repo = await factory();
        const i = await item(repo);
        const bad = await itemUom(repo, i.id, "EA", 1, { uom: { id: randomUUID(), code: "XX" } });
        await expect(repo.insertItem(i, [bad])).rejects.toBeInstanceOf(RuleViolationError);
        expect(await repo.getItemBySku(i.sku)).toBeNull();
      });

      it("updates the mutable fields and never the SKU or base unit", async () => {
        const repo = await factory();
        const cat = await repo.insertCategory(category());
        const stored = await insertWithBase(repo);
        const updated = await repo.updateItem(
          {
            ...stored,
            description: "New description",
            categoryId: cat.id,
            status: "INACTIVE",
            isLotTracked: true,
            isSerialTracked: true,
            hasExpiry: true,
            shelfLifeDays: 30,
            sku: "HACKED",
            baseUom: await uomRef(repo, "PL"),
          },
          1,
        );
        expect(updated).toMatchObject({
          sku: stored.sku,
          description: "New description",
          categoryId: cat.id,
          status: "INACTIVE",
          isLotTracked: true,
          isSerialTracked: true,
          hasExpiry: true,
          shelfLifeDays: 30,
          version: 2,
        });
        expect(updated.baseUom.code).toBe("EA");
      });

      it("rejects a stale version, an unknown item and an unknown category on update", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo);
        await repo.updateItem({ ...stored, description: "First" }, 1);
        await expect(repo.updateItem({ ...stored, description: "Late" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateItem({ ...stored, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(
          repo.updateItem({ ...stored, categoryId: randomUUID() }, 2),
        ).rejects.toBeInstanceOf(RuleViolationError);
      });

      it("lists in SKU order with keyset pagination and filters", async () => {
        const repo = await factory();
        const cat = await repo.insertCategory(category());
        const prefix = `LST-${uniq()}`;
        for (const n of ["3", "1", "2"]) {
          await insertWithBase(repo, { sku: `${prefix}-${n}`, categoryId: cat.id });
        }
        const inactive = await insertWithBase(repo, { sku: `${prefix}-4`, categoryId: cat.id });
        await repo.updateItem({ ...inactive, status: "INACTIVE" }, 1);

        const skus = async (f: Parameters<CatalogRepository["listItems"]>[0]) =>
          (await repo.listItems({ categoryId: cat.id, ...f })).items.map((i) => i.sku);

        expect(await skus({ limit: 50 })).toEqual([1, 2, 3, 4].map((n) => `${prefix}-${n}`));
        expect(await skus({ limit: 50, status: "INACTIVE" })).toEqual([`${prefix}-4`]);

        const page1 = await repo.listItems({ categoryId: cat.id, limit: 2 });
        expect(page1.items.map((i) => i.sku)).toEqual([`${prefix}-1`, `${prefix}-2`]);
        expect(page1.nextAfter).toBe(`${prefix}-2`);
        const page2 = await repo.listItems({
          categoryId: cat.id,
          limit: 2,
          after: page1.nextAfter ?? "",
        });
        expect(page2.items.map((i) => i.sku)).toEqual([`${prefix}-3`, `${prefix}-4`]);
        expect(page2.nextAfter).toBeNull();
      });
    });

    describe("item units", () => {
      it("adds a unit with dimensions and lists the units by unit code", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo);
        const cs = await repo.addItemUom(
          await itemUom(repo, stored.id, "CS", 12, {
            length: 30,
            width: 20.5,
            height: 15,
            weight: 4.25,
          }),
        );
        expect(cs).toMatchObject({
          qtyInBase: 12,
          length: 30,
          width: 20.5,
          height: 15,
          weight: 4.25,
          version: 1,
        });
        const units = await repo.listItemUoms(stored.id);
        expect(units.map((u) => [u.uom.code, u.qtyInBase])).toEqual([
          ["CS", 12],
          ["EA", 1],
        ]);
      });

      it("rejects a unit twice for one item, and an unknown item or unit", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo);
        await expect(
          repo.addItemUom(await itemUom(repo, stored.id, "EA", 1)),
        ).rejects.toBeInstanceOf(ConflictError);
        await expect(
          repo.addItemUom(await itemUom(repo, randomUUID(), "CS", 12)),
        ).rejects.toBeInstanceOf(RuleViolationError);
        await expect(
          repo.addItemUom(
            await itemUom(repo, stored.id, "CS", 12, { uom: { id: randomUUID(), code: "XX" } }),
          ),
        ).rejects.toBeInstanceOf(RuleViolationError);
      });

      it("updates quantity and dimensions with the version check", async () => {
        const repo = await factory();
        const stored = await insertWithBase(repo);
        const cs = await repo.addItemUom(await itemUom(repo, stored.id, "CS", 12));
        const updated = await repo.updateItemUom(
          { ...cs, qtyInBase: 24, weight: 9.5, uom: await uomRef(repo, "PL") },
          1,
        );
        expect(updated).toMatchObject({ qtyInBase: 24, weight: 9.5, version: 2 });
        expect(updated.uom.code).toBe("CS"); // which unit it is never changes
        await expect(repo.updateItemUom({ ...cs, qtyInBase: 6 }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateItemUom({ ...cs, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      });
    });

    describe("barcodes", () => {
      /** An item with its base unit (EA) and a case unit (CS, 12 each). */
      async function itemWithCase(repo: CatalogRepository) {
        const stored = await insertWithBase(repo);
        const cs = await repo.addItemUom(await itemUom(repo, stored.id, "CS", 12));
        const [ea] = await repo.listItemUoms(stored.id);
        return { stored, cs, ea: ea as ItemUom };
      }
      const barcode = (itemId: string, itemUomId: string, code = `B${uniq()}`): ItemBarcode => ({
        id: randomUUID(),
        itemId,
        itemUomId,
        barcode: code,
        type: "EAN13",
        createdAt: new Date(),
        createdBy: null,
      });

      it("adds barcodes to an item unit and lists them in order", async () => {
        const repo = await factory();
        const { stored, cs, ea } = await itemWithCase(repo);
        const suffix = uniq();
        const low = `1111${suffix}`;
        const high = `9999${suffix}`;
        await repo.addBarcode(barcode(stored.id, cs.id, high));
        await repo.addBarcode(barcode(stored.id, ea.id, low));
        const listed = await repo.listBarcodes(stored.id);
        expect(listed.map((b) => b.barcode)).toEqual([low, high]);
        expect(listed[1]).toMatchObject({ itemId: stored.id, itemUomId: cs.id, type: "EAN13" });
      });

      it("resolves a barcode to its item and the unit it identifies", async () => {
        const repo = await factory();
        const { stored, cs } = await itemWithCase(repo);
        const code = `CASE${uniq()}`;
        await repo.addBarcode(barcode(stored.id, cs.id, code));
        const resolved = await repo.resolveBarcode(code);
        expect(resolved?.item.id).toBe(stored.id);
        expect(resolved?.itemUom).toMatchObject({ id: cs.id, qtyInBase: 12 });
        expect(resolved?.itemUom.uom.code).toBe("CS");
        expect(resolved?.barcode.barcode).toBe(code);
      });

      it("matches exactly: another case or an unknown barcode finds nothing", async () => {
        const repo = await factory();
        const { stored, ea } = await itemWithCase(repo);
        const code = `Ab${uniq()}`;
        await repo.addBarcode(barcode(stored.id, ea.id, code));
        expect(await repo.resolveBarcode(code.toUpperCase())).toBeNull();
        expect(await repo.resolveBarcode("NOPE-NOT-A-BARCODE")).toBeNull();
      });

      it("rejects a barcode that already exists, even on another item", async () => {
        const repo = await factory();
        const a = await itemWithCase(repo);
        const b = await itemWithCase(repo);
        const code = `DUP${uniq()}`;
        await repo.addBarcode(barcode(a.stored.id, a.ea.id, code));
        await expect(repo.addBarcode(barcode(b.stored.id, b.ea.id, code))).rejects.toBeInstanceOf(
          ConflictError,
        );
      });

      it("rejects an unknown item, an unknown unit, and a unit of another item", async () => {
        const repo = await factory();
        const a = await itemWithCase(repo);
        const b = await itemWithCase(repo);
        await expect(repo.addBarcode(barcode(randomUUID(), a.ea.id))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
        await expect(repo.addBarcode(barcode(a.stored.id, randomUUID()))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
        await expect(repo.addBarcode(barcode(a.stored.id, b.ea.id))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
      });

      it("deletes a barcode, after which it no longer resolves", async () => {
        const repo = await factory();
        const { stored, ea } = await itemWithCase(repo);
        const b = await repo.addBarcode(barcode(stored.id, ea.id));
        await repo.deleteBarcode(b.id);
        expect(await repo.resolveBarcode(b.barcode)).toBeNull();
        expect(await repo.listBarcodes(stored.id)).toEqual([]);
        await expect(repo.deleteBarcode(b.id)).rejects.toBeInstanceOf(NotFoundError);
      });
    });

    describe("suppliers", () => {
      const supplier = (over: Partial<Supplier> = {}): Supplier => ({
        id: randomUUID(),
        code: `SUP-${uniq()}`,
        name: "Supplier",
        status: "ACTIVE",
        leadTimeDays: null,
        ...audit(),
        ...over,
      });
      const link = (
        itemId: string,
        supplierId: string,
        over: Partial<ItemSupplier> = {},
      ): ItemSupplier => ({
        id: randomUUID(),
        itemId,
        supplierId,
        supplierSku: null,
        isPrimary: false,
        ...audit(),
        ...over,
      });
      async function storedItem(repo: CatalogRepository) {
        const it = await item(repo);
        return repo.insertItem(it, [await itemUom(repo, it.id, "EA", 1)]);
      }

      it("stores a supplier and reads it back by its exact code", async () => {
        const repo = await factory();
        const s = supplier({ name: "Acme Foods", leadTimeDays: 14 });
        const stored = await repo.insertSupplier(s);
        expect(stored).toMatchObject({
          id: s.id,
          code: s.code,
          name: "Acme Foods",
          status: "ACTIVE",
          leadTimeDays: 14,
          version: 1,
        });
        expect((await repo.getSupplierByCode(s.code))?.id).toBe(s.id);
        expect((await repo.getSupplier(s.id))?.code).toBe(s.code);
        expect(await repo.getSupplierByCode(s.code.toLowerCase())).toBeNull(); // exact match (ADR 0004)
        expect(await repo.getSupplierByCode("NO-SUCH-SUPPLIER")).toBeNull();
        expect(await repo.getSupplier(randomUUID())).toBeNull();
      });

      it("rejects a duplicate code, ignoring case", async () => {
        const repo = await factory();
        const s = await repo.insertSupplier(supplier({ code: `Dup-${uniq()}` }));
        await expect(
          repo.insertSupplier(supplier({ code: s.code.toUpperCase() })),
        ).rejects.toBeInstanceOf(ConflictError);
      });

      it("lists in code order, filters by status and pages with a cursor", async () => {
        const repo = await factory();
        const prefix = `LST${uniq()}`;
        for (const n of ["c", "a", "b", "d"])
          await repo.insertSupplier(supplier({ code: `${prefix}-${n}` }));
        const d = await repo.getSupplierByCode(`${prefix}-d`);
        if (d) await repo.updateSupplier({ ...d, status: "INACTIVE" }, 1);

        const collect = async (status?: "ACTIVE" | "INACTIVE", limit = 3) => {
          const seen: string[] = [];
          let after: string | undefined;
          for (;;) {
            const page = await repo.listSuppliers({
              limit,
              ...(status ? { status } : {}),
              ...(after ? { after } : {}),
            });
            seen.push(...page.items.map((x) => x.code).filter((c) => c.startsWith(prefix)));
            if (page.nextAfter === null) return seen;
            after = page.nextAfter;
          }
        };
        expect(await collect()).toEqual([
          `${prefix}-a`,
          `${prefix}-b`,
          `${prefix}-c`,
          `${prefix}-d`,
        ]);
        expect(await collect("INACTIVE")).toEqual([`${prefix}-d`]);
        expect(await collect("ACTIVE", 1)).toEqual([`${prefix}-a`, `${prefix}-b`, `${prefix}-c`]);
      });

      it("updates the name, status and lead time, and never the code", async () => {
        const repo = await factory();
        const s = await repo.insertSupplier(supplier({ leadTimeDays: 5 }));
        const updated = await repo.updateSupplier(
          { ...s, code: "CHANGED", name: "Renamed", status: "INACTIVE", leadTimeDays: null },
          1,
        );
        expect(updated).toMatchObject({
          code: s.code,
          name: "Renamed",
          status: "INACTIVE",
          leadTimeDays: null,
          version: 2,
        });
      });

      it("rejects a stale version and an unknown supplier on update", async () => {
        const repo = await factory();
        const s = await repo.insertSupplier(supplier());
        await repo.updateSupplier({ ...s, name: "First" }, 1);
        await expect(repo.updateSupplier({ ...s, name: "Late" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateSupplier({ ...s, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      });

      it("links a supplier to an item, and replaces the link when linked again", async () => {
        const repo = await factory();
        const [it, s] = [
          await storedItem(repo),
          await repo.insertSupplier(supplier({ name: "Acme" })),
        ];
        const first = await repo.upsertItemSupplier(
          link(it.id, s.id, { supplierSku: "ACME-1", isPrimary: true }),
        );
        expect(first).toMatchObject({
          itemId: it.id,
          supplierId: s.id,
          supplierSku: "ACME-1",
          isPrimary: true,
          version: 1,
        });

        const again = await repo.upsertItemSupplier(
          link(it.id, s.id, { supplierSku: "ACME-2", isPrimary: false }),
        );
        expect(again).toMatchObject({
          id: first.id,
          supplierSku: "ACME-2",
          isPrimary: false,
          version: 2,
        });
        const links = await repo.listItemSuppliers(it.id);
        expect(links).toHaveLength(1);
        expect(links[0]?.supplier).toEqual({
          id: s.id,
          code: s.code,
          name: "Acme",
          status: "ACTIVE",
        });
      });

      it("keeps one primary supplier per item: a new primary demotes the old one", async () => {
        const repo = await factory();
        const it = await storedItem(repo);
        const [a, b] = [
          await repo.insertSupplier(supplier({ code: `PA-${uniq()}` })),
          await repo.insertSupplier(supplier({ code: `PB-${uniq()}` })),
        ];
        await repo.upsertItemSupplier(link(it.id, a.id, { isPrimary: true }));
        await repo.upsertItemSupplier(link(it.id, b.id, { isPrimary: true }));
        const links = await repo.listItemSuppliers(it.id);
        expect(links.map((l) => [l.supplier.id, l.isPrimary])).toEqual([
          [b.id, true],
          [a.id, false],
        ]);
        // Another item's primary is untouched.
        const other = await storedItem(repo);
        await repo.upsertItemSupplier(link(other.id, a.id, { isPrimary: true }));
        expect((await repo.listItemSuppliers(it.id)).filter((l) => l.isPrimary)).toHaveLength(1);
      });

      it("lists the primary supplier first, then the others by code", async () => {
        const repo = await factory();
        const it = await storedItem(repo);
        const p = uniq();
        const [x, y, z] = [
          await repo.insertSupplier(supplier({ code: `S${p}-x` })),
          await repo.insertSupplier(supplier({ code: `S${p}-y` })),
          await repo.insertSupplier(supplier({ code: `S${p}-z` })),
        ];
        for (const s of [z, x, y])
          await repo.upsertItemSupplier(link(it.id, s.id, { isPrimary: s.id === y.id }));
        expect((await repo.listItemSuppliers(it.id)).map((l) => l.supplier.code)).toEqual([
          `S${p}-y`,
          `S${p}-x`,
          `S${p}-z`,
        ]);
      });

      it("refuses to link an unknown item or supplier", async () => {
        const repo = await factory();
        const [it, s] = [await storedItem(repo), await repo.insertSupplier(supplier())];
        await expect(repo.upsertItemSupplier(link(randomUUID(), s.id))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
        await expect(repo.upsertItemSupplier(link(it.id, randomUUID()))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
        expect(await repo.listItemSuppliers(it.id)).toEqual([]);
      });

      it("removes a link, after which it is gone", async () => {
        const repo = await factory();
        const [it, s] = [await storedItem(repo), await repo.insertSupplier(supplier())];
        await repo.upsertItemSupplier(link(it.id, s.id));
        await repo.removeItemSupplier(it.id, s.id);
        expect(await repo.listItemSuppliers(it.id)).toEqual([]);
        await expect(repo.removeItemSupplier(it.id, s.id)).rejects.toBeInstanceOf(NotFoundError);
      });
    });

    describe("customers", () => {
      const customer = (over: Partial<Customer> = {}): Customer => ({
        id: randomUUID(),
        code: `CUS-${uniq()}`,
        name: "Customer",
        status: "ACTIVE",
        defaultCarrierService: null,
        ...audit(),
        ...over,
      });
      const address = (
        customerId: string,
        over: Partial<CustomerAddress> = {},
      ): CustomerAddress => ({
        id: randomUUID(),
        customerId,
        type: "SHIP",
        lines: ["1 Main Street"],
        city: "Alexandria",
        region: null,
        postal: null,
        country: "EG",
        isDefault: false,
        ...audit(),
        ...over,
      });
      const defaults = async (repo: CatalogRepository, customerId: string, type: "SHIP" | "BILL") =>
        (await repo.listAddresses(customerId, type)).filter((a) => a.isDefault).map((a) => a.id);

      it("stores a customer and reads it back by its exact code", async () => {
        const repo = await factory();
        const c = customer({ name: "Nile Retail", defaultCarrierService: "STD-GROUND" });
        const stored = await repo.insertCustomer(c);
        expect(stored).toMatchObject({
          id: c.id,
          code: c.code,
          name: "Nile Retail",
          status: "ACTIVE",
          defaultCarrierService: "STD-GROUND",
          version: 1,
        });
        expect((await repo.getCustomerByCode(c.code))?.id).toBe(c.id);
        expect((await repo.getCustomer(c.id))?.code).toBe(c.code);
        expect(await repo.getCustomerByCode(c.code.toLowerCase())).toBeNull(); // exact match (ADR 0004)
        expect(await repo.getCustomerByCode("NO-SUCH-CUSTOMER")).toBeNull();
        expect(await repo.getCustomer(randomUUID())).toBeNull();
      });

      it("rejects a duplicate code, ignoring case", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer({ code: `Dup-${uniq()}` }));
        await expect(
          repo.insertCustomer(customer({ code: c.code.toUpperCase() })),
        ).rejects.toBeInstanceOf(ConflictError);
      });

      it("lists in code order, filters by status and pages with a cursor", async () => {
        const repo = await factory();
        const prefix = `CL${uniq()}`;
        for (const n of ["c", "a", "b", "d"])
          await repo.insertCustomer(customer({ code: `${prefix}-${n}` }));
        const d = await repo.getCustomerByCode(`${prefix}-d`);
        if (d) await repo.updateCustomer({ ...d, status: "INACTIVE" }, 1);

        const collect = async (status?: "ACTIVE" | "INACTIVE", limit = 3) => {
          const seen: string[] = [];
          let after: string | undefined;
          for (;;) {
            const page = await repo.listCustomers({
              limit,
              ...(status ? { status } : {}),
              ...(after ? { after } : {}),
            });
            seen.push(...page.items.map((x) => x.code).filter((c) => c.startsWith(prefix)));
            if (page.nextAfter === null) return seen;
            after = page.nextAfter;
          }
        };
        expect(await collect()).toEqual([
          `${prefix}-a`,
          `${prefix}-b`,
          `${prefix}-c`,
          `${prefix}-d`,
        ]);
        expect(await collect("INACTIVE")).toEqual([`${prefix}-d`]);
        expect(await collect("ACTIVE", 1)).toEqual([`${prefix}-a`, `${prefix}-b`, `${prefix}-c`]);
      });

      it("updates the name, status and carrier service, and never the code", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer({ defaultCarrierService: "A" }));
        const updated = await repo.updateCustomer(
          {
            ...c,
            code: "CHANGED",
            name: "Renamed",
            status: "INACTIVE",
            defaultCarrierService: null,
          },
          1,
        );
        expect(updated).toMatchObject({
          code: c.code,
          name: "Renamed",
          status: "INACTIVE",
          defaultCarrierService: null,
          version: 2,
        });
      });

      it("rejects a stale version and an unknown customer on update", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer());
        await repo.updateCustomer({ ...c, name: "First" }, 1);
        await expect(repo.updateCustomer({ ...c, name: "Late" }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(repo.updateCustomer({ ...c, id: randomUUID() }, 1)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      });

      it("stores an address with all its lines and reads it back", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer());
        const a = address(c.id, {
          type: "BILL",
          lines: ["Accounts Payable", "12 Corniche Road", "Floor 3"],
          region: "Alexandria",
          postal: "21500",
          isDefault: true,
        });
        const stored = await repo.insertAddress(a);
        expect(stored).toMatchObject({
          id: a.id,
          customerId: c.id,
          type: "BILL",
          lines: a.lines,
          city: "Alexandria",
          region: "Alexandria",
          postal: "21500",
          country: "EG",
          isDefault: true,
          version: 1,
        });
        expect((await repo.getAddress(a.id))?.lines).toEqual(a.lines);
        expect(await repo.getAddress(randomUUID())).toBeNull();
      });

      it("refuses an address for an unknown customer", async () => {
        const repo = await factory();
        await expect(repo.insertAddress(address(randomUUID()))).rejects.toBeInstanceOf(
          RuleViolationError,
        );
      });

      it("keeps one default address per customer and type: a new default demotes the old one", async () => {
        const repo = await factory();
        const [c, other] = [
          await repo.insertCustomer(customer()),
          await repo.insertCustomer(customer()),
        ];
        const ship1 = await repo.insertAddress(address(c.id, { isDefault: true }));
        const bill1 = await repo.insertAddress(address(c.id, { type: "BILL", isDefault: true }));
        const otherShip = await repo.insertAddress(address(other.id, { isDefault: true }));
        const ship2 = await repo.insertAddress(address(c.id, { isDefault: true }));

        expect(await defaults(repo, c.id, "SHIP")).toEqual([ship2.id]);
        expect(await defaults(repo, c.id, "BILL")).toEqual([bill1.id]); // the other type is untouched
        expect(await defaults(repo, other.id, "SHIP")).toEqual([otherShip.id]); // so is another customer
        expect((await repo.getAddress(ship1.id))?.isDefault).toBe(false);
      });

      it("lists ship-to before bill-to, the default first, and can filter by type", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer());
        const shipPlain = await repo.insertAddress(address(c.id, { city: "Plain" }));
        const shipDefault = await repo.insertAddress(
          address(c.id, { city: "Default", isDefault: true }),
        );
        const bill = await repo.insertAddress(address(c.id, { type: "BILL", city: "Bill" }));
        expect((await repo.listAddresses(c.id)).map((a) => a.id)).toEqual([
          bill.id,
          shipDefault.id,
          shipPlain.id,
        ]);
        expect((await repo.listAddresses(c.id, "SHIP")).map((a) => a.id)).toEqual([
          shipDefault.id,
          shipPlain.id,
        ]);
        expect(await repo.listAddresses(randomUUID())).toEqual([]);
      });

      it("replaces an address's fields and bumps the version, never changing its type or owner", async () => {
        const repo = await factory();
        const [c, other] = [
          await repo.insertCustomer(customer()),
          await repo.insertCustomer(customer()),
        ];
        const a = await repo.insertAddress(
          address(c.id, { type: "SHIP", region: "Old", postal: "1" }),
        );
        const updated = await repo.updateAddress(
          {
            ...a,
            customerId: other.id,
            type: "BILL",
            lines: ["New 1", "New 2"],
            city: "Cairo",
            region: null,
            postal: null,
            country: "US",
            isDefault: false,
          },
          1,
        );
        expect(updated).toMatchObject({
          id: a.id,
          customerId: c.id,
          type: "SHIP",
          lines: ["New 1", "New 2"],
          city: "Cairo",
          region: null,
          postal: null,
          country: "US",
          version: 2,
        });
      });

      it("makes an updated address the default when asked, demoting the old default", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer());
        const first = await repo.insertAddress(address(c.id, { isDefault: true }));
        const second = await repo.insertAddress(address(c.id));
        await repo.updateAddress({ ...second, isDefault: true }, 1);
        expect(await defaults(repo, c.id, "SHIP")).toEqual([second.id]);
        expect((await repo.getAddress(first.id))?.isDefault).toBe(false);
      });

      it("rejects a stale version or an unknown address on update, and a failed update demotes nothing", async () => {
        const repo = await factory();
        const c = await repo.insertCustomer(customer());
        const first = await repo.insertAddress(address(c.id, { isDefault: true }));
        const second = await repo.insertAddress(address(c.id));
        await repo.updateAddress({ ...second, city: "Moved" }, 1);
        await expect(repo.updateAddress({ ...second, isDefault: true }, 1)).rejects.toBeInstanceOf(
          ConflictError,
        );
        await expect(
          repo.updateAddress({ ...second, id: randomUUID(), isDefault: true }, 1),
        ).rejects.toBeInstanceOf(NotFoundError);
        expect(await defaults(repo, c.id, "SHIP")).toEqual([first.id]); // still the default
      });

      it("removes an address, only through its own customer", async () => {
        const repo = await factory();
        const [c, other] = [
          await repo.insertCustomer(customer()),
          await repo.insertCustomer(customer()),
        ];
        const a = await repo.insertAddress(address(c.id, { isDefault: true }));
        await expect(repo.removeAddress(other.id, a.id)).rejects.toBeInstanceOf(NotFoundError);
        await repo.removeAddress(c.id, a.id);
        expect(await repo.getAddress(a.id)).toBeNull();
        expect(await defaults(repo, c.id, "SHIP")).toEqual([]);
        await expect(repo.removeAddress(c.id, a.id)).rejects.toBeInstanceOf(NotFoundError);
      });
    });
  });
}
