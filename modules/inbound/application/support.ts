import { currentActor } from "../../../shared/context/index.js";
import { err, ok, type Result } from "../../../shared/kernel/index.js";
import { InboundError, RuleViolationError } from "../domain/errors.js";
import type { Audited } from "../domain/model.js";

/** Runs a repository call and turns the module's own errors into a Result. */
export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T, InboundError>> {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof InboundError) return err(e);
    throw e;
  }
}

export const violation = (message: string) => err(new RuleViolationError(message));

/** Audit fields for a new row. The repository overwrites the timestamps with its own clock. */
export function newAudit(): Audited {
  const now = new Date();
  return { createdAt: now, updatedAt: now, createdBy: currentActor(), updatedBy: null, version: 1 };
}

export function textProblem(what: string, value: string, max: number): string | undefined {
  const length = value.trim().length;
  return length >= 1 && length <= max ? undefined : `${what} must be 1 to ${max} characters`;
}
