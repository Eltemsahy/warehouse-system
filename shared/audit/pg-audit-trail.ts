import type { Pool } from "pg";
import {
  resolveEntry,
  type AuditEntry,
  type AuditEntryInput,
  type AuditFilter,
  type AuditPage,
  type AuditTrail,
} from "./audit-trail.js";

const json = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

export class PgAuditTrail implements AuditTrail {
  constructor(private pool: Pool) {}

  async record(input: AuditEntryInput): Promise<void> {
    const e = resolveEntry(input);
    await this.pool.query(
      `INSERT INTO platform.audit_log
         (occurred_at, actor_id, action, entity, entity_id, before, after, details, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9)`,
      [
        e.occurredAt,
        e.actorId,
        e.action,
        e.entity,
        e.entityId,
        json(e.before),
        json(e.after),
        json(e.details),
        e.correlationId,
      ],
    );
  }

  async list(f: AuditFilter): Promise<AuditPage> {
    const { rows } = await this.pool.query<{
      id: string;
      occurred_at: Date;
      actor_id: string | null;
      action: string;
      entity: string;
      entity_id: string | null;
      before: unknown;
      after: unknown;
      details: Record<string, unknown> | null;
      correlation_id: string | null;
    }>(
      `SELECT id::text AS id, occurred_at, actor_id::text AS actor_id, action, entity, entity_id,
              before, after, details, correlation_id
         FROM platform.audit_log
        WHERE ($1::uuid IS NULL OR actor_id = $1::uuid)
          AND ($2::text IS NULL OR entity = $2)
          AND ($3::text IS NULL OR entity_id = $3)
          AND ($4::text IS NULL OR action = $4)
          AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::bigint IS NULL OR id < $6::bigint)
        ORDER BY id DESC
        LIMIT $7`,
      [
        f.actorId ?? null,
        f.entity ?? null,
        f.entityId ?? null,
        f.action ?? null,
        f.since ?? null,
        f.before ?? null,
        f.limit + 1,
      ],
    );
    const items: AuditEntry[] = rows.slice(0, f.limit).map((r) => ({
      id: r.id,
      occurredAt: r.occurred_at,
      actorId: r.actor_id,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      before: r.before ?? null,
      after: r.after ?? null,
      details: r.details,
      correlationId: r.correlation_id,
    }));
    const last = items[items.length - 1];
    return { items, nextBefore: rows.length > f.limit && last ? last.id : null };
  }
}
