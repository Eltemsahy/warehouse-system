import type { CatalogRepository } from "./ports.js";

/** What other modules may know about an item. */
export interface CatalogItemView {
  id: string;
  sku: string;
  description: string;
  /** Code of the base unit of measure: stock is counted in whole numbers of it. */
  baseUom: string;
  isActive: boolean;
  isLotTracked: boolean;
  isSerialTracked: boolean;
  hasExpiry: boolean;
  shelfLifeDays: number | null;
}

/** What other modules may know about a scanned barcode. */
export interface ScannedBarcodeView {
  barcode: string;
  /** The unit the barcode identifies, and how many base units one scan stands for. */
  uom: string;
  qtyInBase: number;
  item: CatalogItemView;
}

/** What other modules may know about a supplier (inbound orders carry its code). */
export interface CatalogSupplierView {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  /** Whole days from ordering to receiving, when known. */
  leadTimeDays: number | null;
}

/** What other modules may know about a customer (sales orders carry its code). */
export interface CatalogCustomerView {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  defaultCarrierService: string | null;
}

/** A customer's address, as copied onto an order. */
export interface CatalogAddressView {
  id: string;
  type: "SHIP" | "BILL";
  lines: string[];
  city: string;
  region: string | null;
  postal: string | null;
  country: string;
}

/** One unit of measure an item can be handled in, and how many base units it holds. */
export interface CatalogItemUnitView {
  /** Unit of measure code, for example "CS". */
  uom: string;
  qtyInBase: number;
}

/** The module's public, read-only queries (Implementation Plan P1-4, used by P1-5). */
export class CatalogQueries {
  constructor(private repo: CatalogRepository) {}

  /** Exact, case-sensitive SKU match (ADR 0004). */
  async getItem(sku: string): Promise<CatalogItemView | null> {
    const item = await this.repo.getItemBySku(sku);
    return item ? toView(item) : null;
  }

  /** The units the item can be handled in (its base unit has qtyInBase 1), or null for an unknown SKU. */
  async getItemUnits(sku: string): Promise<CatalogItemUnitView[] | null> {
    const item = await this.repo.getItemBySku(sku);
    if (!item) return null;
    return (await this.repo.listItemUoms(item.id)).map((u) => ({
      uom: u.uom.code,
      qtyInBase: u.qtyInBase,
    }));
  }

  /** True when the SKU exists and the item is active. */
  async exists(sku: string): Promise<boolean> {
    return (await this.repo.getItemBySku(sku))?.status === "ACTIVE";
  }

  /** Exact, case-sensitive supplier code match (ADR 0004). */
  async getSupplier(code: string): Promise<CatalogSupplierView | null> {
    const s = await this.repo.getSupplierByCode(code);
    return s
      ? {
          id: s.id,
          code: s.code,
          name: s.name,
          isActive: s.status === "ACTIVE",
          leadTimeDays: s.leadTimeDays,
        }
      : null;
  }

  /** True when the supplier exists and is active: the test for taking a new order. */
  async supplierExists(code: string): Promise<boolean> {
    return (await this.repo.getSupplierByCode(code))?.status === "ACTIVE";
  }

  /** Exact, case-sensitive customer code match (ADR 0004). */
  async getCustomer(code: string): Promise<CatalogCustomerView | null> {
    const c = await this.repo.getCustomerByCode(code);
    return c
      ? {
          id: c.id,
          code: c.code,
          name: c.name,
          isActive: c.status === "ACTIVE",
          defaultCarrierService: c.defaultCarrierService,
        }
      : null;
  }

  /** True when the customer exists and is active: the test for taking a new order. */
  async customerExists(code: string): Promise<boolean> {
    return (await this.repo.getCustomerByCode(code))?.status === "ACTIVE";
  }

  /** The customer's default address of this type, or null when there is none. */
  async getDefaultAddress(code: string, type: "SHIP" | "BILL"): Promise<CatalogAddressView | null> {
    const customer = await this.repo.getCustomerByCode(code);
    if (!customer) return null;
    const a = (await this.repo.listAddresses(customer.id, type)).find((x) => x.isDefault);
    return a
      ? {
          id: a.id,
          type: a.type,
          lines: a.lines,
          city: a.city,
          region: a.region,
          postal: a.postal,
          country: a.country,
        }
      : null;
  }

  async resolveBarcode(barcode: string): Promise<ScannedBarcodeView | null> {
    const found = await this.repo.resolveBarcode(barcode);
    return found
      ? {
          barcode: found.barcode.barcode,
          uom: found.itemUom.uom.code,
          qtyInBase: found.itemUom.qtyInBase,
          item: toView(found.item),
        }
      : null;
  }
}

function toView(
  item: Awaited<ReturnType<CatalogRepository["getItemBySku"]>> & object,
): CatalogItemView {
  return {
    id: item.id,
    sku: item.sku,
    description: item.description,
    baseUom: item.baseUom.code,
    isActive: item.status === "ACTIVE",
    isLotTracked: item.isLotTracked,
    isSerialTracked: item.isSerialTracked,
    hasExpiry: item.hasExpiry,
    shelfLifeDays: item.shelfLifeDays,
  };
}
