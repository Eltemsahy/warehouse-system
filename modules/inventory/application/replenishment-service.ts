import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import type { UnitOfWork } from "../../../shared/database/index.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
} from "../domain/errors.js";
import {
  ReplenishmentError,
  type ReplenishmentRule,
  type ReplenishmentTask,
} from "../domain/replenishment.js";
import type {
  ReplenishmentReferences,
  ReplenishmentRepository,
  StockLedger,
  StockReferences,
} from "./ports.js";

const CODE_PATTERN = /^[A-Za-z0-9._/-]{1,64}$/;
const MAX_QUANTITY = 2_000_000_000;

const fail = (message: string, statusCode: 404 | 409 | 422 = 422) =>
  err(new ReplenishmentError(message, statusCode));

export class ReplenishmentService {
  constructor(
    private readonly repository: ReplenishmentRepository,
    private readonly ledger: StockLedger,
    private readonly unitOfWork: UnitOfWork,
    private readonly references: ReplenishmentReferences | undefined,
    private readonly stockReferences: StockReferences | undefined,
  ) {}

  async listRules(warehouseId: string): Promise<ReplenishmentRule[]> {
    return this.repository.listRules({ warehouseId });
  }

  async createRule(input: {
    warehouseId: string;
    sku: string;
    destinationLocationId: string;
    minimumQuantity: number;
    maximumQuantity: number;
  }): Promise<Result<ReplenishmentRule, ReplenishmentError>> {
    const warehouseId = input.warehouseId.trim();
    const sku = input.sku.trim();
    const destinationLocationId = input.destinationLocationId.trim();
    if (!CODE_PATTERN.test(sku)) return fail("SKU is invalid");
    if (!CODE_PATTERN.test(destinationLocationId)) return fail("destination location is invalid");
    if (
      !Number.isSafeInteger(input.minimumQuantity) ||
      input.minimumQuantity < 0 ||
      input.minimumQuantity >= input.maximumQuantity ||
      !Number.isSafeInteger(input.maximumQuantity) ||
      input.maximumQuantity > MAX_QUANTITY
    )
      return fail(`minimum must be non-negative and lower than maximum (up to ${MAX_QUANTITY})`);
    const by = currentActor();
    if (!by) return fail("a signed-in user must create a replenishment rule");

    const problem = await this.validateRuleReferences(warehouseId, sku, destinationLocationId);
    if (problem) return fail(problem);

    const now = new Date();
    const rule: ReplenishmentRule = {
      id: newId(),
      warehouseId,
      sku,
      destinationLocationId,
      minimumQuantity: input.minimumQuantity,
      maximumQuantity: input.maximumQuantity,
      isActive: true,
      createdAt: now,
      createdBy: by,
      updatedAt: now,
      updatedBy: by,
      version: 1,
    };
    try {
      return ok(
        await this.unitOfWork.execute((transaction) =>
          this.repository.createRule(rule, transaction),
        ),
      );
    } catch (error) {
      if (error instanceof ReplenishmentError) return err(error);
      throw error;
    }
  }

  async updateRule(
    warehouseId: string,
    ruleId: string,
    input: {
      version: number;
      minimumQuantity: number;
      maximumQuantity: number;
      isActive: boolean;
    },
  ): Promise<Result<ReplenishmentRule, ReplenishmentError>> {
    if (!Number.isSafeInteger(input.version) || input.version < 1)
      return fail("rule version must be a positive whole number");
    if (
      !Number.isSafeInteger(input.minimumQuantity) ||
      input.minimumQuantity < 0 ||
      input.minimumQuantity >= input.maximumQuantity ||
      !Number.isSafeInteger(input.maximumQuantity) ||
      input.maximumQuantity > MAX_QUANTITY
    )
      return fail(`minimum must be non-negative and lower than maximum (up to ${MAX_QUANTITY})`);
    const by = currentActor();
    if (!by) return fail("a signed-in user must update a replenishment rule");

    return this.tryResult(() =>
      this.unitOfWork.execute(async (transaction) => {
        const rule = await this.repository.getRule(warehouseId, ruleId, transaction, true);
        if (!rule) throw new ReplenishmentError("replenishment rule not found", 404);
        if (rule.version !== input.version)
          throw new ReplenishmentError("replenishment rule was changed by someone else", 409);
        if (input.isActive) {
          const problem = await this.validateRuleReferences(
            rule.warehouseId,
            rule.sku,
            rule.destinationLocationId,
          );
          if (problem) throw new ReplenishmentError(problem, 422);
        }
        const next: ReplenishmentRule = {
          ...rule,
          minimumQuantity: input.minimumQuantity,
          maximumQuantity: input.maximumQuantity,
          isActive: input.isActive,
          updatedAt: new Date(),
          updatedBy: by,
          version: rule.version + 1,
        };
        return this.repository.saveRule(next, rule.version, transaction);
      }),
    );
  }

  async listTasks(warehouseId: string): Promise<ReplenishmentTask[]> {
    return this.repository.listTasks({ warehouseId, limit: 100 });
  }

  async getTask(
    warehouseId: string,
    taskId: string,
  ): Promise<Result<ReplenishmentTask, ReplenishmentError>> {
    const task = await this.repository.getTask(warehouseId, taskId, null);
    return task ? ok(task) : fail("replenishment task not found", 404);
  }

  async evaluate(
    warehouseId: string,
  ): Promise<
    Result<
      { created: ReplenishmentTask[]; skipped: Array<{ ruleId: string; reason: string }> },
      ReplenishmentError
    >
  > {
    const by = currentActor();
    if (!by) return fail("a signed-in user must evaluate replenishment rules");
    if (!this.references)
      return fail("replenishment master-data references are not configured", 422);
    const rules = await this.repository.listRules({ warehouseId });
    const created: ReplenishmentTask[] = [];
    const skipped: Array<{ ruleId: string; reason: string }> = [];

    for (const rule of rules) {
      if (!rule.isActive) continue;
      const result = await this.repository.withRuleLock(rule.id, async (transaction) => {
        const current = await this.repository.getRule(warehouseId, rule.id, transaction, true);
        if (!current || !current.isActive)
          return { reason: "rule is inactive or no longer exists" };
        if (await this.repository.getOpenTaskForRule(current.id, transaction))
          return { reason: "an open task already exists" };

        const destination = await this.getLocation(warehouseId, current.destinationLocationId);
        if (
          !destination?.isActive ||
          destination.status !== "AVAILABLE" ||
          !destination.isPickable ||
          !destination.isStorable
        )
          return { reason: "destination is not an active, available pickable storage location" };
        const stockProblem = await this.stockReferences?.problem(
          warehouseId,
          current.sku,
          current.destinationLocationId,
          "IN",
        );
        if (stockProblem) return { reason: stockProblem };
        const item = await this.references?.getItem(current.sku);
        if (!item?.isActive) return { reason: "SKU is unknown or inactive" };

        const destinationAvailable = await this.ledger.available(
          warehouseId,
          current.sku,
          current.destinationLocationId,
        );
        if (destinationAvailable > current.minimumQuantity) return null;
        const needed = current.maximumQuantity - destinationAvailable;
        const availability = await this.ledger.availabilityForSku(warehouseId, current.sku);
        const sources: Array<{ locationId: string; available: number }> = [];
        for (const locationStock of availability) {
          if (
            locationStock.locationId === current.destinationLocationId ||
            locationStock.available < 1
          )
            continue;
          const location = await this.getLocation(warehouseId, locationStock.locationId);
          if (
            location?.isActive &&
            location.status === "AVAILABLE" &&
            location.isStorable &&
            !location.isPickable
          )
            sources.push({
              locationId: locationStock.locationId,
              available: locationStock.available,
            });
        }
        sources.sort(
          (a, b) => b.available - a.available || a.locationId.localeCompare(b.locationId),
        );
        const source = sources[0];
        if (!source) return { reason: "no eligible storage location has available stock" };

        const id = newId();
        const quantity = Math.min(needed, source.available);
        let reservation;
        try {
          reservation = await this.ledger.reserveForReplenishment(
            {
              reservation: {
                reservationKey: `replenishment:${id}`,
                warehouseId,
                sku: current.sku,
                locationId: source.locationId,
                quantity,
                referenceType: "REPLENISHMENT_TASK",
                referenceId: id,
                createdBy: by,
              },
              destinationLocationId: current.destinationLocationId,
              minimumQuantity: current.minimumQuantity,
            },
            transaction,
          );
        } catch (error) {
          if (error instanceof InsufficientAvailableStockError)
            return { reason: "source stock changed during evaluation; run evaluation again" };
          if (error instanceof ReservationConflictError)
            return { reason: "source stock could not be reserved; run evaluation again" };
          throw error;
        }
        if (!reservation)
          return { reason: "destination stock changed during evaluation; run evaluation again" };

        const task: ReplenishmentTask = {
          id,
          ruleId: current.id,
          warehouseId,
          sku: current.sku,
          sourceLocationId: source.locationId,
          destinationLocationId: current.destinationLocationId,
          quantity,
          reservationId: reservation.id,
          status: "OPEN",
          createdAt: new Date(),
          createdBy: by,
          completedAt: null,
          completedBy: null,
          cancelledAt: null,
          cancelledBy: null,
          version: 1,
        };
        return { task: await this.repository.createTask(task, transaction) };
      });
      if (result?.task) created.push(result.task);
      else if (result?.reason) skipped.push({ ruleId: rule.id, reason: result.reason });
    }

    return ok({ created, skipped });
  }

  async completeTask(
    warehouseId: string,
    taskId: string,
    expectedVersion: number,
  ): Promise<Result<ReplenishmentTask, ReplenishmentError>> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      return fail("task version must be a positive whole number");
    const by = currentActor();
    if (!by) return fail("a signed-in user must complete a replenishment task");

    return this.tryResult(() =>
      this.repository.withTaskLock(taskId, async (transaction) => {
        const task = await this.repository.getTask(warehouseId, taskId, transaction, true);
        if (!task) throw new ReplenishmentError("replenishment task not found", 404);
        if (task.version !== expectedVersion)
          throw new ReplenishmentError("replenishment task was changed by someone else", 409);
        if (task.status !== "OPEN")
          throw new ReplenishmentError("only an open replenishment task can be completed", 422);

        const rule = await this.repository.getRule(warehouseId, task.ruleId, transaction, true);
        if (!rule) throw new ReplenishmentError("replenishment rule not found", 404);
        const destination = await this.getLocation(warehouseId, task.destinationLocationId);
        if (
          !destination?.isActive ||
          destination.status !== "AVAILABLE" ||
          !destination.isPickable ||
          !destination.isStorable
        )
          throw new ReplenishmentError(
            "destination is no longer an active pickable storage location",
            422,
          );
        const sourceProblem = await this.stockReferences?.problem(
          warehouseId,
          task.sku,
          task.sourceLocationId,
          "OUT",
        );
        const destinationProblem = await this.stockReferences?.problem(
          warehouseId,
          task.sku,
          task.destinationLocationId,
          "IN",
        );
        if (sourceProblem) throw new ReplenishmentError(sourceProblem, 422);
        if (destinationProblem) throw new ReplenishmentError(destinationProblem, 422);

        await this.ledger.completeReplenishmentTransfer(
          {
            reservationId: task.reservationId,
            warehouseId,
            sku: task.sku,
            sourceLocationId: task.sourceLocationId,
            destinationLocationId: task.destinationLocationId,
            quantity: task.quantity,
            maximumQuantity: rule.maximumQuantity,
            taskId: task.id,
            by,
          },
          transaction,
        );
        return this.repository.saveTask(
          {
            ...task,
            status: "COMPLETED",
            completedAt: new Date(),
            completedBy: by,
            version: task.version + 1,
          },
          task.version,
          transaction,
        );
      }),
    );
  }

  async cancelTask(
    warehouseId: string,
    taskId: string,
    expectedVersion: number,
  ): Promise<Result<ReplenishmentTask, ReplenishmentError>> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      return fail("task version must be a positive whole number");
    const by = currentActor();
    if (!by) return fail("a signed-in user must cancel a replenishment task");

    return this.tryResult(() =>
      this.repository.withTaskLock(taskId, async (transaction) => {
        const task = await this.repository.getTask(warehouseId, taskId, transaction, true);
        if (!task) throw new ReplenishmentError("replenishment task not found", 404);
        if (task.version !== expectedVersion)
          throw new ReplenishmentError("replenishment task was changed by someone else", 409);
        if (task.status !== "OPEN")
          throw new ReplenishmentError("only an open replenishment task can be cancelled", 422);
        await this.ledger.releaseReservation(task.reservationId, by, transaction);
        return this.repository.saveTask(
          {
            ...task,
            status: "CANCELLED",
            cancelledAt: new Date(),
            cancelledBy: by,
            version: task.version + 1,
          },
          task.version,
          transaction,
        );
      }),
    );
  }

  private async validateRuleReferences(
    warehouseId: string,
    sku: string,
    destinationLocationId: string,
  ): Promise<string | undefined> {
    if (!this.references) return "replenishment master-data references are not configured";
    const stockProblem = await this.stockReferences?.problem(
      warehouseId,
      sku,
      destinationLocationId,
      "IN",
    );
    if (stockProblem) return stockProblem;
    const [item, location] = await Promise.all([
      this.references.getItem(sku),
      this.references.getLocation(warehouseId, destinationLocationId),
    ]);
    if (!item?.isActive) return `unknown or inactive SKU "${sku}"`;
    if (!location) return `unknown destination location "${destinationLocationId}"`;
    if (!location.isActive || location.status !== "AVAILABLE")
      return "destination must be active and available";
    if (!location.isPickable || !location.isStorable)
      return "destination must be a pickable storage location";
  }

  private async getLocation(warehouseId: string, locationId: string) {
    if (!this.references) return null;
    return this.references.getLocation(warehouseId, locationId);
  }

  private async tryResult<T>(work: () => Promise<T>): Promise<Result<T, ReplenishmentError>> {
    try {
      return ok(await work());
    } catch (error) {
      if (error instanceof ReplenishmentError) return err(error);
      if (error instanceof InsufficientAvailableStockError)
        return err(new ReplenishmentError("reserved source stock is no longer available", 409));
      if (error instanceof InsufficientStockError)
        return err(new ReplenishmentError("reserved source stock is no longer available", 409));
      if (error instanceof ReservationConflictError)
        return err(new ReplenishmentError(error.message, 409));
      throw error;
    }
  }
}
