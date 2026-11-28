import { AsyncLocalStorage } from "node:async_hooks";
import { newId } from "../kernel/index.js";

/**
 * Who is acting, carried along a request without being passed through every call (ADR 0008).
 * `protect` finds the caller, `enterContext` stores it here, and anything below, a service
 * stamping `created_by` or a ledger writing a movement, reads it with `currentActor()`. Modules
 * never import identity for this: they only see an id.
 */
export interface RequestContext {
  /** Follows the request through logs, the audit trail and the response header. */
  correlationId: string;
  /** The signed-in user's id, or null when no user is acting (jobs, public routes). */
  actorId: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` with this context. Everything it awaits sees it; nothing outside does. */
export function runInContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run({ ...context }, fn);
}

/** The acting user's id, or null outside a request or when nobody is signed in. */
export const currentActor = (): string | null => storage.getStore()?.actorId ?? null;

export const currentCorrelationId = (): string | null => storage.getStore()?.correlationId ?? null;

/** For work that is not an HTTP request (a script, a job) but acts on a user's behalf. */
export function asActor<T>(actorId: string, fn: () => T, correlationId: string = newId()): T {
  return runInContext({ actorId, correlationId }, fn);
}
