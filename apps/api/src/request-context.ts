import type { RequestHandler } from "express";
import { runInContext } from "../../../shared/context/index.js";
import { newId } from "../../../shared/kernel/index.js";
import { principalOf } from "./security.js";

const ids = new WeakMap<object, string>();
const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * First in line, so even a refused request gets an id. Uses the caller's X-Request-Id when it
 * is a sensible token (so a front proxy can supply its own), else makes one, and echoes it back.
 */
export const assignRequestId: RequestHandler = (req, res, next) => {
  const incoming = req.header("X-Request-Id");
  const id = incoming !== undefined && VALID_ID.test(incoming) ? incoming : newId();
  ids.set(req, id);
  res.setHeader("X-Request-Id", id);
  next();
};

/**
 * Makes the caller and the request id available to everything below, without passing them
 * around (ADR 0008). It must come AFTER the body parser: the parser reads the request through
 * stream events, which do not carry the context, so entering it earlier would lose it.
 */
export const enterContext: RequestHandler = (req, _res, next) => {
  runInContext(
    { correlationId: ids.get(req) ?? newId(), actorId: principalOf(req)?.userId ?? null },
    () => next(),
  );
};
