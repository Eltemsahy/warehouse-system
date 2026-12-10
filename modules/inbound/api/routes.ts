import { Router, type Response } from "express";
import { z } from "zod";
import type { Result } from "../../../shared/kernel/index.js";
import type { OrderService } from "../application/order-service.js";
import { ConflictError, NotFoundError, type InboundError } from "../domain/errors.js";
import {
  CREATABLE_TYPES,
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  ORDER_TYPES,
  type InboundOrder,
  type InboundOrderLine,
  type InboundOrderWithLines,
} from "../domain/model.js";

const warehouseId = z.string().uuid();
const number = z
  .string()
  .regex(ORDER_NUMBER_PATTERN, "must be an order number such as IB-00000001");
const lineNo = z.coerce.number().int().min(1);
const version = z.number().int().min(1);
const code = z
  .string()
  .regex(/^[A-Za-z0-9._/-]{1,64}$/, "letters, digits and . _ / - only, 1 to 64 characters");
const hasChanges = (body: Record<string, unknown>) =>
  Object.keys(body).some((k) => k !== "version");

const orderParams = z.object({ warehouseId, number });
const lineParams = z.object({ warehouseId, number, lineNo });
const warehouseParams = z.object({ warehouseId });

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date written YYYY-MM-DD");
const reference = z.string().min(1).max(100);
const quantity = z.number().int().min(1).max(1_000_000);
const lineInput = z.object({ sku: code, uom: code.optional(), expectedQty: quantity }).strict();

const createOrder = z
  .object({
    type: z.enum(CREATABLE_TYPES).optional(),
    supplierCode: code.nullable().optional(),
    expectedDate: date.nullable().optional(),
    externalRef: reference.nullable().optional(),
    lines: z.array(lineInput).min(1).max(1000),
  })
  .strict();
const updateOrder = z
  .object({
    version,
    expectedDate: date.nullable().optional(),
    externalRef: reference.nullable().optional(),
  })
  .strict()
  .refine(hasChanges, "nothing to update");
const cancelOrder = z.object({ version }).strict();
const addLine = lineInput.extend({ version }).strict();
const updateLine = z
  .object({ version, uom: code.optional(), expectedQty: quantity.optional() })
  .strict()
  .refine(hasChanges, "nothing to update");
const removeLineQuery = z.object({ version: z.coerce.number().int().min(1) }).strict();
const listQuery = z
  .object({
    status: z.enum(ORDER_STATUSES).optional(),
    type: z.enum(ORDER_TYPES).optional(),
    supplierCode: code.optional(),
    after: number.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const presentLine = (l: InboundOrderLine) => ({
  lineNo: l.lineNo,
  sku: l.sku,
  uom: l.uom,
  expectedQty: l.expectedQty,
  expectedBaseQty: l.expectedBaseQty,
  status: l.status,
});

const presentHeader = (o: InboundOrder) => ({
  number: o.number,
  type: o.type,
  supplierCode: o.supplierCode,
  status: o.status,
  expectedDate: o.expectedDate,
  externalRef: o.externalRef,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
  version: o.version,
});

const presentOrder = (o: InboundOrderWithLines) => ({
  ...presentHeader(o),
  lines: o.lines.map(presentLine),
});

function statusOf(error: InboundError): number {
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  return 422;
}

function send<T>(
  res: Response,
  result: Result<T, InboundError>,
  status: number,
  present: (v: T) => unknown,
) {
  if (result.ok) return res.status(status).json(present(result.value));
  return res.status(statusOf(result.error)).json({ error: result.error.message });
}

export interface InboundRouteDeps {
  orders: OrderService;
}

/**
 * Mounted at /inbound. Every route names its warehouse (ADR 0009). A body or query that does not
 * validate answers 400; an unknown order or line 404; a duplicate external reference or a stale
 * version 409; a broken rule (unknown SKU, an order that can no longer be edited) 422. Every
 * change takes the `version` of the order as last read.
 */
export function inboundRoutes(deps: InboundRouteDeps) {
  const r = Router();

  r.post("/warehouses/:warehouseId/orders", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = createOrder.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.orders.create(params.data.warehouseId.toLowerCase(), body.data),
      201,
      presentOrder,
    );
  });

  r.get("/warehouses/:warehouseId/orders", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const query = listQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const page = await deps.orders.list({
      warehouseId: params.data.warehouseId.toLowerCase(),
      ...query.data,
    });
    return res.json({ items: page.items.map(presentHeader), nextAfter: page.nextAfter });
  });

  r.get("/warehouses/:warehouseId/orders/:number", async (req, res) => {
    const params = orderParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return send(
      res,
      await deps.orders.get(params.data.warehouseId.toLowerCase(), params.data.number),
      200,
      presentOrder,
    );
  });

  r.patch("/warehouses/:warehouseId/orders/:number", async (req, res) => {
    const params = orderParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateOrder.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.orders.update(
        params.data.warehouseId.toLowerCase(),
        params.data.number,
        body.data,
      ),
      200,
      presentOrder,
    );
  });

  /** Only an order that is still Expected or Arriving can be cancelled; its lines are cancelled with it. */
  r.post("/warehouses/:warehouseId/orders/:number/cancel", async (req, res) => {
    const params = orderParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = cancelOrder.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await deps.orders.cancel(
        params.data.warehouseId.toLowerCase(),
        params.data.number,
        body.data.version,
      ),
      200,
      presentOrder,
    );
  });

  r.post("/warehouses/:warehouseId/orders/:number/lines", async (req, res) => {
    const params = orderParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = addLine.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const { version: v, ...line } = body.data;
    return send(
      res,
      await deps.orders.addLine(params.data.warehouseId.toLowerCase(), params.data.number, v, line),
      201,
      presentOrder,
    );
  });

  r.patch("/warehouses/:warehouseId/orders/:number/lines/:lineNo", async (req, res) => {
    const params = lineParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateLine.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const result = await deps.orders.updateLine(
      params.data.warehouseId.toLowerCase(),
      params.data.number,
      params.data.lineNo,
      body.data,
    );
    return send(res, result, 200, presentOrder);
  });

  /** The order's version goes in the query string: `?version=3`. */
  r.delete("/warehouses/:warehouseId/orders/:number/lines/:lineNo", async (req, res) => {
    const params = lineParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const query = removeLineQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const result = await deps.orders.removeLine(
      params.data.warehouseId.toLowerCase(),
      params.data.number,
      params.data.lineNo,
      query.data.version,
    );
    return send(res, result, 200, presentOrder);
  });

  return r;
}
