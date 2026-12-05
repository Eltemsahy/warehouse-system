import { newId } from "../../../shared/kernel/index.js";
import type {
  CatalogRepository,
  CustomerFilter,
  CustomerPage,
  ItemFilter,
  ItemPage,
  SupplierFilter,
  SupplierPage,
} from "../application/ports.js";
import { ConflictError, NotFoundError, RuleViolationError } from "../domain/errors.js";
import {
  DEFAULT_UOMS,
  type Item,
  type ItemBarcode,
  type AddressType,
  type Customer,
  type CustomerAddress,
  type ItemCategory,
  type ItemSupplier,
  type ItemSupplierLink,
  type ItemUom,
  type ResolvedBarcode,
  type Supplier,
  type Uom,
} from "../domain/model.js";

const lower = (s: string) => s.toLowerCase();
const byKey =
  <T>(key: (x: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
const copy = <T>(value: T): T => structuredClone(value);

/** For tests and local development. Honours the same contract as PgCatalogRepository. */
export class InMemoryCatalogRepository implements CatalogRepository {
  private uoms = new Map<string, Uom>();
  private categories = new Map<string, ItemCategory>();
  private items = new Map<string, Item>();
  private itemUoms = new Map<string, ItemUom>();
  private barcodes = new Map<string, ItemBarcode>();
  private suppliers = new Map<string, Supplier>();
  private customers = new Map<string, Customer>();
  private addresses = new Map<string, CustomerAddress>();
  private itemSuppliers = new Map<string, ItemSupplier>();

  /** `seed` loads the same units of measure that migration 007 inserts. */
  constructor(seed = true) {
    if (!seed) return;
    const now = new Date();
    for (const u of DEFAULT_UOMS) {
      const id = newId();
      this.uoms.set(id, {
        id,
        ...u,
        createdAt: now,
        updatedAt: now,
        createdBy: null,
        updatedBy: null,
        version: 1,
      });
    }
  }

  // ---- units of measure

  async listUoms() {
    return [...this.uoms.values()].sort(byKey((u) => u.code)).map(copy);
  }

  async getUomByCode(code: string) {
    for (const u of this.uoms.values()) if (lower(u.code) === lower(code)) return copy(u);
    return null;
  }

  async insertUom(u: Uom) {
    if ([...this.uoms.values()].some((x) => lower(x.code) === lower(u.code))) {
      throw new ConflictError("a unit of measure with this code already exists");
    }
    return this.store(this.uoms, { ...copy(u), ...this.fresh() });
  }

  // ---- categories

  async insertCategory(c: ItemCategory) {
    if (c.parentId !== null && !this.categories.has(c.parentId)) {
      throw new RuleViolationError("the parent category does not exist");
    }
    if ([...this.categories.values()].some((x) => lower(x.code) === lower(c.code))) {
      throw new ConflictError("a category with this code already exists");
    }
    return this.store(this.categories, { ...copy(c), ...this.fresh() });
  }

  async getCategory(id: string) {
    const c = this.categories.get(id);
    return c ? copy(c) : null;
  }

  async getCategoryByCode(code: string) {
    for (const c of this.categories.values()) if (lower(c.code) === lower(code)) return copy(c);
    return null;
  }

  async listCategories() {
    return [...this.categories.values()].sort(byKey((c) => c.code)).map(copy);
  }

  async updateCategory(c: ItemCategory, expectedVersion: number) {
    const current = this.requireVersion(this.categories, c.id, "category", expectedVersion);
    return this.store(this.categories, {
      ...current,
      name: c.name,
      ...this.touched(c.updatedBy, current.version),
    });
  }

  // ---- items

  async insertItem(item: Item, uoms: ItemUom[]) {
    this.checkItemReferences(item);
    if ([...this.items.values()].some((x) => lower(x.sku) === lower(item.sku))) {
      throw new ConflictError("an item with this SKU already exists");
    }
    // Validate every unit before storing anything, so a failure leaves no trace.
    const seen = new Set<string>();
    for (const u of uoms) {
      if (!this.uoms.has(u.uom.id))
        throw new RuleViolationError("a unit of measure does not exist");
      if (seen.has(u.uom.id)) throw new ConflictError("a unit of measure is listed twice");
      seen.add(u.uom.id);
    }
    const stored = this.store(this.items, { ...copy(item), ...this.fresh() });
    for (const u of uoms) {
      this.store(this.itemUoms, { ...copy(u), itemId: item.id, ...this.fresh() });
    }
    return stored;
  }

  async getItem(id: string) {
    const i = this.items.get(id);
    return i ? copy(i) : null;
  }

  async getItemBySku(sku: string) {
    for (const i of this.items.values()) if (i.sku === sku) return copy(i);
    return null;
  }

  async listItems(filter: ItemFilter): Promise<ItemPage> {
    const rows = [...this.items.values()]
      .filter((i) => filter.status === undefined || i.status === filter.status)
      .filter((i) => filter.categoryId === undefined || i.categoryId === filter.categoryId)
      .filter((i) => filter.after === undefined || i.sku > filter.after)
      .sort(byKey((i) => i.sku));
    const items = rows.slice(0, filter.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > filter.limit && last ? last.sku : null };
  }

  async updateItem(item: Item, expectedVersion: number) {
    const current = this.requireVersion(this.items, item.id, "item", expectedVersion);
    this.checkItemReferences({ ...item, baseUom: current.baseUom });
    return this.store(this.items, {
      ...current,
      description: item.description,
      categoryId: item.categoryId,
      status: item.status,
      isLotTracked: item.isLotTracked,
      isSerialTracked: item.isSerialTracked,
      hasExpiry: item.hasExpiry,
      shelfLifeDays: item.shelfLifeDays,
      ...this.touched(item.updatedBy, current.version),
    });
  }

  // ---- item units

  async listItemUoms(itemId: string) {
    return [...this.itemUoms.values()]
      .filter((u) => u.itemId === itemId)
      .sort(byKey((u) => u.uom.code))
      .map(copy);
  }

  async addItemUom(u: ItemUom) {
    if (!this.items.has(u.itemId)) throw new RuleViolationError("the item does not exist");
    if (!this.uoms.has(u.uom.id))
      throw new RuleViolationError("the unit of measure does not exist");
    if ([...this.itemUoms.values()].some((x) => x.itemId === u.itemId && x.uom.id === u.uom.id)) {
      throw new ConflictError("this unit of measure is already defined for the item");
    }
    return this.store(this.itemUoms, { ...copy(u), ...this.fresh() });
  }

  async updateItemUom(u: ItemUom, expectedVersion: number) {
    const current = this.requireVersion(this.itemUoms, u.id, "item unit", expectedVersion);
    return this.store(this.itemUoms, {
      ...current,
      qtyInBase: u.qtyInBase,
      length: u.length,
      width: u.width,
      height: u.height,
      weight: u.weight,
      ...this.touched(u.updatedBy, current.version),
    });
  }

  // ---- barcodes

  async addBarcode(b: ItemBarcode) {
    const unit = this.itemUoms.get(b.itemUomId);
    if (!this.items.has(b.itemId)) throw new RuleViolationError("the item does not exist");
    if (!unit || unit.itemId !== b.itemId) {
      throw new RuleViolationError("the item unit does not exist for this item");
    }
    if ([...this.barcodes.values()].some((x) => x.barcode === b.barcode)) {
      throw new ConflictError("this barcode already exists");
    }
    return this.store(this.barcodes, { ...copy(b), createdAt: new Date() });
  }

  async listBarcodes(itemId: string) {
    return [...this.barcodes.values()]
      .filter((b) => b.itemId === itemId)
      .sort(byKey((b) => b.barcode))
      .map(copy);
  }

  async deleteBarcode(id: string) {
    if (!this.barcodes.delete(id)) throw new NotFoundError("barcode");
  }

  async resolveBarcode(barcode: string): Promise<ResolvedBarcode | null> {
    for (const b of this.barcodes.values()) {
      if (b.barcode !== barcode) continue;
      const item = this.items.get(b.itemId);
      const itemUom = this.itemUoms.get(b.itemUomId);
      if (!item || !itemUom) return null;
      return { barcode: copy(b), item: copy(item), itemUom: copy(itemUom) };
    }
    return null;
  }

  // ---- suppliers

  async insertSupplier(s: Supplier) {
    if ([...this.suppliers.values()].some((x) => lower(x.code) === lower(s.code))) {
      throw new ConflictError("a supplier with this code already exists");
    }
    return this.store(this.suppliers, { ...copy(s), ...this.fresh() });
  }

  async getSupplier(id: string) {
    const s = this.suppliers.get(id);
    return s ? copy(s) : null;
  }

  async getSupplierByCode(code: string) {
    for (const s of this.suppliers.values()) if (s.code === code) return copy(s);
    return null;
  }

  async listSuppliers(f: SupplierFilter): Promise<SupplierPage> {
    const rows = [...this.suppliers.values()]
      .filter((s) => f.status === undefined || s.status === f.status)
      .filter((s) => f.after === undefined || s.code > f.after)
      .sort(byKey((s) => s.code));
    const items = rows.slice(0, f.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.code : null };
  }

  async updateSupplier(s: Supplier, expectedVersion: number) {
    const current = this.requireVersion(this.suppliers, s.id, "supplier", expectedVersion);
    return this.store(this.suppliers, {
      ...current,
      name: s.name,
      status: s.status,
      leadTimeDays: s.leadTimeDays,
      ...this.touched(s.updatedBy, current.version),
    });
  }

  async upsertItemSupplier(link: ItemSupplier) {
    if (!this.items.has(link.itemId)) throw new RuleViolationError("the item does not exist");
    if (!this.suppliers.has(link.supplierId))
      throw new RuleViolationError("the supplier does not exist");
    const existing = [...this.itemSuppliers.values()].find(
      (l) => l.itemId === link.itemId && l.supplierId === link.supplierId,
    );
    if (link.isPrimary) {
      for (const other of this.itemSuppliers.values()) {
        if (
          other.itemId === link.itemId &&
          other.isPrimary &&
          other.supplierId !== link.supplierId
        ) {
          this.itemSuppliers.set(other.id, {
            ...other,
            isPrimary: false,
            ...this.touched(link.updatedBy, other.version),
          });
        }
      }
    }
    if (existing) {
      return this.store(this.itemSuppliers, {
        ...existing,
        supplierSku: link.supplierSku,
        isPrimary: link.isPrimary,
        ...this.touched(link.updatedBy, existing.version),
      });
    }
    return this.store(this.itemSuppliers, { ...copy(link), ...this.fresh() });
  }

  async listItemSuppliers(itemId: string): Promise<ItemSupplierLink[]> {
    const links: ItemSupplierLink[] = [];
    for (const l of this.itemSuppliers.values()) {
      const supplier = this.suppliers.get(l.supplierId);
      if (l.itemId === itemId && supplier) {
        links.push({
          ...copy(l),
          supplier: {
            id: supplier.id,
            code: supplier.code,
            name: supplier.name,
            status: supplier.status,
          },
        });
      }
    }
    return links.sort(
      (a, b) =>
        Number(b.isPrimary) - Number(a.isPrimary) ||
        byKey((x: ItemSupplierLink) => x.supplier.code)(a, b),
    );
  }

  async removeItemSupplier(itemId: string, supplierId: string) {
    const link = [...this.itemSuppliers.values()].find(
      (l) => l.itemId === itemId && l.supplierId === supplierId,
    );
    if (!link) throw new NotFoundError("supplier link");
    this.itemSuppliers.delete(link.id);
  }

  // ---- customers

  async insertCustomer(c: Customer) {
    if ([...this.customers.values()].some((x) => lower(x.code) === lower(c.code))) {
      throw new ConflictError("a customer with this code already exists");
    }
    return this.store(this.customers, { ...copy(c), ...this.fresh() });
  }

  async getCustomer(id: string) {
    const c = this.customers.get(id);
    return c ? copy(c) : null;
  }

  async getCustomerByCode(code: string) {
    for (const c of this.customers.values()) if (c.code === code) return copy(c);
    return null;
  }

  async listCustomers(f: CustomerFilter): Promise<CustomerPage> {
    const rows = [...this.customers.values()]
      .filter((c) => f.status === undefined || c.status === f.status)
      .filter((c) => f.after === undefined || c.code > f.after)
      .sort(byKey((c) => c.code));
    const items = rows.slice(0, f.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.code : null };
  }

  async updateCustomer(c: Customer, expectedVersion: number) {
    const current = this.requireVersion(this.customers, c.id, "customer", expectedVersion);
    return this.store(this.customers, {
      ...current,
      name: c.name,
      status: c.status,
      defaultCarrierService: c.defaultCarrierService,
      ...this.touched(c.updatedBy, current.version),
    });
  }

  async insertAddress(a: CustomerAddress) {
    if (!this.customers.has(a.customerId))
      throw new RuleViolationError("the customer does not exist");
    if (a.isDefault) this.demoteDefaults(a.customerId, a.type, a.id, a.updatedBy ?? a.createdBy);
    return this.store(this.addresses, { ...copy(a), ...this.fresh() });
  }

  async getAddress(id: string) {
    const a = this.addresses.get(id);
    return a ? copy(a) : null;
  }

  async listAddresses(customerId: string, type?: AddressType) {
    return [...this.addresses.values()]
      .filter((a) => a.customerId === customerId && (type === undefined || a.type === type))
      .sort(
        (a, b) =>
          (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
          Number(b.isDefault) - Number(a.isDefault),
      )
      .map(copy);
  }

  async updateAddress(a: CustomerAddress, expectedVersion: number) {
    const current = this.requireVersion(this.addresses, a.id, "address", expectedVersion);
    if (a.isDefault) this.demoteDefaults(current.customerId, current.type, current.id, a.updatedBy);
    return this.store(this.addresses, {
      ...current,
      lines: [...a.lines],
      city: a.city,
      region: a.region,
      postal: a.postal,
      country: a.country,
      isDefault: a.isDefault,
      ...this.touched(a.updatedBy, current.version),
    });
  }

  async removeAddress(customerId: string, addressId: string) {
    const a = this.addresses.get(addressId);
    if (!a || a.customerId !== customerId) throw new NotFoundError("address");
    this.addresses.delete(addressId);
  }

  /** Makes every other default address of this customer and type an ordinary one. */
  private demoteDefaults(
    customerId: string,
    type: AddressType,
    exceptId: string,
    by: string | null,
  ) {
    for (const other of this.addresses.values()) {
      if (
        other.customerId === customerId &&
        other.type === type &&
        other.isDefault &&
        other.id !== exceptId
      ) {
        this.addresses.set(other.id, {
          ...other,
          isDefault: false,
          ...this.touched(by, other.version),
        });
      }
    }
  }

  // ---- helpers

  private fresh() {
    const now = new Date();
    return { createdAt: now, updatedAt: now, version: 1 };
  }

  private touched(updatedBy: string | null, version: number) {
    return { updatedAt: new Date(), updatedBy, version: version + 1 };
  }

  private store<T extends { id: string }>(table: Map<string, T>, row: T): T {
    table.set(row.id, row);
    return copy(row);
  }

  private requireVersion<T extends { id: string; version: number }>(
    table: Map<string, T>,
    id: string,
    what: string,
    expectedVersion: number,
  ): T {
    const current = table.get(id);
    if (!current) throw new NotFoundError(what);
    if (current.version !== expectedVersion) {
      throw new ConflictError(
        `the ${what} was changed by someone else (expected version ${expectedVersion}, found ${current.version})`,
      );
    }
    return current;
  }

  private checkItemReferences(item: Item) {
    if (!this.uoms.has(item.baseUom.id)) {
      throw new RuleViolationError("the base unit of measure does not exist");
    }
    if (item.categoryId !== null && !this.categories.has(item.categoryId)) {
      throw new RuleViolationError("the category does not exist");
    }
  }
}
