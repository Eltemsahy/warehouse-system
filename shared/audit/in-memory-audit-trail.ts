import {
  resolveEntry,
  type AuditEntry,
  type AuditEntryInput,
  type AuditFilter,
  type AuditPage,
  type AuditTrail,
} from "./audit-trail.js";

/** For tests and local development. Honours the same contract as PgAuditTrail. */
export class InMemoryAuditTrail implements AuditTrail {
  private entries: AuditEntry[] = [];
  private next = 1n;

  async record(input: AuditEntryInput): Promise<void> {
    const e = resolveEntry(input);
    this.entries.push(structuredClone({ id: String(this.next++), ...e }));
  }

  async list(f: AuditFilter): Promise<AuditPage> {
    const before = f.before === undefined ? undefined : BigInt(f.before);
    const rows = this.entries
      .filter((e) => f.actorId === undefined || e.actorId === f.actorId)
      .filter((e) => f.entity === undefined || e.entity === f.entity)
      .filter((e) => f.entityId === undefined || e.entityId === f.entityId)
      .filter((e) => f.action === undefined || e.action === f.action)
      .filter((e) => f.since === undefined || e.occurredAt >= f.since)
      .filter((e) => before === undefined || BigInt(e.id) < before)
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    const items = rows.slice(0, f.limit).map((e) => structuredClone(e));
    const last = items[items.length - 1];
    return { items, nextBefore: rows.length > f.limit && last ? last.id : null };
  }
}
