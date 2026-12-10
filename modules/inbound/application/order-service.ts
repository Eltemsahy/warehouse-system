import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import { NotFoundError, type InboundError } from "../domain/errors.js";
import {
  CREATABLE_TYPES,
  MAX_BASE_QTY,
  MAX_LINES,
  MAX_LINE_QTY,
  canTransition,
  headerEditable,
  isIsoDate,
  linesEditable,
  type CreatableType,
  type InboundOrder,
  type InboundOrderLine,
  type InboundOrderWithLines,
} from "../domain/model.js";
import type { InboundRepository, MasterData, OrderFilter, OrderPage } from "./ports.js";
import { attempt, newAudit, textProblem, violation } from "./support.js";

export interface LineInput {
  sku: string;
  /** Defaults to the item's base unit. */
  uom?: string;
  expectedQty: number;
}

export interface CreateOrderInput {
  /** Defaults to "PO". */
  type?: CreatableType;
  /** Required for a PO, not allowed otherwise. */
  supplierCode?: string | null;
  /** "YYYY-MM-DD". */
  expectedDate?: string | null;
  externalRef?: string | null;
  lines: LineInput[];
}

export interface UpdateOrderInput {
  /** The version the caller last read. */
  version: number;
  expectedDate?: string | null;
  externalRef?: string | null;
}

export interface UpdateLineInput {
  /** The order's version, as last read. */
  version: number;
  uom?: string;
  expectedQty?: number;
}

const dateProblem = (d: string | null | undefined) =>
  d === null || d === undefined || isIsoDate(d)
    ? undefined
    : "expected date must be a real date written YYYY-MM-DD";

const refProblem = (r: string | null | undefined) =>
  r === null || r === undefined ? undefined : textProblem("external reference", r, 100);

/** Inbound orders and their lines (PRD INB-1). */
export class OrderService {
  constructor(
    private repo: InboundRepository,
    private master: MasterData,
  ) {}

  async create(
    warehouseId: string,
    i: CreateOrderInput,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const type = i.type ?? "PO";
    if (!CREATABLE_TYPES.includes(type)) return violation("type must be PO or TRANSFER");
    if (i.lines.length < 1) return violation("an order needs at least one line");
    if (i.lines.length > MAX_LINES)
      return violation(`an order can have at most ${MAX_LINES} lines`);

    const problem = dateProblem(i.expectedDate) ?? refProblem(i.externalRef);
    if (problem) return violation(problem);

    const warehouse = await this.master.warehouse(warehouseId);
    if (!warehouse) return violation("unknown warehouse");
    if (!warehouse.isActive)
      return violation("the warehouse is inactive: it cannot take new orders");

    const supplierCode = i.supplierCode ?? null;
    if (type === "PO") {
      if (supplierCode === null) return violation("a purchase order needs a supplier");
      const supplier = await this.master.supplier(supplierCode);
      if (!supplier) return violation(`unknown supplier "${supplierCode}"`);
      if (!supplier.isActive)
        return violation(`supplier "${supplierCode}" is inactive: it cannot receive new orders`);
    } else if (supplierCode !== null) {
      return violation("only a purchase order has a supplier");
    }

    const id = newId();
    const lines: InboundOrderLine[] = [];
    for (const [index, input] of i.lines.entries()) {
      const built = await this.buildLine(id, index + 1, input);
      if (!built.ok) return violation(`line ${index + 1}: ${built.error.message}`);
      lines.push(built.value);
    }

    const order: InboundOrder = {
      id,
      warehouseId,
      number: await this.repo.nextOrderNumber(),
      type,
      supplierCode,
      status: "EXPECTED",
      expectedDate: i.expectedDate ?? null,
      externalRef: i.externalRef?.trim() ?? null,
      ...newAudit(),
    };
    return attempt(() => this.repo.insertOrder(order, lines));
  }

  async get(
    warehouseId: string,
    number: string,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const order = await this.repo.getOrder(warehouseId, number);
    return order ? ok(order) : err(new NotFoundError("order"));
  }

  list(filter: OrderFilter): Promise<OrderPage> {
    return this.repo.listOrders(filter);
  }

  /** Changes the expected date or the external reference. */
  async update(
    warehouseId: string,
    number: string,
    i: UpdateOrderInput,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    const current = found.value;
    if (!headerEditable(current.status)) {
      return violation(
        `an order that is ${current.status.toLowerCase().replace("_", " ")} cannot be changed`,
      );
    }

    const next: InboundOrder = { ...current };
    if (i.expectedDate !== undefined) next.expectedDate = i.expectedDate;
    if (i.externalRef !== undefined)
      next.externalRef = i.externalRef === null ? null : i.externalRef.trim();
    const problem = dateProblem(next.expectedDate) ?? refProblem(next.externalRef);
    if (problem) return violation(problem);

    return attempt(() => this.repo.updateOrder({ ...next, updatedBy: currentActor() }, i.version));
  }

  /** Cancels an order that is still Expected or Arriving; its lines are cancelled with it. */
  async cancel(
    warehouseId: string,
    number: string,
    version: number,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    const current = found.value;
    if (!canTransition(current.status, "CANCELLED")) {
      return violation(
        `an order that is ${current.status.toLowerCase().replace("_", " ")} cannot be cancelled`,
      );
    }
    const next: InboundOrder = { ...current, status: "CANCELLED", updatedBy: currentActor() };
    return attempt(() => this.repo.updateOrder(next, version));
  }

  async addLine(
    warehouseId: string,
    number: string,
    version: number,
    input: LineInput,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const found = await this.editable(warehouseId, number);
    if (!found.ok) return found;
    const order = found.value;
    if (order.lines.length >= MAX_LINES)
      return violation(`an order can have at most ${MAX_LINES} lines`);

    const built = await this.buildLine(order.id, 0, input);
    if (!built.ok) return built;
    return attempt(() => this.repo.addLine(order.id, built.value, version, currentActor()));
  }

  async updateLine(
    warehouseId: string,
    number: string,
    lineNo: number,
    i: UpdateLineInput,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const found = await this.editable(warehouseId, number);
    if (!found.ok) return found;
    const order = found.value;
    const line = order.lines.find((l) => l.lineNo === lineNo);
    if (!line) return err(new NotFoundError("line"));

    const built = await this.buildLine(order.id, lineNo, {
      sku: line.sku,
      uom: i.uom ?? line.uom,
      expectedQty: i.expectedQty ?? line.expectedQty,
    });
    if (!built.ok) return built;
    return attempt(() =>
      this.repo.updateLine(
        order.id,
        lineNo,
        {
          uom: built.value.uom,
          expectedQty: built.value.expectedQty,
          expectedBaseQty: built.value.expectedBaseQty,
          updatedBy: currentActor(),
        },
        i.version,
      ),
    );
  }

  async removeLine(
    warehouseId: string,
    number: string,
    lineNo: number,
    version: number,
  ): Promise<Result<InboundOrderWithLines, InboundError>> {
    const found = await this.editable(warehouseId, number);
    if (!found.ok) return found;
    const order = found.value;
    if (!order.lines.some((l) => l.lineNo === lineNo)) return err(new NotFoundError("line"));
    if (order.lines.length === 1)
      return violation("an order needs at least one line: cancel the order instead");
    return attempt(() => this.repo.removeLine(order.id, lineNo, version, currentActor()));
  }

  /** The order, provided its lines may still be changed. */
  private async editable(warehouseId: string, number: string) {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    if (!linesEditable(found.value.status)) {
      return violation(
        "the lines of an order can only be changed while it is expected, before goods arrive",
      );
    }
    return found;
  }

  /** Checks a line against the master data and works out its base quantity. */
  private async buildLine(
    orderId: string,
    lineNo: number,
    i: LineInput,
  ): Promise<Result<InboundOrderLine, InboundError>> {
    if (!Number.isInteger(i.expectedQty) || i.expectedQty < 1 || i.expectedQty > MAX_LINE_QTY) {
      return violation(`quantity must be a whole number from 1 to ${MAX_LINE_QTY}`);
    }
    const item = await this.master.item(i.sku);
    if (!item) return violation(`unknown SKU "${i.sku}"`);
    if (!item.isActive) return violation(`SKU "${i.sku}" is inactive: it cannot be ordered`);

    const uom = i.uom ?? item.baseUom;
    const unit = item.units.find((u) => u.uom === uom);
    if (!unit) return violation(`unit "${uom}" does not exist for SKU "${i.sku}"`);
    const base = i.expectedQty * unit.qtyInBase;
    if (base > MAX_BASE_QTY) return violation("the quantity is too large");

    const now = new Date();
    return ok({
      id: newId(),
      orderId,
      lineNo,
      sku: i.sku,
      uom,
      expectedQty: i.expectedQty,
      expectedBaseQty: base,
      status: "OPEN",
      createdAt: now,
      updatedAt: now,
      createdBy: currentActor(),
      updatedBy: null,
    });
  }
}
