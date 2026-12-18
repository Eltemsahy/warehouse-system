export interface Audited {
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
  version: number;
}

export const ORDER_STATUSES = [
  "OPEN",
  "ON_HOLD",
  "ALLOCATED",
  "BACKORDERED",
  "PICKING",
  "PICKED",
  "PACKED",
  "SHIPPED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderAddress {
  lines: string[];
  city: string;
  region: string | null;
  postal: string | null;
  country: string;
}

export interface OutboundOrder extends Audited {
  id: string;
  warehouseId: string;
  number: string;
  customerCode: string;
  externalRef: string | null;
  status: OrderStatus;
  statusBeforeHold: OrderStatus | null;
  shipTo: OrderAddress;
  billTo: OrderAddress | null;
  requiredShipDate: string | null;
}

export interface OutboundOrderLine {
  id: string;
  orderId: string;
  lineNo: number;
  sku: string;
  uom: string;
  orderedQty: number;
  orderedBaseQty: number;
  pickedBaseQty: number;
  createdAt: Date;
  createdBy: string | null;
}

export interface OutboundShipment {
  id: string;
  orderId: string;
  carrier: string;
  tracking: string | null;
  shippedAt: Date;
  shippedBy: string | null;
}

export interface OutboundCartonType extends Audited {
  code: string;
  name: string;
  isActive: boolean;
}

export interface OutboundPackCartonLine {
  orderLineId: string;
  lineNo: number;
  sku: string;
  baseQuantity: number;
}

export interface OutboundPackCarton {
  id: string;
  sessionId: string;
  cartonTypeCode: string;
  cartonTypeName: string;
  createdAt: Date;
  createdBy: string | null;
  lines: OutboundPackCartonLine[];
}

export interface OutboundPackingSession {
  id: string;
  orderId: string;
  status: "OPEN" | "CLOSED";
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  version: number;
  cartons: OutboundPackCarton[];
}

export interface OrderStatusChange {
  id: string;
  orderId: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  reason: string | null;
  changedAt: Date;
  changedBy: string | null;
}

export interface OrderHold {
  id: string;
  orderId: string;
  reason: string;
  createdAt: Date;
  createdBy: string | null;
  releasedAt: Date | null;
  releasedBy: string | null;
}

export interface OrderAllocation {
  reservationId: string;
  lineId: string;
  lineNo: number;
  sku: string;
  locationId: string;
  quantity: number;
  expiresAt: Date | null;
}

export const PICK_WAVE_NUMBER_PATTERN = /^WV-[0-9]{8,}$/;

export interface PickWave {
  id: string;
  number: string;
  warehouseId: string;
  status: "RELEASED" | "COMPLETED";
  createdAt: Date;
  createdBy: string | null;
}

export interface PickWaveOrder {
  id: string;
  number: string;
  customerCode: string;
  requiredShipDate: string | null;
}

export interface PickTask {
  id: string;
  waveId: string;
  orderId: string;
  orderNumber: string;
  orderLineId: string;
  lineNo: number;
  reservationId: string;
  sku: string;
  locationId: string;
  quantity: number;
  pickedQuantity: number;
  status: "OPEN" | "COMPLETE";
  version: number;
  issuePosted: boolean;
}

export interface PickTaskConfirmationContext {
  wave: PickWave;
  task: PickTask;
  order: OutboundOrderDetails;
}

export interface PickWaveDetails extends PickWave {
  orders: PickWaveOrder[];
  pickList: PickTask[];
}

export type OutboundOrderDetails = OutboundOrder & {
  lines: OutboundOrderLine[];
  statusHistory: OrderStatusChange[];
  holds: OrderHold[];
  allocations: OrderAllocation[];
  packingSession: OutboundPackingSession | null;
  shipment: OutboundShipment | null;
};

export const ORDER_NUMBER_PATTERN = /^OB-[0-9]{8,}$/;
export const CODE_PATTERN = /^[A-Za-z0-9._/-]{1,64}$/;
export const MAX_LINES = 1000;
export const MAX_LINE_QTY = 1_000_000;
export const MAX_BASE_QTY = 2_000_000_000;
export const MAX_CARTONS = 100;
