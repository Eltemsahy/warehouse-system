import { currentActor, currentCorrelationId } from "../context/index.js";

/** What to record. Actor and correlation id default to the current request's. */
export interface AuditEntryInput {
  /** Stable name of what happened, e.g. "POST /locations/warehouses". */
  action: string;
  /** The kind of thing it happened to, e.g. "zones". */
  entity: string;
  entityId?: string | null;
  /** Pass null to record "nobody"; leave out to use the current actor. */
  actorId?: string | null;
  correlationId?: string | null;
  /** For changes that can show what they replaced. Never put secrets here. */
  before?: unknown;
  after?: unknown;
  details?: Record<string, unknown> | null;
  occurredAt?: Date;
}

export interface AuditEntry {
  /** Increases with time. A string because it is a 64-bit number. */
  id: string;
  occurredAt: Date;
  actorId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  details: Record<string, unknown> | null;
  correlationId: string | null;
}

export interface AuditFilter {
  actorId?: string;
  entity?: string;
  entityId?: string;
  action?: string;
  since?: Date;
  /** Only entries older than this id: the cursor for the next page. */
  before?: string;
  limit: number;
}

export interface AuditPage {
  /** Newest first. */
  items: AuditEntry[];
  /** Pass as `before` to get the next page; null on the last page. */
  nextBefore: string | null;
}

/** The record of who did what (ADR 0008). Append-only: nothing here changes or deletes an entry. */
export interface AuditTrail {
  record(entry: AuditEntryInput): Promise<void>;
  list(filter: AuditFilter): Promise<AuditPage>;
}

/** Fills in what the caller left out from the current request. */
export function resolveEntry(i: AuditEntryInput) {
  return {
    action: i.action,
    entity: i.entity,
    entityId: i.entityId ?? null,
    actorId: i.actorId === undefined ? currentActor() : i.actorId,
    correlationId: i.correlationId === undefined ? currentCorrelationId() : i.correlationId,
    before: i.before ?? null,
    after: i.after ?? null,
    details: i.details ?? null,
    occurredAt: i.occurredAt ?? new Date(),
  };
}
