import { newId } from "../../../shared/kernel/index.js";

export type MovementType = "RECEIPT" | "ISSUE" | "ADJUSTMENT" | "TRANSFER_IN" | "TRANSFER_OUT";

/** One immutable line in the stock ledger. Balances are derived from these. */
export interface StockMovement {
  readonly id: string;
  /** The warehouse leads every inventory key (ADR 0004). */
  readonly warehouseId: string;
  readonly sku: string;
  /** Location code, unique within its warehouse. */
  readonly locationId: string;
  readonly quantityDelta: number; // signed
  readonly type: MovementType;
  readonly reason?: string;
  readonly referenceId?: string; // PO, order, transfer id...
  readonly occurredAt: Date;
  /** Who made the movement (IDN-4). Null for movements made by a script or before this was recorded. */
  readonly createdBy?: string | null;
}

export function createMovement(input: Omit<StockMovement, "id" | "occurredAt">): StockMovement {
  // The type already requires it; this catches callers that bypass the types (stale code,
  // `as` casts, JSON), instead of letting a missing warehouse reach the ledger and surface
  // as a database NOT NULL error, or worse, pass silently in memory.
  if (typeof input.warehouseId !== "string" || input.warehouseId.length === 0) {
    throw new Error("warehouseId is required");
  }
  if (!Number.isFinite(input.quantityDelta) || input.quantityDelta === 0) {
    throw new Error("quantityDelta must be a non-zero number");
  }
  return { ...input, id: newId(), occurredAt: new Date() };
}
