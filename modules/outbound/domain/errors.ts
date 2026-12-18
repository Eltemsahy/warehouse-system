export class OutboundError extends Error {}

export class NotFoundError extends OutboundError {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends OutboundError {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class RuleViolationError extends OutboundError {
  constructor(message: string) {
    super(message);
    this.name = "RuleViolationError";
  }
}
