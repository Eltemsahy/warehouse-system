export interface Audited {
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
  /** Optimistic-lock counter; the repository bumps it on every change. */
  version: number;
}

// ---- order

export const ORDER_TYPES = ["PO", "TRANSFER", "RETURN"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/** What the API accepts. A RETURN is created by the returns flow (P2-6), not by hand (ADR 0009). */
export const CREATABLE_TYPES = ["PO", "TRANSFER"] as const;
export type CreatableType = (typeof CREATABLE_TYPES)[number];

/** Expected, Arriving, Receiving, Received, Putaway Complete, plus Cancelled (App Flow, section 5). */
export const ORDER_STATUSES = [
  "EXPECTED",
  "ARRIVING",
  "RECEIVING",
  "RECEIVED",
  "PUTAWAY_COMPLETE",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The only moves between statuses. Arriving can be skipped when no ASN announces the goods. */
const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  EXPECTED: ["ARRIVING", "RECEIVING", "CANCELLED"],
  ARRIVING: ["RECEIVING", "CANCELLED"],
  RECEIVING: ["RECEIVED"],
  RECEIVED: ["PUTAWAY_COMPLETE"],
  PUTAWAY_COMPLETE: [],
  CANCELLED: [],
};

export const canTransition = (from: OrderStatus, to: OrderStatus): boolean =>
  NEXT[from].includes(to);

/** Lines can be added, changed or removed only while the order is still only expected. */
export const linesEditable = (status: OrderStatus): boolean => status === "EXPECTED";

/** The expected date and the external reference can change until the goods are all in. */
export const headerEditable = (status: OrderStatus): boolean =>
  status === "EXPECTED" || status === "ARRIVING" || status === "RECEIVING";

export interface InboundOrder extends Audited {
  id: string;
  /** Soft reference to locations.warehouse. */
  warehouseId: string;
  /** Assigned by the system, "IB-" and at least eight digits. Never changes. */
  number: string;
  type: OrderType;
  /** Soft reference to catalog.supplier. Present for a PO, absent otherwise. Never changes. */
  supplierCode: string | null;
  status: OrderStatus;
  /** A calendar date, "YYYY-MM-DD", or null when not known. */
  expectedDate: string | null;
  /** The caller's own reference (an ERP purchase order number). */
  externalRef: string | null;
}

// ---- lines

export const LINE_STATUSES = ["OPEN", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

/** A line is never bigger than this, in its own unit or in base units. */
export const MAX_LINE_QTY = 1_000_000;
export const MAX_BASE_QTY = 2_000_000_000;
export const MAX_LINES = 1000;

export interface InboundOrderLine {
  id: string;
  orderId: string;
  /** 1, 2, 3... within the order. Stays when another line is removed. */
  lineNo: number;
  /** Soft reference to catalog.item. Never changes. */
  sku: string;
  /** The unit of measure the quantity is in. */
  uom: string;
  expectedQty: number;
  /** The same quantity in base units, worked out when the line was saved (ADR 0009). */
  expectedBaseQty: number;
  status: LineStatus;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}

export type InboundOrderWithLines = InboundOrder & { lines: InboundOrderLine[] };

// ---- formats

export const ORDER_NUMBER_PATTERN = /^IB-[0-9]{8,}$/;

/** A real calendar date written "YYYY-MM-DD". */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}
