import type { ItemUnit, MasterData } from "../application/ports.js";

/** The parts of the other modules this needs, described structurally so no module is imported. */
export interface WarehouseDirectory {
  getWarehouse(warehouseId: string): Promise<{ isActive: boolean } | null>;
}
export interface SupplierDirectory {
  /** Exact, case-sensitive code match (ADR 0004). */
  getSupplier(code: string): Promise<{ isActive: boolean } | null>;
}
export interface ItemDirectory {
  /** Exact, case-sensitive SKU match (ADR 0004). */
  getItem(sku: string): Promise<{ isActive: boolean; baseUom: string } | null>;
  getItemUnits(sku: string): Promise<ItemUnit[] | null>;
}

/** Answers the inbound module's master-data questions from the locations and catalog public queries. */
export class MasterDataDirectory implements MasterData {
  constructor(
    private warehouses: WarehouseDirectory,
    private suppliers: SupplierDirectory,
    private items: ItemDirectory,
  ) {}

  warehouse(warehouseId: string) {
    return this.warehouses.getWarehouse(warehouseId);
  }

  supplier(code: string) {
    return this.suppliers.getSupplier(code);
  }

  async item(sku: string) {
    const [item, units] = await Promise.all([
      this.items.getItem(sku),
      this.items.getItemUnits(sku),
    ]);
    return item && units ? { isActive: item.isActive, baseUom: item.baseUom, units } : null;
  }
}
