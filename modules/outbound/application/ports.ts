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
  withAllocationLock<T>(orderId: string, work: () => Promise<T>): Promise<T>;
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
  changeFulfillmentStatus(
    orderId: string,
    expectedVersion: number,
    status: "ALLOCATED" | "BACKORDERED",
    by: string | null,
  ): Promise<OutboundOrderDetails>;
}

export interface OutboundStockLocation {
  locationId: string;
  available: number;
}

export interface OutboundStockReservation {
  id: string;
  locationId: string;
  quantity: number;
  expiresAt: Date | null;
}

export interface OutboundStock {
  availabilityForSku(warehouseId: string, sku: string): Promise<OutboundStockLocation[]>;
  activeReservationsForOrderLine(
    warehouseId: string,
    orderLineId: string,
  ): Promise<OutboundStockReservation[]>;
  reserve(input: {
    reservationKey: string;
    warehouseId: string;
    sku: string;
    locationId: string;
    quantity: number;
    orderLineId: string;
    createdBy: string | null;
  }): Promise<OutboundStockReservation | null>;
  release(reservationId: string, by: string | null): Promise<void>;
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
