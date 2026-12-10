import type {
  InboundOrder,
  InboundOrderLine,
  InboundOrderWithLines,
  OrderStatus,
  OrderType,
} from "../domain/model.js";

export interface OrderFilter {
  warehouseId: string;
  status?: OrderStatus;
  type?: OrderType;
  supplierCode?: string;
  /** Keyset pagination: only orders whose number sorts after this one. */
  after?: string;
  limit: number;
}

export interface OrderPage {
  /** Headers only, in order-number order. */
  items: InboundOrder[];
  /** Pass as `after` to get the next page; null on the last page. */
  nextAfter: string | null;
}

/** What a line change is allowed to touch. The SKU never changes. */
export interface LineChange {
  uom: string;
  expectedQty: number;
  expectedBaseQty: number;
  updatedBy: string | null;
}

/**
 * Persistence for the inbound module. The order and its lines change together: every method
 * that changes either takes the order's version, bumps it, and returns the whole order. A stale
 * version is a ConflictError; an unknown order is a NotFoundError.
 */
export interface InboundRepository {
  /** "IB-" and eight digits, from a sequence. Numbers are never reused, but may have gaps. */
  nextOrderNumber(): Promise<string>;

  /** ConflictError when an open order in the warehouse already has this type and external reference. */
  insertOrder(order: InboundOrder, lines: InboundOrderLine[]): Promise<InboundOrderWithLines>;
  /** Exact match on the number within the warehouse. */
  getOrder(warehouseId: string, number: string): Promise<InboundOrderWithLines | null>;
  listOrders(filter: OrderFilter): Promise<OrderPage>;

  /**
   * Stores the expected date, the external reference and the status (nothing else of the order
   * changes, whatever else the object carries). Cancelling an order also
   * cancels its lines that are not yet received, in the same step.
   */
  updateOrder(order: InboundOrder, expectedVersion: number): Promise<InboundOrderWithLines>;

  /** The repository gives the line the next free line number; the `lineNo` passed in is ignored. */
  addLine(
    orderId: string,
    line: InboundOrderLine,
    expectedVersion: number,
    by: string | null,
  ): Promise<InboundOrderWithLines>;
  /** NotFoundError when the order has no such line. */
  updateLine(
    orderId: string,
    lineNo: number,
    change: LineChange,
    expectedVersion: number,
  ): Promise<InboundOrderWithLines>;
  /** NotFoundError when the order has no such line. */
  removeLine(
    orderId: string,
    lineNo: number,
    expectedVersion: number,
    by: string | null,
  ): Promise<InboundOrderWithLines>;
}

/** One unit an item can be handled in. */
export interface ItemUnit {
  uom: string;
  qtyInBase: number;
}

/** What the inbound module needs to know about master data (implemented in the composition root). */
export interface MasterData {
  warehouse(warehouseId: string): Promise<{ isActive: boolean } | null>;
  supplier(code: string): Promise<{ isActive: boolean } | null>;
  /** Null for an unknown SKU. */
  item(sku: string): Promise<{ isActive: boolean; baseUom: string; units: ItemUnit[] } | null>;
}
