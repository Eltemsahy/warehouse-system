import type {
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

export interface ItemFilter {
  status?: ItemStatus;
  categoryId?: string;
  /** Keyset pagination: only items whose SKU sorts after this one. */
  after?: string;
  limit: number;
}

export interface ItemPage {
  items: Item[];
  /** Pass as `after` to get the next page; null on the last page. */
  nextAfter: string | null;
}

export interface CustomerFilter {
  status?: CustomerStatus;
  /** Keyset pagination: only customers whose code sorts after this one. */
  after?: string;
  limit: number;
}

export interface CustomerPage {
  items: Customer[];
  /** Pass as `after` to get the next page; null on the last page. */
  nextAfter: string | null;
}

export interface SupplierFilter {
  status?: SupplierStatus;
  /** Keyset pagination: only suppliers whose code sorts after this one. */
  after?: string;
  limit: number;
}

export interface SupplierPage {
  items: Supplier[];
  /** Pass as `after` to get the next page; null on the last page. */
  nextAfter: string | null;
}

/**
 * Persistence for the catalog module. Every adapter must pass
 * tests/contract/catalog-repository.contract.ts. Errors every adapter throws:
 * - the insert and add methods: ConflictError for a duplicate code or SKU (compared case-insensitively) or a
 *   unit already defined for the item; RuleViolationError when something referenced is
 *   missing (parent category, base unit, item, unit of measure).
 * - the update methods: NotFoundError when the row is missing, ConflictError when `expectedVersion` is
 *   stale. Updates never change a code, a SKU, a base unit, or what an item unit belongs to.
 */
export interface CatalogRepository {
  listUoms(): Promise<Uom[]>;
  /** Case-insensitive. */
  getUomByCode(code: string): Promise<Uom | null>;
  insertUom(u: Uom): Promise<Uom>;

  insertCategory(c: ItemCategory): Promise<ItemCategory>;
  getCategory(id: string): Promise<ItemCategory | null>;
  /** Case-insensitive. */
  getCategoryByCode(code: string): Promise<ItemCategory | null>;
  listCategories(): Promise<ItemCategory[]>;
  /** Only the name can change. */
  updateCategory(c: ItemCategory, expectedVersion: number): Promise<ItemCategory>;

  /** Stores the item and its units in one step (the caller includes the base unit). */
  insertItem(item: Item, uoms: ItemUom[]): Promise<Item>;
  getItem(id: string): Promise<Item | null>;
  /** Exact, case-sensitive match on the SKU (ADR 0004). */
  getItemBySku(sku: string): Promise<Item | null>;
  listItems(filter: ItemFilter): Promise<ItemPage>;
  updateItem(item: Item, expectedVersion: number): Promise<Item>;

  /** Ordered by unit code. */
  listItemUoms(itemId: string): Promise<ItemUom[]>;
  addItemUom(u: ItemUom): Promise<ItemUom>;
  updateItemUom(u: ItemUom, expectedVersion: number): Promise<ItemUom>;

  /**
   * ConflictError for a barcode that already exists; RuleViolationError when the item or its
   * unit does not exist, or the unit belongs to another item.
   */
  addBarcode(b: ItemBarcode): Promise<ItemBarcode>;
  /** Ordered by barcode. */
  listBarcodes(itemId: string): Promise<ItemBarcode[]>;
  /** NotFoundError when it does not exist. */
  deleteBarcode(id: string): Promise<void>;
  /** Exact, case-sensitive match. Returns null for an unknown barcode. */
  resolveBarcode(barcode: string): Promise<ResolvedBarcode | null>;

  insertSupplier(s: Supplier): Promise<Supplier>;
  getSupplier(id: string): Promise<Supplier | null>;
  /** Exact, case-sensitive match on the code (ADR 0004). */
  getSupplierByCode(code: string): Promise<Supplier | null>;
  /** Ordered by code. */
  listSuppliers(filter: SupplierFilter): Promise<SupplierPage>;
  /** Only the name, the status and the lead time can change. */
  updateSupplier(s: Supplier, expectedVersion: number): Promise<Supplier>;

  /**
   * Creates the link, or replaces its supplier SKU and primary flag when the pair is already
   * linked (the id, creator and creation time of an existing link are kept). Making a link
   * primary makes the item's previous primary link an ordinary one, in the same step.
   * RuleViolationError when the item or the supplier does not exist; ConflictError when another
   * request made a different supplier primary at the same moment.
   */
  upsertItemSupplier(link: ItemSupplier): Promise<ItemSupplier>;
  /** Primary first, then by supplier code. */
  listItemSuppliers(itemId: string): Promise<ItemSupplierLink[]>;
  /** NotFoundError when the pair is not linked. */
  removeItemSupplier(itemId: string, supplierId: string): Promise<void>;

  insertCustomer(c: Customer): Promise<Customer>;
  getCustomer(id: string): Promise<Customer | null>;
  /** Exact, case-sensitive match on the code (ADR 0004). */
  getCustomerByCode(code: string): Promise<Customer | null>;
  /** Ordered by code. */
  listCustomers(filter: CustomerFilter): Promise<CustomerPage>;
  /** Only the name, the status and the default carrier service can change. */
  updateCustomer(c: Customer, expectedVersion: number): Promise<Customer>;

  /**
   * Stores an address. A default address makes the customer's previous default of the same type
   * an ordinary one, in the same step. RuleViolationError when the customer does not exist;
   * ConflictError when another request made a different address the default at the same moment.
   */
  insertAddress(a: CustomerAddress): Promise<CustomerAddress>;
  getAddress(id: string): Promise<CustomerAddress | null>;
  /** Ship-to before bill-to, the default first, then in the order they were added. */
  listAddresses(customerId: string, type?: AddressType): Promise<CustomerAddress[]>;
  /**
   * Replaces lines, city, region, postal, country and the default flag (the type and the owner
   * never change), with the same default handling as `insertAddress`.
   */
  updateAddress(a: CustomerAddress, expectedVersion: number): Promise<CustomerAddress>;
  /** NotFoundError when the customer has no such address. */
  removeAddress(customerId: string, addressId: string): Promise<void>;
}
