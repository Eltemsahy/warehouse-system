import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type { ReplenishmentRepository } from "../application/ports.js";
import {
  ReplenishmentError,
  canTransitionReplenishmentTask,
  type ReplenishmentRule,
  type ReplenishmentTask,
} from "../domain/replenishment.js";

const copy = <T>(value: T): T => structuredClone(value);
const identity = (rule: ReplenishmentRule) =>
  `${rule.warehouseId}\u0000${rule.sku}\u0000${rule.destinationLocationId}`;

export class InMemoryReplenishmentRepository implements ReplenishmentRepository {
  private readonly rules = new Map<string, ReplenishmentRule>();
  private readonly tasks = new Map<string, ReplenishmentTask>();
  private readonly locks = new Map<string, Promise<void>>();

  async withRuleLock<T>(
    ruleId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withLock(`rule:${ruleId}`, () => work(null));
  }

  async withTaskLock<T>(
    taskId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withLock(`task:${taskId}`, () => work(null));
  }

  async listRules(filter: { warehouseId: string }): Promise<ReplenishmentRule[]> {
    return [...this.rules.values()]
      .filter((rule) => rule.warehouseId === filter.warehouseId)
      .sort(
        (a, b) =>
          a.sku.localeCompare(b.sku) ||
          a.destinationLocationId.localeCompare(b.destinationLocationId),
      )
      .map(copy);
  }

  async getRule(
    warehouseId: string,
    ruleId: string,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule | null> {
    const rule = this.rules.get(ruleId);
    return rule?.warehouseId === warehouseId ? copy(rule) : null;
  }

  async createRule(
    rule: ReplenishmentRule,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule> {
    if (
      this.rules.has(rule.id) ||
      [...this.rules.values()].some((current) => identity(current) === identity(rule))
    )
      throw new ReplenishmentError("a rule already exists for this SKU and destination", 409);
    this.rules.set(rule.id, copy(rule));
    return copy(rule);
  }

  async saveRule(
    rule: ReplenishmentRule,
    expectedVersion: number,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule> {
    const current = this.rules.get(rule.id);
    if (!current || current.warehouseId !== rule.warehouseId)
      throw new ReplenishmentError("replenishment rule not found", 404);
    if (current.version !== expectedVersion)
      throw new ReplenishmentError("replenishment rule was changed by someone else", 409);
    if (
      current.sku !== rule.sku ||
      current.destinationLocationId !== rule.destinationLocationId ||
      current.createdAt.getTime() !== rule.createdAt.getTime() ||
      current.createdBy !== rule.createdBy
    )
      throw new ReplenishmentError("replenishment rule identity is immutable", 422);
    this.rules.set(rule.id, copy(rule));
    return copy(rule);
  }

  async getOpenTaskForRule(
    ruleId: string,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask | null> {
    const task = [...this.tasks.values()].find(
      (candidate) => candidate.ruleId === ruleId && candidate.status === "OPEN",
    );
    return task ? copy(task) : null;
  }

  async createTask(
    task: ReplenishmentTask,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask> {
    if (this.tasks.has(task.id)) throw new ReplenishmentError("task already exists", 409);
    if (
      [...this.tasks.values()].some(
        (current) => current.ruleId === task.ruleId && current.status === "OPEN",
      )
    )
      throw new ReplenishmentError("an open task already exists for this rule", 409);
    this.tasks.set(task.id, copy(task));
    return copy(task);
  }

  async listTasks(filter: { warehouseId: string; limit: number }): Promise<ReplenishmentTask[]> {
    return [...this.tasks.values()]
      .filter((task) => task.warehouseId === filter.warehouseId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, filter.limit)
      .map(copy);
  }

  async getTask(
    warehouseId: string,
    taskId: string,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask | null> {
    const task = this.tasks.get(taskId);
    return task?.warehouseId === warehouseId ? copy(task) : null;
  }

  async saveTask(
    task: ReplenishmentTask,
    expectedVersion: number,
    _transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask> {
    const current = this.tasks.get(task.id);
    if (!current || current.warehouseId !== task.warehouseId)
      throw new ReplenishmentError("replenishment task not found", 404);
    if (current.version !== expectedVersion)
      throw new ReplenishmentError("replenishment task was changed by someone else", 409);
    if (
      current.ruleId !== task.ruleId ||
      current.sku !== task.sku ||
      current.sourceLocationId !== task.sourceLocationId ||
      current.destinationLocationId !== task.destinationLocationId ||
      current.quantity !== task.quantity ||
      current.reservationId !== task.reservationId ||
      current.createdAt.getTime() !== task.createdAt.getTime() ||
      current.createdBy !== task.createdBy
    )
      throw new ReplenishmentError("replenishment task identity is immutable", 422);
    if (!canTransitionReplenishmentTask(current.status, task.status))
      throw new ReplenishmentError("replenishment task cannot make that status transition", 422);
    this.tasks.set(task.id, copy(task));
    return copy(task);
  }

  private async withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(key, current);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.locks.get(key) === current) this.locks.delete(key);
    }
  }
}
