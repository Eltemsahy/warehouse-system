export interface StockReservation {
  id: string;
  status: "ACTIVE" | "RELEASED" | "CONSUMED";
  reservationKey: string;
  warehouseId: string;
  sku: string;
  locationId: string;
  quantity: number;
  consumedQuantity: number;
  referenceType: string;
  referenceId: string;
  createdAt: Date;
  createdBy: string | null;
  expiresAt: Date | null;
  releasedAt: Date | null;
  releasedBy: string | null;
  consumedAt: Date | null;
}

export interface ReserveStockInput {
  reservationKey: string;
  warehouseId: string;
  sku: string;
  locationId: string;
  quantity: number;
  referenceType: string;
  referenceId: string;
  createdBy?: string | null;
  expiresAt?: Date | null;
}

export interface StockAvailability {
  locationId: string;
  onHand: number;
  available: number;
}

export function validateReserveStockInput(input: ReserveStockInput): void {
  if (
    typeof input.reservationKey !== "string" ||
    input.reservationKey.trim().length < 1 ||
    input.reservationKey.length > 200 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.warehouseId,
    ) ||
    !/^[A-Za-z0-9._/-]{1,64}$/.test(input.sku) ||
    !/^[A-Za-z0-9._/-]{1,64}$/.test(input.locationId) ||
    !/^[A-Za-z0-9._/-]{1,64}$/.test(input.referenceType) ||
    typeof input.referenceId !== "string" ||
    input.referenceId.trim().length < 1 ||
    input.referenceId.length > 128 ||
    !Number.isSafeInteger(input.quantity) ||
    input.quantity < 1 ||
    input.quantity > 2_147_483_647 ||
    (input.expiresAt !== undefined &&
      input.expiresAt !== null &&
      (!(input.expiresAt instanceof Date) || !Number.isFinite(input.expiresAt.getTime())))
  )
    throw new Error("invalid stock reservation");
}

export function reservationIsActive(reservation: StockReservation, at = new Date()): boolean {
  return (
    reservation.status === "ACTIVE" &&
    reservation.releasedAt === null &&
    reservation.consumedAt === null &&
    (reservation.expiresAt === null || reservation.expiresAt > at)
  );
}
