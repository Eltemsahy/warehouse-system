import type {
  AsnFilter,
  AsnPage,
  InboundRepository,
  LineChange,
  OrderFilter,
  OrderPage,
} from "../application/ports.js";
import { ConflictError, NotFoundError, RuleViolationError } from "../domain/errors.js";
import {
  asnIsLive,
  canAnnounceAgainst,
  orderStatusAfterAnnounce,
  orderStatusAfterAsnCancelled,
  type Asn,
  type AsnLine,
  type AsnWithLines,
  type InboundOrder,
  type InboundOrderLine,
  type InboundOrderWithLines,
} from "../domain/model.js";

const copy = <T>(value: T): T => structuredClone(value);

/** For tests and local development. Honours the same contract as PgInboundRepository. */
export class InMemoryInboundRepository implements InboundRepository {
  private orders = new Map<string, InboundOrder>();
  private lines = new Map<string, InboundOrderLine>();
  private sequence = 0;
  private asns = new Map<string, Asn>();
  private asnLines = new Map<string, AsnLine>();
  private asnSequence = 0;

  async nextOrderNumber() {
    this.sequence += 1;
    return `IB-${String(this.sequence).padStart(8, "0")}`;
  }

  async insertOrder(order: InboundOrder, lines: InboundOrderLine[]) {
    this.checkExternalRef(order);
    const now = new Date();
    this.orders.set(order.id, { ...copy(order), createdAt: now, updatedAt: now, version: 1 });
    for (const l of lines) this.lines.set(l.id, { ...copy(l), createdAt: now, updatedAt: now });
    return this.aggregate(order.id);
  }

  async getOrder(warehouseId: string, number: string) {
    for (const o of this.orders.values()) {
      if (o.warehouseId === warehouseId && o.number === number) return this.aggregate(o.id);
    }
    return null;
  }

  async listOrders(f: OrderFilter): Promise<OrderPage> {
    const rows = [...this.orders.values()]
      .filter((o) => o.warehouseId === f.warehouseId)
      .filter((o) => f.status === undefined || o.status === f.status)
      .filter((o) => f.type === undefined || o.type === f.type)
      .filter((o) => f.supplierCode === undefined || o.supplierCode === f.supplierCode)
      .filter((o) => f.after === undefined || o.number > f.after)
      .sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
    const items = rows.slice(0, f.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.number : null };
  }

  async updateOrder(order: InboundOrder, expectedVersion: number) {
    const current = this.requireVersion(order.id, expectedVersion);
    const next: InboundOrder = {
      ...current,
      expectedDate: order.expectedDate,
      externalRef: order.externalRef,
      status: order.status,
      updatedBy: order.updatedBy,
      updatedAt: new Date(),
      version: current.version + 1,
    };
    this.checkExternalRef(next);
    this.orders.set(next.id, next);
    if (next.status === "CANCELLED") {
      for (const l of this.lines.values()) {
        if (l.orderId === next.id && l.status !== "RECEIVED") {
          this.lines.set(l.id, {
            ...l,
            status: "CANCELLED",
            updatedBy: order.updatedBy,
            updatedAt: new Date(),
          });
        }
      }
    }
    return this.aggregate(next.id);
  }

  async addLine(
    orderId: string,
    line: InboundOrderLine,
    expectedVersion: number,
    by: string | null,
  ) {
    this.bump(orderId, expectedVersion, by);
    const lineNo = Math.max(0, ...this.linesOf(orderId).map((l) => l.lineNo)) + 1;
    const now = new Date();
    this.lines.set(line.id, { ...copy(line), orderId, lineNo, createdAt: now, updatedAt: now });
    return this.aggregate(orderId);
  }

  async updateLine(orderId: string, lineNo: number, change: LineChange, expectedVersion: number) {
    const line = this.linesOf(orderId).find((l) => l.lineNo === lineNo);
    this.requireVersion(orderId, expectedVersion);
    if (!line) throw new NotFoundError("line");
    this.bump(orderId, expectedVersion, change.updatedBy);
    this.lines.set(line.id, {
      ...line,
      uom: change.uom,
      expectedQty: change.expectedQty,
      expectedBaseQty: change.expectedBaseQty,
      updatedBy: change.updatedBy,
      updatedAt: new Date(),
    });
    return this.aggregate(orderId);
  }

  async removeLine(orderId: string, lineNo: number, expectedVersion: number, by: string | null) {
    const line = this.linesOf(orderId).find((l) => l.lineNo === lineNo);
    this.requireVersion(orderId, expectedVersion);
    if (!line) throw new NotFoundError("line");
    this.bump(orderId, expectedVersion, by);
    this.lines.delete(line.id);
    return this.aggregate(orderId);
  }

  // ---- ASNs

  async nextAsnNumber() {
    this.asnSequence += 1;
    return `AS-${String(this.asnSequence).padStart(8, "0")}`;
  }

  async insertAsn(asn: Asn, lines: AsnLine[]) {
    const order = this.orders.get(asn.orderId);
    if (!order || order.warehouseId !== asn.warehouseId) throw new NotFoundError("order");
    if (!canAnnounceAgainst(order.status)) {
      throw new RuleViolationError(
        `an order that is ${order.status.toLowerCase()} takes no new ASN`,
      );
    }
    for (const l of lines) {
      const target = this.lines.get(l.orderLineId);
      if (!target || target.orderId !== order.id) {
        throw new RuleViolationError("an ASN line refers to a line that is not on the order");
      }
      if (target.sku !== l.sku || target.uom !== l.uom) {
        throw new RuleViolationError("an ASN line must have the SKU and unit of its order line");
      }
    }
    const now = new Date();
    const stored: Asn = {
      ...copy(asn),
      orderNumber: order.number,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    this.checkTracking(stored);
    this.asns.set(stored.id, stored);
    for (const l of lines)
      this.asnLines.set(l.id, { ...copy(l), asnId: stored.id, createdAt: now });

    const status = orderStatusAfterAnnounce(order.status);
    if (status !== order.status) {
      this.orders.set(order.id, { ...order, status, updatedAt: now, version: order.version + 1 });
    }
    return this.asnAggregate(stored.id);
  }

  async getAsn(warehouseId: string, number: string) {
    for (const a of this.asns.values()) {
      if (a.warehouseId === warehouseId && a.number === number) return this.asnAggregate(a.id);
    }
    return null;
  }

  async listAsns(f: AsnFilter): Promise<AsnPage> {
    const rows = [...this.asns.values()]
      .filter((a) => a.warehouseId === f.warehouseId)
      .filter((a) => f.status === undefined || a.status === f.status)
      .filter((a) => f.orderNumber === undefined || a.orderNumber === f.orderNumber)
      .filter((a) => f.after === undefined || a.number > f.after)
      .sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
    const items = rows.slice(0, f.limit).map(copy);
    const last = items[items.length - 1];
    return { items, nextAfter: rows.length > f.limit && last ? last.number : null };
  }

  async updateAsn(asn: Asn, expectedVersion: number) {
    const current = this.asns.get(asn.id);
    if (!current) throw new NotFoundError("ASN");
    if (current.version !== expectedVersion) {
      throw new ConflictError(
        `the ASN was changed by someone else (expected version ${expectedVersion}, found ${current.version})`,
      );
    }
    const next: Asn = {
      ...current,
      carrier: asn.carrier,
      tracking: asn.tracking,
      eta: asn.eta,
      status: asn.status,
      updatedBy: asn.updatedBy,
      updatedAt: new Date(),
      version: current.version + 1,
    };
    this.checkTracking(next);
    this.asns.set(next.id, next);

    if (next.status === "CANCELLED" && current.status !== "CANCELLED") {
      const order = this.orders.get(next.orderId);
      if (order) {
        const others = [...this.asns.values()].filter(
          (a) => a.orderId === order.id && a.id !== next.id && asnIsLive(a.status),
        ).length;
        const status = orderStatusAfterAsnCancelled(order.status, others);
        if (status !== order.status) {
          this.orders.set(order.id, {
            ...order,
            status,
            updatedBy: asn.updatedBy,
            updatedAt: new Date(),
            version: order.version + 1,
          });
        }
      }
    }
    return this.asnAggregate(next.id);
  }

  private asnAggregate(asnId: string): AsnWithLines {
    const asn = this.asns.get(asnId);
    if (!asn) throw new NotFoundError("ASN");
    const lines = [...this.asnLines.values()]
      .filter((l) => l.asnId === asnId)
      .map((l) => ({ ...l, orderLineNo: this.lines.get(l.orderLineId)?.lineNo ?? l.orderLineNo }))
      .sort((a, b) => a.lineNo - b.lineNo);
    return copy({ ...asn, lines });
  }

  /** One live ASN per order, carrier (ignoring case) and tracking number. */
  private checkTracking(asn: Asn) {
    if (asn.tracking === null || asn.status === "CANCELLED") return;
    for (const o of this.asns.values()) {
      if (
        o.id !== asn.id &&
        o.orderId === asn.orderId &&
        o.status !== "CANCELLED" &&
        o.tracking === asn.tracking &&
        (o.carrier ?? "").toLowerCase() === (asn.carrier ?? "").toLowerCase()
      ) {
        throw new ConflictError(
          "this order already has a live ASN with this carrier and tracking number",
        );
      }
    }
  }

  // ---- helpers

  private linesOf(orderId: string) {
    return [...this.lines.values()].filter((l) => l.orderId === orderId);
  }

  private aggregate(orderId: string): InboundOrderWithLines {
    const order = this.orders.get(orderId);
    if (!order) throw new NotFoundError("order");
    return copy({ ...order, lines: this.linesOf(orderId).sort((a, b) => a.lineNo - b.lineNo) });
  }

  private requireVersion(orderId: string, expectedVersion: number): InboundOrder {
    const order = this.orders.get(orderId);
    if (!order) throw new NotFoundError("order");
    if (order.version !== expectedVersion) {
      throw new ConflictError(
        `the order was changed by someone else (expected version ${expectedVersion}, found ${order.version})`,
      );
    }
    return order;
  }

  private bump(orderId: string, expectedVersion: number, by: string | null) {
    const order = this.requireVersion(orderId, expectedVersion);
    this.orders.set(orderId, {
      ...order,
      updatedBy: by,
      updatedAt: new Date(),
      version: order.version + 1,
    });
  }

  /** One open order per warehouse, type and external reference. */
  private checkExternalRef(order: InboundOrder) {
    if (order.externalRef === null || order.status === "CANCELLED") return;
    for (const o of this.orders.values()) {
      if (
        o.id !== order.id &&
        o.warehouseId === order.warehouseId &&
        o.type === order.type &&
        o.externalRef === order.externalRef &&
        o.status !== "CANCELLED"
      ) {
        throw new ConflictError("an open order with this external reference already exists");
      }
    }
  }
}
