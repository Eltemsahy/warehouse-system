import { Router } from "express";
import { z } from "zod";
import type { AuditEntry, AuditTrail } from "../../../shared/audit/index.js";

const query = z
  .object({
    actorId: z.string().uuid().optional(),
    entity: z.string().min(1).max(100).optional(),
    entityId: z.string().min(1).max(200).optional(),
    action: z.string().min(1).max(200).optional(),
    since: z.string().datetime().optional(),
    before: z
      .string()
      .regex(/^\d{1,18}$/, "must be an entry id")
      .optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const present = (e: AuditEntry) => ({
  id: e.id,
  occurredAt: e.occurredAt,
  actorId: e.actorId,
  action: e.action,
  entity: e.entity,
  entityId: e.entityId,
  before: e.before,
  after: e.after,
  details: e.details,
  correlationId: e.correlationId,
});

/** Mounted at /audit. Read-only: nothing here can add to, change or remove an entry. */
export function auditRoutes(trail: AuditTrail) {
  const r = Router();

  /** Newest first. Page with `before` set to the previous reply's `nextBefore`. */
  r.get("/entries", async (req, res) => {
    const q = query.safeParse(req.query);
    if (!q.success) return res.status(400).json(q.error.flatten());
    const { since, ...rest } = q.data;
    const page = await trail.list({ ...rest, ...(since ? { since: new Date(since) } : {}) });
    return res.json({ items: page.items.map(present), nextBefore: page.nextBefore });
  });

  return r;
}
