import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import { NotFoundError, type InboundError } from "../domain/errors.js";
import {
  LOT_CODE_PATTERN,
  MAX_BASE_QTY,
  MAX_LINES,
  MAX_LINE_QTY,
  asnEditable,
  canAnnounceAgainst,
  canAsnTransition,
  isIsoDate,
  type Asn,
  type AsnLine,
  type AsnWithLines,
} from "../domain/model.js";
import type { AsnFilter, AsnPage, InboundRepository } from "./ports.js";
import { attempt, newAudit, textProblem, violation } from "./support.js";

export interface AsnLineInput {
  /** The line number on the order this pallet or carton is for. */
  orderLineNo: number;
  /** In the order line's unit. */
  qty: number;
  lotCode?: string | null;
  /** "YYYY-MM-DD". */
  expiryDate?: string | null;
}

export interface CreateAsnInput {
  carrier?: string | null;
  tracking?: string | null;
  /** An ISO date and time with an offset, for example "2026-03-02T09:30:00Z". */
  eta?: string | null;
  lines: AsnLineInput[];
}

export interface UpdateAsnInput {
  /** The version the caller last read. */
  version: number;
  carrier?: string | null;
  tracking?: string | null;
  eta?: string | null;
}

const ETA_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** The instant an ISO date-time names, or undefined when it is not one. */
function parseEta(value: string): Date | undefined {
  if (!ETA_PATTERN.test(value)) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const textOrNull = (v: string | null | undefined) =>
  v === null || v === undefined ? null : v.trim();

const headerProblem = (h: { carrier: string | null; tracking: string | null }) =>
  (h.carrier === null ? undefined : textProblem("carrier", h.carrier, 100)) ??
  (h.tracking === null ? undefined : textProblem("tracking number", h.tracking, 100));

/** Advance ship notices (PRD INB-1, ADR 0010). */
export class AsnService {
  constructor(private repo: InboundRepository) {}

  async create(
    warehouseId: string,
    orderNumber: string,
    i: CreateAsnInput,
  ): Promise<Result<AsnWithLines, InboundError>> {
    const order = await this.repo.getOrder(warehouseId, orderNumber);
    if (!order) return err(new NotFoundError("order"));
    if (!canAnnounceAgainst(order.status)) {
      return violation(
        `an order that is ${order.status.toLowerCase().replace("_", " ")} takes no new ASN`,
      );
    }
    if (i.lines.length < 1) return violation("an ASN needs at least one line");
    if (i.lines.length > MAX_LINES) return violation(`an ASN can have at most ${MAX_LINES} lines`);

    const carrier = textOrNull(i.carrier);
    const tracking = textOrNull(i.tracking);
    const eta = i.eta === null || i.eta === undefined ? null : parseEta(i.eta);
    const problem =
      headerProblem({ carrier, tracking }) ??
      (eta === undefined
        ? "expected arrival must be a date and time such as 2026-03-02T09:30:00Z"
        : undefined);
    if (problem) return violation(problem);

    const asnId = newId();
    const now = new Date();
    const lines: AsnLine[] = [];
    for (const [index, input] of i.lines.entries()) {
      const where = `line ${index + 1}`;
      const target = order.lines.find((l) => l.lineNo === input.orderLineNo);
      if (!target) return violation(`${where}: the order has no line ${input.orderLineNo}`);
      if (target.status !== "OPEN" && target.status !== "PARTIALLY_RECEIVED") {
        return violation(
          `${where}: order line ${target.lineNo} is ${target.status.toLowerCase().replace("_", " ")}`,
        );
      }
      if (!Number.isInteger(input.qty) || input.qty < 1 || input.qty > MAX_LINE_QTY) {
        return violation(`${where}: quantity must be a whole number from 1 to ${MAX_LINE_QTY}`);
      }
      // The order line's unit holds a whole number of base units, so this is exact.
      const qtyBase = input.qty * (target.expectedBaseQty / target.expectedQty);
      if (!Number.isInteger(qtyBase) || qtyBase > MAX_BASE_QTY)
        return violation(`${where}: the quantity is too large`);
      const lotCode = input.lotCode ?? null;
      if (lotCode !== null && !LOT_CODE_PATTERN.test(lotCode)) {
        return violation(`${where}: lot code must be 1 to 64 letters, digits or . _ / -`);
      }
      const expiryDate = input.expiryDate ?? null;
      if (expiryDate !== null && !isIsoDate(expiryDate)) {
        return violation(`${where}: expiry date must be a real date written YYYY-MM-DD`);
      }
      lines.push({
        id: newId(),
        asnId,
        lineNo: index + 1,
        orderLineId: target.id,
        orderLineNo: target.lineNo,
        sku: target.sku,
        uom: target.uom,
        qty: input.qty,
        qtyBase,
        lotCode,
        expiryDate,
        createdAt: now,
        createdBy: currentActor(),
      });
    }

    const asn: Asn = {
      id: asnId,
      warehouseId,
      orderId: order.id,
      orderNumber: order.number,
      number: await this.repo.nextAsnNumber(),
      carrier,
      tracking,
      eta: eta ?? null,
      status: "ANNOUNCED",
      ...newAudit(),
    };
    return attempt(() => this.repo.insertAsn(asn, lines));
  }

  async get(warehouseId: string, number: string): Promise<Result<AsnWithLines, InboundError>> {
    const asn = await this.repo.getAsn(warehouseId, number);
    return asn ? ok(asn) : err(new NotFoundError("ASN"));
  }

  list(filter: AsnFilter): Promise<AsnPage> {
    return this.repo.listAsns(filter);
  }

  /** Changes the carrier, tracking number or expected arrival of an ASN that is still Announced. */
  async update(
    warehouseId: string,
    number: string,
    i: UpdateAsnInput,
  ): Promise<Result<AsnWithLines, InboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    const current = found.value;
    if (!asnEditable(current.status)) {
      return violation(`an ASN that is ${current.status.toLowerCase()} cannot be changed`);
    }

    const next: Asn = { ...current };
    if (i.carrier !== undefined) next.carrier = textOrNull(i.carrier);
    if (i.tracking !== undefined) next.tracking = textOrNull(i.tracking);
    if (i.eta !== undefined) {
      const eta = i.eta === null ? null : parseEta(i.eta);
      if (eta === undefined)
        return violation("expected arrival must be a date and time such as 2026-03-02T09:30:00Z");
      next.eta = eta;
    }
    const problem = headerProblem(next);
    if (problem) return violation(problem);

    return attempt(() => this.repo.updateAsn({ ...next, updatedBy: currentActor() }, i.version));
  }

  /**
   * Cancels an ASN that has not arrived. When it was the order's last live ASN and the order was
   * Arriving, the order goes back to Expected.
   */
  async cancel(
    warehouseId: string,
    number: string,
    version: number,
  ): Promise<Result<AsnWithLines, InboundError>> {
    const found = await this.get(warehouseId, number);
    if (!found.ok) return found;
    const current = found.value;
    if (!canAsnTransition(current.status, "CANCELLED")) {
      return violation(`an ASN that is ${current.status.toLowerCase()} cannot be cancelled`);
    }
    const next: Asn = { ...current, status: "CANCELLED", updatedBy: currentActor() };
    return attempt(() => this.repo.updateAsn(next, version));
  }
}
