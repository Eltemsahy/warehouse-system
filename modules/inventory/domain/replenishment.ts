export type ReplenishmentTaskStatus = "OPEN" | "COMPLETED" | "CANCELLED";

export interface ReplenishmentRule {
  id: string;
  warehouseId: string;
  sku: string;
  destinationLocationId: string;
  minimumQuantity: number;
  maximumQuantity: number;
  isActive: boolean;
  createdAt: Date;
  createdBy: string | null;
  updatedAt: Date;
  updatedBy: string | null;
  version: number;
}

export interface ReplenishmentTask {
  id: string;
  ruleId: string;
  warehouseId: string;
  sku: string;
  sourceLocationId: string;
  destinationLocationId: string;
  quantity: number;
  reservationId: string;
  status: ReplenishmentTaskStatus;
  createdAt: Date;
  createdBy: string | null;
  completedAt: Date | null;
  completedBy: string | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  version: number;
}

export class ReplenishmentError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422,
  ) {
    super(message);
    this.name = "ReplenishmentError";
  }
}

export function canTransitionReplenishmentTask(
  from: ReplenishmentTaskStatus,
  to: ReplenishmentTaskStatus,
): boolean {
  return from === "OPEN" && (to === "COMPLETED" || to === "CANCELLED");
}
