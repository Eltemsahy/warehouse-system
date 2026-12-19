import type { Pool, PoolClient } from "pg";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type { ReplenishmentRepository } from "../application/ports.js";
import {
  ReplenishmentError,
  canTransitionReplenishmentTask,
  type ReplenishmentRule,
  type ReplenishmentTask,
  type ReplenishmentTaskStatus,
} from "../domain/replenishment.js";

interface RuleRow {
  id: string;
  warehouse_id: string;
  sku: string;
  destination_location_id: string;
  minimum_quantity: number;
  maximum_quantity: number;
  is_active: boolean;
  created_at: Date;
  created_by: string | null;
  updated_at: Date;
  updated_by: string | null;
  version: number;
}

interface TaskRow {
  id: string;
  rule_id: string;
  warehouse_id: string;
  sku: string;
  source_location_id: string;
  destination_location_id: string;
  quantity: number;
  reservation_id: string;
  status: ReplenishmentTaskStatus;
  created_at: Date;
  created_by: string | null;
  completed_at: Date | null;
  completed_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  version: number;
}

const RULE_COLUMNS = `id, warehouse_id, sku, destination_location_id, minimum_quantity,
  maximum_quantity, is_active, created_at, created_by, updated_at, updated_by, version`;
const TASK_COLUMNS = `id, rule_id, warehouse_id, sku, source_location_id, destination_location_id,
  quantity, reservation_id, status, created_at, created_by, completed_at, completed_by,
  cancelled_at, cancelled_by, version`;

const toRule = (row: RuleRow): ReplenishmentRule => ({
  id: row.id,
  warehouseId: row.warehouse_id,
  sku: row.sku,
  destinationLocationId: row.destination_location_id,
  minimumQuantity: row.minimum_quantity,
  maximumQuantity: row.maximum_quantity,
  isActive: row.is_active,
  createdAt: row.created_at,
  createdBy: row.created_by,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
  version: row.version,
});

const toTask = (row: TaskRow): ReplenishmentTask => ({
  id: row.id,
  ruleId: row.rule_id,
  warehouseId: row.warehouse_id,
  sku: row.sku,
  sourceLocationId: row.source_location_id,
  destinationLocationId: row.destination_location_id,
  quantity: row.quantity,
  reservationId: row.reservation_id,
  status: row.status,
  createdAt: row.created_at,
  createdBy: row.created_by,
  completedAt: row.completed_at,
  completedBy: row.completed_by,
  cancelledAt: row.cancelled_at,
  cancelledBy: row.cancelled_by,
  version: row.version,
});

export class PgReplenishmentRepository implements ReplenishmentRepository {
  constructor(private readonly pool: Pool) {}

  async withRuleLock<T>(
    ruleId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withRowLock("inventory.replenishment_rule", ruleId, work);
  }

  async withTaskLock<T>(
    taskId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withRowLock("inventory.replenishment_task", taskId, work);
  }

  async listRules(filter: { warehouseId: string }): Promise<ReplenishmentRule[]> {
    const { rows } = await this.pool.query<RuleRow>(
      `SELECT ${RULE_COLUMNS}
         FROM inventory.replenishment_rule
        WHERE warehouse_id = $1
        ORDER BY sku, destination_location_id`,
      [filter.warehouseId],
    );
    return rows.map(toRule);
  }

  async getRule(
    warehouseId: string,
    ruleId: string,
    transaction: DatabaseTransaction,
    forUpdate = false,
  ): Promise<ReplenishmentRule | null> {
    const { rows } = await this.queryable(transaction).query<RuleRow>(
      `SELECT ${RULE_COLUMNS} FROM inventory.replenishment_rule
        WHERE warehouse_id = $1 AND id = $2${forUpdate && transaction ? " FOR UPDATE" : ""}`,
      [warehouseId, ruleId],
    );
    return rows[0] ? toRule(rows[0]) : null;
  }

  async createRule(
    rule: ReplenishmentRule,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule> {
    try {
      await this.queryable(transaction).query(
        `INSERT INTO inventory.replenishment_rule
           (id, warehouse_id, sku, destination_location_id, minimum_quantity, maximum_quantity,
            is_active, created_at, created_by, updated_at, updated_by, version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          rule.id,
          rule.warehouseId,
          rule.sku,
          rule.destinationLocationId,
          rule.minimumQuantity,
          rule.maximumQuantity,
          rule.isActive,
          rule.createdAt,
          rule.createdBy,
          rule.updatedAt,
          rule.updatedBy,
          rule.version,
        ],
      );
      return rule;
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new ReplenishmentError("a rule already exists for this SKU and destination", 409);
      throw error;
    }
  }

  async saveRule(
    rule: ReplenishmentRule,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule> {
    const client = this.queryable(transaction);
    const current = await this.getRule(rule.warehouseId, rule.id, transaction, true);
    if (!current) throw new ReplenishmentError("replenishment rule not found", 404);
    if (current.version !== expectedVersion)
      throw new ReplenishmentError("replenishment rule was changed by someone else", 409);
    if (
      current.sku !== rule.sku ||
      current.destinationLocationId !== rule.destinationLocationId ||
      current.createdAt.getTime() !== rule.createdAt.getTime() ||
      current.createdBy !== rule.createdBy
    )
      throw new ReplenishmentError("replenishment rule identity is immutable", 422);
    const { rows } = await client.query<RuleRow>(
      `UPDATE inventory.replenishment_rule
          SET minimum_quantity = $4, maximum_quantity = $5, is_active = $6,
              updated_at = $7, updated_by = $8, version = $9
        WHERE warehouse_id = $1 AND id = $2 AND version = $3
        RETURNING ${RULE_COLUMNS}`,
      [
        rule.warehouseId,
        rule.id,
        expectedVersion,
        rule.minimumQuantity,
        rule.maximumQuantity,
        rule.isActive,
        rule.updatedAt,
        rule.updatedBy,
        rule.version,
      ],
    );
    if (!rows[0])
      throw new ReplenishmentError("replenishment rule was changed by someone else", 409);
    return toRule(rows[0]);
  }

  async getOpenTaskForRule(
    ruleId: string,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask | null> {
    const { rows } = await this.queryable(transaction).query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM inventory.replenishment_task
        WHERE rule_id = $1 AND status = 'OPEN'`,
      [ruleId],
    );
    return rows[0] ? toTask(rows[0]) : null;
  }

  async createTask(
    task: ReplenishmentTask,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask> {
    try {
      await this.queryable(transaction).query(
        `INSERT INTO inventory.replenishment_task
           (id, rule_id, warehouse_id, sku, source_location_id, destination_location_id, quantity,
            reservation_id, status, created_at, created_by, completed_at, completed_by,
            cancelled_at, cancelled_by, version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          task.id,
          task.ruleId,
          task.warehouseId,
          task.sku,
          task.sourceLocationId,
          task.destinationLocationId,
          task.quantity,
          task.reservationId,
          task.status,
          task.createdAt,
          task.createdBy,
          task.completedAt,
          task.completedBy,
          task.cancelledAt,
          task.cancelledBy,
          task.version,
        ],
      );
      return task;
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new ReplenishmentError("an open task already exists for this rule", 409);
      throw error;
    }
  }

  async listTasks(filter: { warehouseId: string; limit: number }): Promise<ReplenishmentTask[]> {
    const { rows } = await this.pool.query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM inventory.replenishment_task
        WHERE warehouse_id = $1
        ORDER BY created_at DESC, id
        LIMIT $2`,
      [filter.warehouseId, filter.limit],
    );
    return rows.map(toTask);
  }

  async getTask(
    warehouseId: string,
    taskId: string,
    transaction: DatabaseTransaction,
    forUpdate = false,
  ): Promise<ReplenishmentTask | null> {
    const { rows } = await this.queryable(transaction).query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM inventory.replenishment_task
        WHERE warehouse_id = $1 AND id = $2${forUpdate && transaction ? " FOR UPDATE" : ""}`,
      [warehouseId, taskId],
    );
    return rows[0] ? toTask(rows[0]) : null;
  }

  async saveTask(
    task: ReplenishmentTask,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask> {
    const client = this.queryable(transaction);
    const current = await this.getTask(task.warehouseId, task.id, transaction, true);
    if (!current) throw new ReplenishmentError("replenishment task not found", 404);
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

    const { rows } = await client.query<TaskRow>(
      `UPDATE inventory.replenishment_task
          SET status = $4, completed_at = $5, completed_by = $6,
              cancelled_at = $7, cancelled_by = $8, version = $9
        WHERE warehouse_id = $1 AND id = $2 AND version = $3
        RETURNING ${TASK_COLUMNS}`,
      [
        task.warehouseId,
        task.id,
        expectedVersion,
        task.status,
        task.completedAt,
        task.completedBy,
        task.cancelledAt,
        task.cancelledBy,
        task.version,
      ],
    );
    if (!rows[0])
      throw new ReplenishmentError("replenishment task was changed by someone else", 409);
    return toTask(rows[0]);
  }

  private queryable(transaction: DatabaseTransaction): Pool | PoolClient {
    return transaction ?? this.pool;
  }

  private async withRowLock<T>(
    table: "inventory.replenishment_rule" | "inventory.replenishment_task",
    id: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
