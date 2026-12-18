import { Router, type Response } from "express";
import { z } from "zod";
import { currentActor } from "../../../shared/context/index.js";
import type { Result } from "../../../shared/kernel/index.js";
import type { OrderService } from "../application/order-service.js";
import type { PackingService } from "../application/packing-service.js";
import type { PickWaveService } from "../application/pick-wave-service.js";
import { ConflictError, NotFoundError, type OutboundError } from "../domain/errors.js";
import {
  ORDER_NUMBER_PATTERN,
  ORDER_STATUSES,
  type OutboundOrder,
  type OutboundOrderDetails,
  PICK_WAVE_NUMBER_PATTERN,
} from "../domain/model.js";

const warehouseId = z.string().uuid();
const number = z
  .string()
  .regex(ORDER_NUMBER_PATTERN, "must be an order number such as OB-00000001");
const waveNumber = z
  .string()
  .regex(PICK_WAVE_NUMBER_PATTERN, "must be a pick wave number such as WV-00000001");
const params = z.object({ warehouseId, number });
const lineInput = z
  .object({
    sku: z.string().regex(/^[A-Za-z0-9._/-]{1,64}$/),
    uom: z
      .string()
      .regex(/^[A-Za-z0-9._/-]{1,64}$/)
      .optional(),
    orderedQty: z.number().int().min(1).max(1_000_000),
  })
  .strict();
const addressInput = z
  .object({
    lines: z.array(z.string().min(1).max(100)).min(1).max(4),
    city: z.string().min(1).max(100),
    region: z.string().min(1).max(100).nullable(),
    postal: z.string().min(1).max(20).nullable(),
    country: z.string().regex(/^[A-Z]{2}$/),
  })
  .strict();
const createOrder = z
  .object({
    customerCode: z.string().regex(/^[A-Za-z0-9._/-]{1,64}$/),
    externalRef: z.string().min(1).max(100).nullable().optional(),
    requiredShipDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    shipTo: addressInput,
    billTo: addressInput.nullable().optional(),
    lines: z.array(lineInput).min(1).max(1000),
  })
  .strict();
const version = z.number().int().min(1);
const holdInput = z.object({ version, reason: z.string().min(1).max(200) }).strict();
const cancelInput = z.object({ version }).strict();
const allocateInput = z.object({ version }).strict();
const cartonTypeCode = z.string().regex(/^[A-Za-z0-9._/-]{1,64}$/);
const createCartonType = z
  .object({ code: cartonTypeCode, name: z.string().min(1).max(120) })
  .strict();
const updateCartonType = z
  .object({
    version,
    name: z.string().min(1).max(120).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.isActive !== undefined);
const addCarton = z
  .object({
    version,
    cartonTypeCode,
    lines: z
      .array(
        z
          .object({
            lineNo: z.number().int().min(1),
            baseQuantity: z.number().int().min(1).max(2_000_000_000),
          })
          .strict(),
      )
      .min(1)
      .max(1000),
  })
  .strict();
const shipInput = z
  .object({
    version,
    carrier: z.string().min(1).max(100),
    tracking: z.string().max(100).nullable().optional(),
  })
  .strict();
const listQuery = z
  .object({
    status: z.enum(ORDER_STATUSES).optional(),
    customerCode: z
      .string()
      .regex(/^[A-Za-z0-9._/-]{1,64}$/)
      .optional(),
    after: number.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const holdParams = params.extend({ holdId: z.string().uuid() });
const packingSessionParams = params.extend({ sessionId: z.string().uuid() });
const packCartonParams = packingSessionParams.extend({ cartonId: z.string().uuid() });
const cartonTypeParams = z.object({ code: cartonTypeCode });
const pickWaveParams = z.object({ warehouseId, waveNumber });
const pickTaskParams = pickWaveParams.extend({ taskId: z.string().uuid() });
const createPickWave = z.object({ orderNumbers: z.array(number).min(1).max(100) }).strict();
const confirmPick = z
  .object({
    version,
    pickedQuantity: z.number().int().min(0).max(2_000_000_000),
  })
  .strict();
const pickWaveListQuery = z
  .object({
    after: waveNumber.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

function statusOf(error: OutboundError): number {
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  return 422;
}

function send<T>(
  res: Response,
  result: Result<T, OutboundError>,
  status: number,
  present: (value: T) => unknown,
) {
  if (result.ok) return res.status(status).json(present(result.value));
  return res.status(statusOf(result.error)).json({ error: result.error.message });
}

const presentHeader = (order: OutboundOrder) => ({
  number: order.number,
  customerCode: order.customerCode,
  externalRef: order.externalRef,
  status: order.status,
  shipTo: order.shipTo,
  billTo: order.billTo,
  requiredShipDate: order.requiredShipDate,
  createdAt: order.createdAt,
  updatedAt: order.updatedAt,
  version: order.version,
});

const presentOrder = (order: OutboundOrderDetails) => ({
  ...presentHeader(order),
  lines: order.lines.map((line) => ({
    lineNo: line.lineNo,
    sku: line.sku,
    uom: line.uom,
    orderedQty: line.orderedQty,
    orderedBaseQty: line.orderedBaseQty,
    pickedBaseQty: line.pickedBaseQty,
    remainingBaseQty: line.orderedBaseQty - line.pickedBaseQty,
  })),
  statusHistory: order.statusHistory,
  holds: order.holds,
  allocations: order.allocations,
  packingSession: order.packingSession,
  shipment: order.shipment,
});

export function outboundRoutes(
  orders: OrderService,
  waves: PickWaveService,
  packing: PackingService,
) {
  const router = Router();

  router.get("/carton-types", async (_req, res) => {
    return res.json({ items: await packing.listCartonTypes() });
  });

  router.post("/carton-types", async (req, res) => {
    const body = createCartonType.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(res, await packing.createCartonType(body.data), 201, (value) => value);
  });

  router.patch("/carton-types/:code", async (req, res) => {
    const path = cartonTypeParams.safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = updateCartonType.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await packing.updateCartonType(path.data.code, body.data.version, {
        name: body.data.name,
        isActive: body.data.isActive,
      }),
      200,
      (value) => value,
    );
  });

  router.post("/warehouses/:warehouseId/orders", async (req, res) => {
    const path = z.object({ warehouseId }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = createOrder.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.create(path.data.warehouseId.toLowerCase(), body.data),
      201,
      presentOrder,
    );
  });

  router.get("/warehouses/:warehouseId/orders", async (req, res) => {
    const path = z.object({ warehouseId }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const query = listQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const page = await orders.list({
      warehouseId: path.data.warehouseId.toLowerCase(),
      ...query.data,
    });
    return res.json({ items: page.items.map(presentHeader), nextAfter: page.nextAfter });
  });

  router.get("/warehouses/:warehouseId/orders/:number", async (req, res) => {
    const path = params.safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    return send(
      res,
      await orders.get(path.data.warehouseId.toLowerCase(), path.data.number),
      200,
      presentOrder,
    );
  });

  router.post("/warehouses/:warehouseId/orders/:number/holds", async (req, res) => {
    const path = z.object({ warehouseId, number }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = holdInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.hold(
        path.data.warehouseId.toLowerCase(),
        path.data.number,
        body.data.version,
        body.data.reason,
      ),
      200,
      presentOrder,
    );
  });

  router.delete("/warehouses/:warehouseId/orders/:number/holds/:holdId", async (req, res) => {
    const path = holdParams.safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = cancelInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.releaseHold(
        path.data.warehouseId.toLowerCase(),
        path.data.number,
        path.data.holdId,
        body.data.version,
      ),
      200,
      presentOrder,
    );
  });

  router.post("/warehouses/:warehouseId/orders/:number/cancel", async (req, res) => {
    const path = z.object({ warehouseId, number }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = cancelInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.cancel(path.data.warehouseId.toLowerCase(), path.data.number, body.data.version),
      200,
      presentOrder,
    );
  });

  router.post("/warehouses/:warehouseId/orders/:number/packing-sessions", async (req, res) => {
    const path = params.safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = cancelInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await packing.start(path.data.warehouseId.toLowerCase(), path.data.number, body.data.version),
      201,
      presentOrder,
    );
  });

  router.post(
    "/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/cartons",
    async (req, res) => {
      const path = packingSessionParams.safeParse(req.params);
      if (!path.success) return res.status(400).json(path.error.flatten());
      const body = addCarton.safeParse(req.body);
      if (!body.success) return res.status(400).json(body.error.flatten());
      return send(
        res,
        await packing.addCarton(
          path.data.warehouseId.toLowerCase(),
          path.data.number,
          path.data.sessionId,
          body.data.version,
          body.data.cartonTypeCode,
          body.data.lines,
        ),
        201,
        presentOrder,
      );
    },
  );

  router.delete(
    "/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/cartons/:cartonId",
    async (req, res) => {
      const path = packCartonParams.safeParse(req.params);
      if (!path.success) return res.status(400).json(path.error.flatten());
      const body = cancelInput.safeParse(req.body);
      if (!body.success) return res.status(400).json(body.error.flatten());
      return send(
        res,
        await packing.removeCarton(
          path.data.warehouseId.toLowerCase(),
          path.data.number,
          path.data.sessionId,
          path.data.cartonId,
          body.data.version,
        ),
        200,
        presentOrder,
      );
    },
  );

  router.post(
    "/warehouses/:warehouseId/orders/:number/packing-sessions/:sessionId/close",
    async (req, res) => {
      const path = packingSessionParams.safeParse(req.params);
      if (!path.success) return res.status(400).json(path.error.flatten());
      const body = cancelInput.safeParse(req.body);
      if (!body.success) return res.status(400).json(body.error.flatten());
      return send(
        res,
        await packing.close(
          path.data.warehouseId.toLowerCase(),
          path.data.number,
          path.data.sessionId,
          body.data.version,
        ),
        200,
        presentOrder,
      );
    },
  );

  router.post("/warehouses/:warehouseId/orders/:number/ship", async (req, res) => {
    const path = z.object({ warehouseId, number }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = shipInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.ship(path.data.warehouseId.toLowerCase(), path.data.number, body.data.version, {
        carrier: body.data.carrier,
        tracking: body.data.tracking,
      }),
      200,
      presentOrder,
    );
  });

  router.post("/warehouses/:warehouseId/orders/:number/allocate", async (req, res) => {
    const path = z.object({ warehouseId, number }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = allocateInput.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await orders.allocate(
        path.data.warehouseId.toLowerCase(),
        path.data.number,
        body.data.version,
      ),
      200,
      presentOrder,
    );
  });

  router.post("/warehouses/:warehouseId/waves", async (req, res) => {
    const path = z.object({ warehouseId }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const body = createPickWave.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return send(
      res,
      await waves.create(path.data.warehouseId.toLowerCase(), body.data.orderNumbers),
      201,
      (value) => value,
    );
  });

  router.get("/warehouses/:warehouseId/waves", async (req, res) => {
    const path = z.object({ warehouseId }).safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    const query = pickWaveListQuery.safeParse(req.query);
    if (!query.success) return res.status(400).json(query.error.flatten());
    const page = await waves.list({
      warehouseId: path.data.warehouseId.toLowerCase(),
      ...query.data,
    });
    return res.json({ items: page.items, nextAfter: page.nextAfter });
  });

  router.get("/warehouses/:warehouseId/waves/:waveNumber", async (req, res) => {
    const path = pickWaveParams.safeParse(req.params);
    if (!path.success) return res.status(400).json(path.error.flatten());
    return send(
      res,
      await waves.get(path.data.warehouseId.toLowerCase(), path.data.waveNumber),
      200,
      (value) => value,
    );
  });

  router.post(
    "/warehouses/:warehouseId/waves/:waveNumber/tasks/:taskId/confirm",
    async (req, res) => {
      const path = pickTaskParams.safeParse(req.params);
      if (!path.success) return res.status(400).json(path.error.flatten());
      const body = confirmPick.safeParse(req.body);
      if (!body.success) return res.status(400).json(body.error.flatten());
      return send(
        res,
        await waves.confirmTask(
          path.data.warehouseId.toLowerCase(),
          path.data.waveNumber,
          path.data.taskId,
          body.data.version,
          body.data.pickedQuantity,
          req.header("Idempotency-Key") ?? null,
          currentActor() ?? "anonymous",
        ),
        200,
        (value) => value,
      );
    },
  );

  return router;
}
