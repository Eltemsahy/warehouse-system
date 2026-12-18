import type {
  OrderHold,
  OrderStatus,
  OutboundOrder,
  OutboundOrderDetails,
  OutboundOrderLine,
} from "../domain/model.js";

export interface OrderFilter {
  warehouseId: string;
  status?: OrderStatus;
  customerCode?: string;
  after?: string;
  limit: number;
}

export interface OrderPage {
  items: OutboundOrder[];
  nextAfter: string | null;
}

export interface OutboundRepository {
  nextOrderNumber(): Promise<string>;
  insertOrder(order: OutboundOrder, lines: OutboundOrderLine[]): Promise<OutboundOrderDetails>;
  getOrder(warehouseId: string, number: string): Promise<OutboundOrderDetails | null>;
  listOrders(filter: OrderFilter): Promise<OrderPage>;
  addHold(orderId: string, hold: OrderHold, expectedVersion: number): Promise<OutboundOrderDetails>;
  releaseHold(
    orderId: string,
    holdId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails>;
  cancelOrder(
    orderId: string,
    expectedVersion: number,
    by: string | null,
  ): Promise<OutboundOrderDetails>;
}

export interface ItemUnit {
  uom: string;
  qtyInBase: number;
}

export interface OutboundMasterData {
  warehouse(warehouseId: string): Promise<{ isActive: boolean } | null>;
  customer(code: string): Promise<{ isActive: boolean } | null>;
  item(sku: string): Promise<{ isActive: boolean; baseUom: string; units: ItemUnit[] } | null>;
}
