import { waitUntil } from "@vercel/functions";
import type { RequestHandler } from "express";
import { currentCorrelationId } from "../../../shared/context/index.js";
import type { AuditTrail } from "../../../shared/audit/index.js";
import { logger } from "../../../shared/observability/index.js";
import { matchOf, principalOf } from "./security.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Records every successful change made by a signed-in user (ADR 0008): who, what (the route and
 * its path parameters), when, from where, under which request id. Reads are not recorded, nor
 * are refused or failed requests, nor replays of an Idempotency-Key (nothing was done twice).
 * The body is never stored, so a password cannot end up here.
 *
 * It is written once the response has gone out, so a failure to write cannot turn a change that
 * already happened into an error; it is logged instead. The stock ledger does not depend on
 * this: every movement carries its own created_by, in the same transaction as the movement.
 */
export function auditMutations(trail: AuditTrail): RequestHandler {
  return (req, res, next) => {
    const who = principalOf(req);
    const match = matchOf(req);
    if (who && match && MUTATING.has(req.method)) {
      // Taken now: the listeners below do not run inside the request's async context.
      const correlationId = currentCorrelationId();
      const auditDone = new Promise<void>((resolve) => {
        res.once("close", () => {
          if (!res.writableFinished) resolve();
        });
        res.once("finish", () => {
          if (res.statusCode >= 300 || res.getHeader("Idempotent-Replayed") !== undefined) {
            resolve();
            return;
          }
          const segments = match.rule.path.split("/").filter(Boolean);
          const last = segments[segments.length - 1] ?? "";
          const byId = last.startsWith(":");
          void trail
            .record({
              actorId: who.userId,
              correlationId,
              action: `${match.rule.method} ${match.rule.path}`,
              entity: (byId ? segments[segments.length - 2] : last) ?? "unknown",
              entityId: byId ? (match.params[last.slice(1)] ?? null) : null,
              details: { status: res.statusCode, params: match.params, ip: req.ip ?? null },
            })
            .catch((e: unknown) =>
              logger.error("audit write failed", {
                correlationId,
                error: e instanceof Error ? e.message : String(e),
              }),
            )
            .finally(resolve);
        });
      });
      waitUntil(auditDone);
    }
    next();
  };
}
