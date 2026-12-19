export const MAX_CYCLE_COUNT_LINES = 500;
export const MAX_CYCLE_COUNT_QUANTITY = 2_000_000_000;

export type CycleCountStatus =
  "COUNTING" | "PENDING_APPROVAL" | "COMPLETED" | "APPROVED" | "REJECTED" | "STALE";

export interface CycleCountLine {
  sku: string;
  expectedQuantity: number;
  snapshotVersion: number;
  countedQuantity: number | null;
  variance: number | null;
}

export interface CycleCount {
  id: string;
  warehouseId: string;
  locationId: string;
  status: CycleCountStatus;
  lines: CycleCountLine[];
  createdAt: Date;
  createdBy: string | null;
  updatedAt: Date;
  updatedBy: string | null;
  submittedAt: Date | null;
  submittedBy: string | null;
  approvedAt: Date | null;
  approvedBy: string | null;
  completedAt: Date | null;
  rejectedAt: Date | null;
  rejectedBy: string | null;
  rejectionReason: string | null;
  staleAt: Date | null;
  staleBy: string | null;
  version: number;
}

export interface CycleCountView extends Omit<CycleCount, "lines"> {
  lines: Array<
    Omit<CycleCountLine, "expectedQuantity" | "snapshotVersion" | "variance"> & {
      expectedQuantity?: number;
      variance?: number | null;
    }
  >;
}

export function canTransitionCycleCount(from: CycleCountStatus, to: CycleCountStatus): boolean {
  return (
    (from === "COUNTING" && ["PENDING_APPROVAL", "COMPLETED", "STALE"].includes(to)) ||
    (from === "PENDING_APPROVAL" && ["APPROVED", "REJECTED", "STALE"].includes(to))
  );
}
