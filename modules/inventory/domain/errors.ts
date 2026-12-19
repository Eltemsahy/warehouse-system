export class InsufficientStockError extends Error {
  constructor(message = "insufficient stock: balance cannot go negative") {
    super(message);
    this.name = "InsufficientStockError";
  }
}

export class InsufficientAvailableStockError extends InsufficientStockError {
  constructor() {
    super("insufficient available stock: the requested quantity is reserved or unavailable");
    this.name = "InsufficientAvailableStockError";
  }
}

export class ReservationConflictError extends Error {
  constructor(message = "the reservation key was already used for a different request") {
    super(message);
    this.name = "ReservationConflictError";
  }
}

export class ReservationNotFoundError extends Error {
  constructor() {
    super("stock reservation not found");
    this.name = "ReservationNotFoundError";
  }
}

export class StaleStockSnapshotError extends Error {
  constructor() {
    super("stock changed while the cycle count was in progress; start a new count");
    this.name = "StaleStockSnapshotError";
  }
}

export class CycleCountError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409 | 422,
  ) {
    super(message);
    this.name = "CycleCountError";
  }
}
