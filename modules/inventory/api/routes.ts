import { Router, type Response } from "express";
import { z } from "zod";
import type { AdjustStock } from "../application/adjust-stock.js";
import type { CycleCountService } from "../application/cycle-count-service.js";
import type { ReplenishmentService } from "../application/replenishment-service.js";
import type { TransferStock } from "../application/transfer-stock.js";
import type { StockLedger } from "../application/ports.js";
import { MAX_CYCLE_COUNT_LINES, MAX_CYCLE_COUNT_QUANTITY } from "../domain/cycle-count.js";
import type { ReplenishmentError } from "../domain/replenishment.js";
import type { Result } from "../../../shared/kernel/index.js";

// ADR 0004: business codes are exact-match text, 1 to 64 characters.
const code = z
  .string()
  .regex(
    /^[A-Za-z0-9._/-]{1,64}$/,
    "must be 1 to 64 letters, digits, dot, underscore, slash or hyphen",
  );
const warehouseId = z.string().uuid();

const warehouseParams = z.object({ warehouseId });
const balanceParams = z.object({ warehouseId, sku: code, locationId: code });
const adjustSchema = z.object({
  sku: code,
  locationId: code,
  delta: z.number().int(),
  reason: z.string().min(1),
});
const transferSchema = z.object({
  sku: code,
  from: code,
  to: code,
  quantity: z.number().int().positive(),
});
const cycleCountParams = z.object({ warehouseId, countId: z.string().uuid() });
const replenishmentRuleParams = z.object({ warehouseId, ruleId: z.string().uuid() });
const replenishmentTaskParams = z.object({ warehouseId, taskId: z.string().uuid() });
const countVersion = z.number().int().positive();
const startCycleCountSchema = z
  .object({
    locationId: code,
    skus: z.array(code).min(1).max(MAX_CYCLE_COUNT_LINES),
  })
  .strict();
const submitCycleCountSchema = z
  .object({
    version: countVersion,
    lines: z.array(
      z
        .object({
          sku: code,
          countedQuantity: z.number().int().min(0).max(MAX_CYCLE_COUNT_QUANTITY),
        })
        .strict(),
    ),
  })
  .strict();
const cycleCountVersionSchema = z.object({ version: countVersion }).strict();
const rejectCycleCountSchema = cycleCountVersionSchema.extend({
  reason: z.string().trim().min(1).max(200),
});
const createReplenishmentRuleSchema = z
  .object({
    sku: code,
    destinationLocationId: code,
    minimumQuantity: z.number().int().min(0).max(2_000_000_000),
    maximumQuantity: z.number().int().positive().max(2_000_000_000),
  })
  .strict();
const updateReplenishmentRuleSchema = z
  .object({
    version: countVersion,
    minimumQuantity: z.number().int().min(0).max(2_000_000_000),
    maximumQuantity: z.number().int().positive().max(2_000_000_000),
    isActive: z.boolean(),
  })
  .strict();

const cycleCountResponse = (
  res: Response,
  result: Awaited<ReturnType<CycleCountService["start"]>>,
  successStatus = 200,
) =>
  result.ok
    ? res.status(successStatus).json(result.value)
    : res.status(result.error.statusCode).json({ error: result.error.message });

const replenishmentResponse = <T>(
  res: Response,
  result: Result<T, ReplenishmentError>,
  successStatus = 200,
) =>
  result.ok
    ? res.status(successStatus).json(result.value)
    : res.status(result.error.statusCode).json({ error: result.error.message });

/**
 * Every route is scoped to a warehouse through the path (ADR 0004). Once authentication
 * exists, one middleware can check /warehouses/:warehouseId/* against the user's access.
 */
export function inventoryRoutes(deps: {
  adjust: AdjustStock;
  transfer: TransferStock;
  ledger: StockLedger;
  cycleCounts: CycleCountService;
  replenishment: ReplenishmentService;
}) {
  const r = Router();

  r.post("/warehouses/:warehouseId/adjustments", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = adjustSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const result = await deps.adjust.execute({
      warehouseId: params.data.warehouseId,
      ...body.data,
    });
    return result.ok
      ? res.status(201).json(result.value)
      : res.status(422).json({ error: result.error.message });
  });

  r.post("/warehouses/:warehouseId/transfers", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = transferSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    const result = await deps.transfer.execute({
      warehouseId: params.data.warehouseId,
      ...body.data,
    });
    return result.ok
      ? res.status(201).json(result.value)
      : res.status(422).json({ error: result.error.message });
  });

  r.get("/warehouses/:warehouseId/cycle-counts", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return res.json(await deps.cycleCounts.list(params.data.warehouseId));
  });

  r.post("/warehouses/:warehouseId/cycle-counts", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = startCycleCountSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return cycleCountResponse(
      res,
      await deps.cycleCounts.start({ warehouseId: params.data.warehouseId, ...body.data }),
      201,
    );
  });

  r.get("/warehouses/:warehouseId/cycle-counts/:countId", async (req, res) => {
    const params = cycleCountParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return cycleCountResponse(
      res,
      await deps.cycleCounts.get(params.data.warehouseId, params.data.countId),
    );
  });

  r.post("/warehouses/:warehouseId/cycle-counts/:countId/submit", async (req, res) => {
    const params = cycleCountParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = submitCycleCountSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return cycleCountResponse(
      res,
      await deps.cycleCounts.submit(
        params.data.warehouseId,
        params.data.countId,
        body.data.version,
        body.data.lines,
      ),
    );
  });

  r.post("/warehouses/:warehouseId/cycle-counts/:countId/approve", async (req, res) => {
    const params = cycleCountParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = cycleCountVersionSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return cycleCountResponse(
      res,
      await deps.cycleCounts.approve(
        params.data.warehouseId,
        params.data.countId,
        body.data.version,
      ),
    );
  });

  r.post("/warehouses/:warehouseId/cycle-counts/:countId/reject", async (req, res) => {
    const params = cycleCountParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = rejectCycleCountSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return cycleCountResponse(
      res,
      await deps.cycleCounts.reject(
        params.data.warehouseId,
        params.data.countId,
        body.data.version,
        body.data.reason,
      ),
    );
  });

  r.get("/warehouses/:warehouseId/replenishment-rules", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return res.json(await deps.replenishment.listRules(params.data.warehouseId));
  });

  r.post("/warehouses/:warehouseId/replenishment-rules", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = createReplenishmentRuleSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return replenishmentResponse(
      res,
      await deps.replenishment.createRule({ warehouseId: params.data.warehouseId, ...body.data }),
      201,
    );
  });

  r.patch("/warehouses/:warehouseId/replenishment-rules/:ruleId", async (req, res) => {
    const params = replenishmentRuleParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = updateReplenishmentRuleSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return replenishmentResponse(
      res,
      await deps.replenishment.updateRule(params.data.warehouseId, params.data.ruleId, body.data),
    );
  });

  r.post("/warehouses/:warehouseId/replenishment-rules/evaluate", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return replenishmentResponse(res, await deps.replenishment.evaluate(params.data.warehouseId));
  });

  r.get("/warehouses/:warehouseId/replenishment-tasks", async (req, res) => {
    const params = warehouseParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return res.json(await deps.replenishment.listTasks(params.data.warehouseId));
  });

  r.get("/warehouses/:warehouseId/replenishment-tasks/:taskId", async (req, res) => {
    const params = replenishmentTaskParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    return replenishmentResponse(
      res,
      await deps.replenishment.getTask(params.data.warehouseId, params.data.taskId),
    );
  });

  r.post("/warehouses/:warehouseId/replenishment-tasks/:taskId/complete", async (req, res) => {
    const params = replenishmentTaskParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = cycleCountVersionSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return replenishmentResponse(
      res,
      await deps.replenishment.completeTask(
        params.data.warehouseId,
        params.data.taskId,
        body.data.version,
      ),
    );
  });

  r.post("/warehouses/:warehouseId/replenishment-tasks/:taskId/cancel", async (req, res) => {
    const params = replenishmentTaskParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const body = cycleCountVersionSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(body.error.flatten());
    return replenishmentResponse(
      res,
      await deps.replenishment.cancelTask(
        params.data.warehouseId,
        params.data.taskId,
        body.data.version,
      ),
    );
  });

  r.get("/warehouses/:warehouseId/skus/:sku/locations/:locationId/balance", async (req, res) => {
    const params = balanceParams.safeParse(req.params);
    if (!params.success) return res.status(400).json(params.error.flatten());
    const { warehouseId, sku, locationId } = params.data;
    return res.json({
      warehouseId,
      sku,
      locationId,
      balance: await deps.ledger.balance(warehouseId, sku, locationId),
    });
  });

  return r;
}
