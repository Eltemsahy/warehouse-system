import type { Pool, PoolClient } from "pg";
import type {
  CatalogRepository,
  CustomerFilter,
  CustomerPage,
  ItemFilter,
  ItemPage,
  SupplierFilter,
  SupplierPage,
} from "../application/ports.js";
import {
  CatalogError,
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../domain/errors.js";
import type {
  Audited,
  BarcodeType,
  Item,
  ItemBarcode,
  ItemCategory,
  AddressType,
  Customer,
  CustomerAddress,
  CustomerStatus,
  ItemStatus,
  ItemSupplier,
  ItemSupplierLink,
  ItemUom,
  ResolvedBarcode,
  Supplier,
  SupplierStatus,
  Uom,
} from "../domain/model.js";

/** The only unique violation an address write can hit: the one-default-per-type index. */
const DEFAULT_RACE = "the customer's default address was changed at the same time, try again";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const CHECK_VIOLATION = "23514";

/** Turns a database constraint failure into the module's own error. Always throws. */
function translate(e: unknown, duplicate: string, reference: string): never {
  const code = (e as { code?: string }).code;
  if (code === UNIQUE_VIOLATION) throw new ConflictError(duplicate);
  if (code === FOREIGN_KEY_VIOLATION) throw new RuleViolationError(reference);
  if (code === CHECK_VIOLATION) throw new RuleViolationError("a value is out of range");
  throw e;
}

interface AuditRow {
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
  version: number;
}

const audit = (r: AuditRow): Audited => ({
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  version: r.version,
});

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error("expected the statement to return a row");
  return row;
}

const num = (v: string | null) => (v === null ? null : Number(v)); // numeric comes back as text

interface UomRow extends AuditRow {
  id: string;
  code: string;
  name: string;
}
const toUom = (r: UomRow): Uom => ({ id: r.id, code: r.code, name: r.name, ...audit(r) });

interface CategoryRow extends AuditRow {
  id: string;
  parent_id: string | null;
  code: string;
  name: string;
}
const toCategory = (r: CategoryRow): ItemCategory => ({
  id: r.id,
  parentId: r.parent_id,
  code: r.code,
  name: r.name,
  ...audit(r),
});

interface SupplierRow extends AuditRow {
  id: string;
  code: string;
  name: string;
  status: SupplierStatus;
  lead_time_days: number | null;
}
const toSupplier = (r: SupplierRow): Supplier => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status,
  leadTimeDays: r.lead_time_days,
  ...audit(r),
});

interface ItemSupplierRow extends AuditRow {
  id: string;
  item_id: string;
  supplier_id: string;
  supplier_sku: string | null;
  is_primary: boolean;
}
const toItemSupplier = (r: ItemSupplierRow): ItemSupplier => ({
  id: r.id,
  itemId: r.item_id,
  supplierId: r.supplier_id,
  supplierSku: r.supplier_sku,
  isPrimary: r.is_primary,
  ...audit(r),
});

interface ItemSupplierLinkRow extends ItemSupplierRow {
  supplier_code: string;
  supplier_name: string;
  supplier_status: SupplierStatus;
}

interface CustomerRow extends AuditRow {
  id: string;
  code: string;
  name: string;
  status: CustomerStatus;
  default_carrier_service: string | null;
}
const toCustomer = (r: CustomerRow): Customer => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status,
  defaultCarrierService: r.default_carrier_service,
  ...audit(r),
});

interface AddressRow extends AuditRow {
  id: string;
  customer_id: string;
  type: AddressType;
  lines: string[];
  city: string;
  region: string | null;
  postal: string | null;
  country: string;
  is_default: boolean;
}
const toAddress = (r: AddressRow): CustomerAddress => ({
  id: r.id,
  customerId: r.customer_id,
  type: r.type,
  lines: r.lines,
  city: r.city,
  region: r.region,
  postal: r.postal,
  country: r.country,
  isDefault: r.is_default,
  ...audit(r),
});

interface ItemRow extends AuditRow {
  id: string;
  sku: string;
  description: string;
  category_id: string | null;
  base_uom_id: string;
  base_uom_code: string;
  status: ItemStatus;
  is_lot_tracked: boolean;
  is_serial_tracked: boolean;
  has_expiry: boolean;
  shelf_life_days: number | null;
}
const toItem = (r: ItemRow): Item => ({
  id: r.id,
  sku: r.sku,
  description: r.description,
  categoryId: r.category_id,
  baseUom: { id: r.base_uom_id, code: r.base_uom_code },
  status: r.status,
  isLotTracked: r.is_lot_tracked,
  isSerialTracked: r.is_serial_tracked,
  hasExpiry: r.has_expiry,
  shelfLifeDays: r.shelf_life_days,
  ...audit(r),
});

interface ItemUomRow extends AuditRow {
  id: string;
  item_id: string;
  uom_id: string;
  uom_code: string;
  qty_in_base: number;
  length: string | null;
  width: string | null;
  height: string | null;
  weight: string | null;
}
const toItemUom = (r: ItemUomRow): ItemUom => ({
  id: r.id,
  itemId: r.item_id,
  uom: { id: r.uom_id, code: r.uom_code },
  qtyInBase: r.qty_in_base,
  length: num(r.length),
  width: num(r.width),
  height: num(r.height),
  weight: num(r.weight),
  ...audit(r),
});

interface BarcodeRow {
  id: string;
  item_id: string;
  item_uom_id: string;
  barcode: string;
  type: BarcodeType;
  created_at: Date;
  created_by: string | null;
}
const toBarcode = (r: BarcodeRow): ItemBarcode => ({
  id: r.id,
  itemId: r.item_id,
  itemUomId: r.item_uom_id,
  barcode: r.barcode,
  type: r.type,
  createdAt: r.created_at,
  createdBy: r.created_by,
});

const ITEM_SELECT = `
  SELECT i.*, u.code AS base_uom_code
    FROM catalog.item i
    JOIN catalog.uom u ON u.id = i.base_uom_id`;

const ITEM_UOM_SELECT = `
  SELECT iu.*, u.code AS uom_code
    FROM catalog.item_uom iu
    JOIN catalog.uom u ON u.id = iu.uom_id`;

export class PgCatalogRepository implements CatalogRepository {
  constructor(private pool: Pool) {}

  // ---- units of measure

  async listUoms(): Promise<Uom[]> {
    const { rows } = await this.pool.query<UomRow>(
      'SELECT * FROM catalog.uom ORDER BY code COLLATE "C"',
    );
    return rows.map(toUom);
  }

  async getUomByCode(code: string): Promise<Uom | null> {
    const { rows } = await this.pool.query<UomRow>(
      "SELECT * FROM catalog.uom WHERE lower(code) = lower($1)",
      [code],
    );
    return rows[0] ? toUom(rows[0]) : null;
  }

  async insertUom(u: Uom): Promise<Uom> {
    try {
      const { rows } = await this.pool.query<UomRow>(
        "INSERT INTO catalog.uom (id, code, name, created_by) VALUES ($1, $2, $3, $4) RETURNING *",
        [u.id, u.code, u.name, u.createdBy],
      );
      return toUom(first(rows));
    } catch (e) {
      return translate(e, "a unit of measure with this code already exists", "invalid unit");
    }
  }

  // ---- categories

  async insertCategory(c: ItemCategory): Promise<ItemCategory> {
    try {
      const { rows } = await this.pool.query<CategoryRow>(
        `INSERT INTO catalog.item_category (id, parent_id, code, name, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [c.id, c.parentId, c.code, c.name, c.createdBy],
      );
      return toCategory(first(rows));
    } catch (e) {
      return translate(
        e,
        "a category with this code already exists",
        "the parent category does not exist",
      );
    }
  }

  async getCategory(id: string): Promise<ItemCategory | null> {
    const { rows } = await this.pool.query<CategoryRow>(
      "SELECT * FROM catalog.item_category WHERE id = $1",
      [id],
    );
    return rows[0] ? toCategory(rows[0]) : null;
  }

  async getCategoryByCode(code: string): Promise<ItemCategory | null> {
    const { rows } = await this.pool.query<CategoryRow>(
      "SELECT * FROM catalog.item_category WHERE lower(code) = lower($1)",
      [code],
    );
    return rows[0] ? toCategory(rows[0]) : null;
  }

  async listCategories(): Promise<ItemCategory[]> {
    const { rows } = await this.pool.query<CategoryRow>(
      'SELECT * FROM catalog.item_category ORDER BY code COLLATE "C"',
    );
    return rows.map(toCategory);
  }

  async updateCategory(c: ItemCategory, expectedVersion: number): Promise<ItemCategory> {
    const { rows } = await this.pool.query<CategoryRow>(
      `UPDATE catalog.item_category
          SET name = $2, updated_by = $3, updated_at = now(), version = version + 1
        WHERE id = $1 AND version = $4
        RETURNING *`,
      [c.id, c.name, c.updatedBy, expectedVersion],
    );
    if (!rows[0])
      throw await this.staleOrMissing("catalog.item_category", c.id, "category", expectedVersion);
    return toCategory(rows[0]);
  }

  // ---- items

  async insertItem(item: Item, uoms: ItemUom[]): Promise<Item> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO catalog.item
           (id, sku, description, category_id, base_uom_id, status, is_lot_tracked,
            is_serial_tracked, has_expiry, shelf_life_days, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          item.id,
          item.sku,
          item.description,
          item.categoryId,
          item.baseUom.id,
          item.status,
          item.isLotTracked,
          item.isSerialTracked,
          item.hasExpiry,
          item.shelfLifeDays,
          item.createdBy,
        ],
      );
      for (const u of uoms) await this.insertItemUomWith(client, { ...u, itemId: item.id });
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      translate(
        e,
        "an item with this SKU already exists, or a unit is listed twice",
        "the base unit, category or a unit of measure does not exist",
      );
    } finally {
      client.release();
    }
    return this.mustGetItem(item.id);
  }

  async getItem(id: string): Promise<Item | null> {
    const { rows } = await this.pool.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [id]);
    return rows[0] ? toItem(rows[0]) : null;
  }

  async getItemBySku(sku: string): Promise<Item | null> {
    const { rows } = await this.pool.query<ItemRow>(`${ITEM_SELECT} WHERE i.sku = $1`, [sku]);
    return rows[0] ? toItem(rows[0]) : null;
  }

  async listItems(filter: ItemFilter): Promise<ItemPage> {
    const { rows } = await this.pool.query<ItemRow>(
      `${ITEM_SELECT}
        WHERE ($1::text IS NULL OR i.status = $1)
          AND ($2::uuid IS NULL OR i.category_id = $2)
          AND ($3::text IS NULL OR i.sku COLLATE "C" > $3)
        ORDER BY i.sku COLLATE "C"
        LIMIT $4`,
      [filter.status ?? null, filter.categoryId ?? null, filter.after ?? null, filter.limit + 1],
    );
    const items = rows.slice(0, filter.limit).map(toItem);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > filter.limit && last ? last.sku : null };
  }

  async updateItem(item: Item, expectedVersion: number): Promise<Item> {
    try {
      const upd = await this.pool.query(
        `UPDATE catalog.item
            SET description = $2, category_id = $3, status = $4, is_lot_tracked = $5,
                is_serial_tracked = $6, has_expiry = $7, shelf_life_days = $8,
                updated_by = $9, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $10`,
        [
          item.id,
          item.description,
          item.categoryId,
          item.status,
          item.isLotTracked,
          item.isSerialTracked,
          item.hasExpiry,
          item.shelfLifeDays,
          item.updatedBy,
          expectedVersion,
        ],
      );
      if (upd.rowCount === 0) {
        throw await this.staleOrMissing("catalog.item", item.id, "item", expectedVersion);
      }
    } catch (e) {
      if (e instanceof CatalogError) throw e;
      translate(e, "conflicting item", "the category does not exist");
    }
    return this.mustGetItem(item.id);
  }

  // ---- item units

  async listItemUoms(itemId: string): Promise<ItemUom[]> {
    const { rows } = await this.pool.query<ItemUomRow>(
      `${ITEM_UOM_SELECT} WHERE iu.item_id = $1 ORDER BY u.code COLLATE "C"`,
      [itemId],
    );
    return rows.map(toItemUom);
  }

  async addItemUom(u: ItemUom): Promise<ItemUom> {
    try {
      await this.insertItemUomWith(this.pool, u);
    } catch (e) {
      translate(
        e,
        "this unit of measure is already defined for the item",
        "the item or unit of measure does not exist",
      );
    }
    return this.mustGetItemUom(u.id);
  }

  async updateItemUom(u: ItemUom, expectedVersion: number): Promise<ItemUom> {
    try {
      const upd = await this.pool.query(
        `UPDATE catalog.item_uom
            SET qty_in_base = $2, length = $3, width = $4, height = $5, weight = $6,
                updated_by = $7, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $8`,
        [u.id, u.qtyInBase, u.length, u.width, u.height, u.weight, u.updatedBy, expectedVersion],
      );
      if (upd.rowCount === 0) {
        throw await this.staleOrMissing("catalog.item_uom", u.id, "item unit", expectedVersion);
      }
    } catch (e) {
      if (e instanceof CatalogError) throw e;
      translate(e, "conflicting item unit", "invalid item unit");
    }
    return this.mustGetItemUom(u.id);
  }

  // ---- barcodes

  async addBarcode(b: ItemBarcode): Promise<ItemBarcode> {
    try {
      const { rows } = await this.pool.query<BarcodeRow>(
        `INSERT INTO catalog.item_barcode (id, item_id, item_uom_id, barcode, type, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [b.id, b.itemId, b.itemUomId, b.barcode, b.type, b.createdBy],
      );
      return toBarcode(first(rows));
    } catch (e) {
      return translate(
        e,
        "this barcode already exists",
        "the item, or its unit, does not exist for this item",
      );
    }
  }

  async listBarcodes(itemId: string): Promise<ItemBarcode[]> {
    const { rows } = await this.pool.query<BarcodeRow>(
      'SELECT * FROM catalog.item_barcode WHERE item_id = $1 ORDER BY barcode COLLATE "C"',
      [itemId],
    );
    return rows.map(toBarcode);
  }

  async deleteBarcode(id: string): Promise<void> {
    const res = await this.pool.query("DELETE FROM catalog.item_barcode WHERE id = $1", [id]);
    if (res.rowCount === 0) throw new NotFoundError("barcode");
  }

  async resolveBarcode(barcode: string): Promise<ResolvedBarcode | null> {
    const { rows } = await this.pool.query<BarcodeRow>(
      "SELECT * FROM catalog.item_barcode WHERE barcode = $1",
      [barcode],
    );
    const row = rows[0];
    if (!row) return null;
    const [item, itemUom] = await Promise.all([
      this.getItem(row.item_id),
      this.mustGetItemUom(row.item_uom_id),
    ]);
    return item ? { barcode: toBarcode(row), item, itemUom } : null;
  }

  // ---- helpers

  private insertItemUomWith(db: Pick<Pool | PoolClient, "query">, u: ItemUom) {
    return db.query(
      `INSERT INTO catalog.item_uom
         (id, item_id, uom_id, qty_in_base, length, width, height, weight, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [u.id, u.itemId, u.uom.id, u.qtyInBase, u.length, u.width, u.height, u.weight, u.createdBy],
    );
  }

  // ---- suppliers

  async insertSupplier(s: Supplier): Promise<Supplier> {
    try {
      const { rows } = await this.pool.query<SupplierRow>(
        `INSERT INTO catalog.supplier (id, code, name, status, lead_time_days, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [s.id, s.code, s.name, s.status, s.leadTimeDays, s.createdBy],
      );
      return toSupplier(first(rows));
    } catch (e) {
      return translate(
        e,
        "a supplier with this code already exists",
        "a referenced row does not exist",
      );
    }
  }

  async getSupplier(id: string): Promise<Supplier | null> {
    const { rows } = await this.pool.query<SupplierRow>(
      "SELECT * FROM catalog.supplier WHERE id = $1",
      [id],
    );
    return rows[0] ? toSupplier(rows[0]) : null;
  }

  async getSupplierByCode(code: string): Promise<Supplier | null> {
    const { rows } = await this.pool.query<SupplierRow>(
      "SELECT * FROM catalog.supplier WHERE code = $1",
      [code],
    );
    return rows[0] ? toSupplier(rows[0]) : null;
  }

  async listSuppliers(f: SupplierFilter): Promise<SupplierPage> {
    const { rows } = await this.pool.query<SupplierRow>(
      `SELECT * FROM catalog.supplier
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR code COLLATE "C" > $2)
        ORDER BY code COLLATE "C"
        LIMIT $3`,
      [f.status ?? null, f.after ?? null, f.limit + 1],
    );
    const items = rows.slice(0, f.limit).map(toSupplier);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.code : null };
  }

  async updateSupplier(s: Supplier, expectedVersion: number): Promise<Supplier> {
    try {
      const { rows } = await this.pool.query<SupplierRow>(
        `UPDATE catalog.supplier
            SET name = $2, status = $3, lead_time_days = $4,
                updated_by = $5, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $6
          RETURNING *`,
        [s.id, s.name, s.status, s.leadTimeDays, s.updatedBy, expectedVersion],
      );
      if (rows[0]) return toSupplier(rows[0]);
    } catch (e) {
      translate(e, "a supplier with this code already exists", "a referenced row does not exist");
    }
    throw await this.staleOrMissing("catalog.supplier", s.id, "supplier", expectedVersion);
  }

  async upsertItemSupplier(l: ItemSupplier): Promise<ItemSupplier> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (l.isPrimary) {
        await client.query(
          `UPDATE catalog.item_supplier
              SET is_primary = false, updated_by = $3, updated_at = now(), version = version + 1
            WHERE item_id = $1 AND is_primary AND supplier_id <> $2`,
          [l.itemId, l.supplierId, l.updatedBy],
        );
      }
      const { rows } = await client.query<ItemSupplierRow>(
        `INSERT INTO catalog.item_supplier (id, item_id, supplier_id, supplier_sku, is_primary, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (item_id, supplier_id) DO UPDATE
            SET supplier_sku = EXCLUDED.supplier_sku,
                is_primary = EXCLUDED.is_primary,
                updated_by = $7,
                updated_at = now(),
                version = catalog.item_supplier.version + 1
         RETURNING *`,
        [l.id, l.itemId, l.supplierId, l.supplierSku, l.isPrimary, l.createdBy, l.updatedBy],
      );
      await client.query("COMMIT");
      return toItemSupplier(first(rows));
    } catch (e) {
      await client.query("ROLLBACK");
      // The pair itself is handled by ON CONFLICT, so a unique violation here can only be the
      // one-primary-per-item index: another request made a different supplier primary first.
      return translate(
        e,
        "the item's primary supplier was changed at the same time, try again",
        "the item or the supplier does not exist",
      );
    } finally {
      client.release();
    }
  }

  async listItemSuppliers(itemId: string): Promise<ItemSupplierLink[]> {
    const { rows } = await this.pool.query<ItemSupplierLinkRow>(
      `SELECT l.*, s.code AS supplier_code, s.name AS supplier_name, s.status AS supplier_status
         FROM catalog.item_supplier l
         JOIN catalog.supplier s ON s.id = l.supplier_id
        WHERE l.item_id = $1
        ORDER BY l.is_primary DESC, s.code COLLATE "C"`,
      [itemId],
    );
    return rows.map((r) => ({
      ...toItemSupplier(r),
      supplier: {
        id: r.supplier_id,
        code: r.supplier_code,
        name: r.supplier_name,
        status: r.supplier_status,
      },
    }));
  }

  async removeItemSupplier(itemId: string, supplierId: string): Promise<void> {
    const res = await this.pool.query(
      "DELETE FROM catalog.item_supplier WHERE item_id = $1 AND supplier_id = $2",
      [itemId, supplierId],
    );
    if ((res.rowCount ?? 0) === 0) throw new NotFoundError("supplier link");
  }

  // ---- customers

  async insertCustomer(c: Customer): Promise<Customer> {
    try {
      const { rows } = await this.pool.query<CustomerRow>(
        `INSERT INTO catalog.customer (id, code, name, status, default_carrier_service, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [c.id, c.code, c.name, c.status, c.defaultCarrierService, c.createdBy],
      );
      return toCustomer(first(rows));
    } catch (e) {
      return translate(
        e,
        "a customer with this code already exists",
        "a referenced row does not exist",
      );
    }
  }

  async getCustomer(id: string): Promise<Customer | null> {
    const { rows } = await this.pool.query<CustomerRow>(
      "SELECT * FROM catalog.customer WHERE id = $1",
      [id],
    );
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async getCustomerByCode(code: string): Promise<Customer | null> {
    const { rows } = await this.pool.query<CustomerRow>(
      "SELECT * FROM catalog.customer WHERE code = $1",
      [code],
    );
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async listCustomers(f: CustomerFilter): Promise<CustomerPage> {
    const { rows } = await this.pool.query<CustomerRow>(
      `SELECT * FROM catalog.customer
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR code COLLATE "C" > $2)
        ORDER BY code COLLATE "C"
        LIMIT $3`,
      [f.status ?? null, f.after ?? null, f.limit + 1],
    );
    const items = rows.slice(0, f.limit).map(toCustomer);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.code : null };
  }

  async updateCustomer(c: Customer, expectedVersion: number): Promise<Customer> {
    try {
      const { rows } = await this.pool.query<CustomerRow>(
        `UPDATE catalog.customer
            SET name = $2, status = $3, default_carrier_service = $4,
                updated_by = $5, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $6
          RETURNING *`,
        [c.id, c.name, c.status, c.defaultCarrierService, c.updatedBy, expectedVersion],
      );
      if (rows[0]) return toCustomer(rows[0]);
    } catch (e) {
      translate(e, "a customer with this code already exists", "a referenced row does not exist");
    }
    throw await this.staleOrMissing("catalog.customer", c.id, "customer", expectedVersion);
  }

  async insertAddress(a: CustomerAddress): Promise<CustomerAddress> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (a.isDefault) await this.demoteDefaults(client, a.customerId, a.type, a.id, a.createdBy);
      const { rows } = await client.query<AddressRow>(
        `INSERT INTO catalog.customer_address
           (id, customer_id, type, lines, city, region, postal, country, is_default, created_by)
         VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          a.id,
          a.customerId,
          a.type,
          a.lines,
          a.city,
          a.region,
          a.postal,
          a.country,
          a.isDefault,
          a.createdBy,
        ],
      );
      await client.query("COMMIT");
      return toAddress(first(rows));
    } catch (e) {
      await client.query("ROLLBACK");
      return translate(e, DEFAULT_RACE, "the customer does not exist");
    } finally {
      client.release();
    }
  }

  async getAddress(id: string): Promise<CustomerAddress | null> {
    const { rows } = await this.pool.query<AddressRow>(
      "SELECT * FROM catalog.customer_address WHERE id = $1",
      [id],
    );
    return rows[0] ? toAddress(rows[0]) : null;
  }

  async listAddresses(customerId: string, type?: AddressType): Promise<CustomerAddress[]> {
    const { rows } = await this.pool.query<AddressRow>(
      `SELECT * FROM catalog.customer_address
        WHERE customer_id = $1 AND ($2::text IS NULL OR type = $2)
        ORDER BY type, is_default DESC, created_at, id`,
      [customerId, type ?? null],
    );
    return rows.map(toAddress);
  }

  async updateAddress(a: CustomerAddress, expectedVersion: number): Promise<CustomerAddress> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      if (a.isDefault) await this.demoteDefaults(client, a.customerId, a.type, a.id, a.updatedBy);
      const { rows } = await client.query<AddressRow>(
        `UPDATE catalog.customer_address
            SET lines = $2::text[], city = $3, region = $4, postal = $5, country = $6, is_default = $7,
                updated_by = $8, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $9
          RETURNING *`,
        [
          a.id,
          a.lines,
          a.city,
          a.region,
          a.postal,
          a.country,
          a.isDefault,
          a.updatedBy,
          expectedVersion,
        ],
      );
      if (rows[0]) {
        await client.query("COMMIT");
        return toAddress(rows[0]);
      }
      await client.query("ROLLBACK"); // also undoes the demotion above
    } catch (e) {
      await client.query("ROLLBACK");
      translate(e, DEFAULT_RACE, "the customer does not exist");
    } finally {
      client.release();
    }
    throw await this.staleOrMissing("catalog.customer_address", a.id, "address", expectedVersion);
  }

  async removeAddress(customerId: string, addressId: string): Promise<void> {
    const res = await this.pool.query(
      "DELETE FROM catalog.customer_address WHERE id = $1 AND customer_id = $2",
      [addressId, customerId],
    );
    if ((res.rowCount ?? 0) === 0) throw new NotFoundError("address");
  }

  /** Makes every other default address of this customer and type an ordinary one. */
  private async demoteDefaults(
    client: PoolClient,
    customerId: string,
    type: AddressType,
    exceptId: string,
    by: string | null,
  ): Promise<void> {
    await client.query(
      `UPDATE catalog.customer_address
          SET is_default = false, updated_by = $4, updated_at = now(), version = version + 1
        WHERE customer_id = $1 AND type = $2 AND is_default AND id <> $3`,
      [customerId, type, exceptId, by],
    );
  }

  private async mustGetItem(id: string): Promise<Item> {
    const item = await this.getItem(id);
    if (!item) throw new Error("expected the item to exist");
    return item;
  }

  private async mustGetItemUom(id: string): Promise<ItemUom> {
    const { rows } = await this.pool.query<ItemUomRow>(`${ITEM_UOM_SELECT} WHERE iu.id = $1`, [id]);
    return toItemUom(first(rows));
  }

  /** An update matched no row: either it does not exist or someone else changed it first. */
  private async staleOrMissing(
    table: string,
    id: string,
    what: string,
    expectedVersion: number,
  ): Promise<CatalogError> {
    const { rows } = await this.pool.query<{ version: number }>(
      `SELECT version FROM ${table} WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) return new NotFoundError(what);
    return new ConflictError(
      `the ${what} was changed by someone else (expected version ${expectedVersion}, found ${row.version})`,
    );
  }
}
