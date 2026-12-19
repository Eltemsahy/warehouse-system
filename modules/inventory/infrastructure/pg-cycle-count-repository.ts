import type { Pool, PoolClient } from "pg";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type { CycleCountRepository } from "../application/ports.js";
import { CycleCountError } from "../domain/errors.js";
import {
  canTransitionCycleCount,
  type CycleCount,
  type CycleCountLine,
  type CycleCountStatus,
} from "../domain/cycle-count.js";

interface CycleCountRow {
  id: string;
  warehouse_id: string;
  location_id: string;
  status: CycleCountStatus;
  created_at: Date;
  created_by: string | null;
  updated_at: Date;
  updated_by: string | null;
  submitted_at: Date | null;
  submitted_by: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  completed_at: Date | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  rejection_reason: string | null;
  stale_at: Date | null;
  stale_by: string | null;
  version: number;
}

interface CycleCountLineRow {
  sku: string;
  expected_quantity: number;
  snapshot_version: number;
  counted_quantity: number | null;
  variance: number | null;
}

const HEADER_COLUMNS = `id, warehouse_id, location_id, status, created_at, created_by,
  updated_at, updated_by, submitted_at, submitted_by, approved_at, approved_by, completed_at,
  rejected_at, rejected_by, rejection_reason, stale_at, stale_by, version`;
const LINE_COLUMNS = `sku, expected_quantity, snapshot_version, counted_quantity, variance`;

const toLine = (row: CycleCountLineRow): CycleCountLine => ({
  sku: row.sku,
  expectedQuantity: row.expected_quantity,
  snapshotVersion: row.snapshot_version,
  countedQuantity: row.counted_quantity,
  variance: row.variance,
});

const toCount = (row: CycleCountRow, lines: CycleCountLine[]): CycleCount => ({
  id: row.id,
  warehouseId: row.warehouse_id,
  locationId: row.location_id,
  status: row.status,
  lines,
  createdAt: row.created_at,
  createdBy: row.created_by,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
  submittedAt: row.submitted_at,
  submittedBy: row.submitted_by,
  approvedAt: row.approved_at,
  approvedBy: row.approved_by,
  completedAt: row.completed_at,
  rejectedAt: row.rejected_at,
  rejectedBy: row.rejected_by,
  rejectionReason: row.rejection_reason,
  staleAt: row.stale_at,
  staleBy: row.stale_by,
  version: row.version,
});

export class PgCycleCountRepository implements CycleCountRepository {
  constructor(private readonly pool: Pool) {}

  async withLock<T>(_countId: string, work: () => Promise<T>): Promise<T> {
    return work();
  }

  async create(count: CycleCount, transaction: DatabaseTransaction): Promise<CycleCount> {
    const client = this.queryable(transaction);
    try {
      await client.query(
        `INSERT INTO inventory.cycle_count
           (id, warehouse_id, location_id, status, created_at, created_by, updated_at, updated_by,
            submitted_at, submitted_by, approved_at, approved_by, completed_at, rejected_at,
            rejected_by, rejection_reason, stale_at, stale_by, version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          count.id,
          count.warehouseId,
          count.locationId,
          count.status,
          count.createdAt,
          count.createdBy,
          count.updatedAt,
          count.updatedBy,
          count.submittedAt,
          count.submittedBy,
          count.approvedAt,
          count.approvedBy,
          count.completedAt,
          count.rejectedAt,
          count.rejectedBy,
          count.rejectionReason,
          count.staleAt,
          count.staleBy,
          count.version,
        ],
      );
      for (const line of count.lines) {
        await client.query(
          `INSERT INTO inventory.cycle_count_line
             (cycle_count_id, sku, expected_quantity, snapshot_version, counted_quantity, variance)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            count.id,
            line.sku,
            line.expectedQuantity,
            line.snapshotVersion,
            line.countedQuantity,
            line.variance,
          ],
        );
      }
      return count;
    } catch (error) {
      if ((error as { code?: string }).code === "23505")
        throw new CycleCountError("cycle count already exists", 409);
      throw error;
    }
  }

  async get(
    warehouseId: string,
    countId: string,
    transaction: DatabaseTransaction,
    forUpdate = false,
  ): Promise<CycleCount | null> {
    const client = this.queryable(transaction);
    const header = await client.query<CycleCountRow>(
      `SELECT ${HEADER_COLUMNS}
         FROM inventory.cycle_count
        WHERE warehouse_id = $1 AND id = $2${forUpdate && transaction ? " FOR UPDATE" : ""}`,
      [warehouseId, countId],
    );
    const row = header.rows[0];
    if (!row) return null;
    const result = await client.query<CycleCountLineRow>(
      `SELECT ${LINE_COLUMNS} FROM inventory.cycle_count_line
        WHERE cycle_count_id = $1 ORDER BY sku`,
      [countId],
    );
    return toCount(row, result.rows.map(toLine));
  }

  async list(filter: { warehouseId: string; limit: number }): Promise<CycleCount[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM inventory.cycle_count
        WHERE warehouse_id = $1
        ORDER BY created_at DESC, id
        LIMIT $2`,
      [filter.warehouseId, filter.limit],
    );
    const counts = await Promise.all(rows.map(({ id }) => this.get(filter.warehouseId, id, null)));
    return counts.filter((count): count is CycleCount => count !== null);
  }

  async save(
    count: CycleCount,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<CycleCount> {
    const client = this.queryable(transaction);
    const current = await this.get(count.warehouseId, count.id, transaction, true);
    if (!current) throw new CycleCountError("cycle count not found", 404);
    if (current.version !== expectedVersion)
      throw new CycleCountError("cycle count was changed by someone else", 409);
    if (!canTransitionCycleCount(current.status, count.status))
      throw new CycleCountError("cycle count cannot make that status transition", 422);
    if (
      current.locationId !== count.locationId ||
      current.lines.length !== count.lines.length ||
      current.lines.some((line, index) => line.sku !== count.lines[index]?.sku)
    )
      throw new CycleCountError("cycle count identity and lines are immutable", 422);
    if (
      current.lines.some((line, index) => {
        const next = count.lines[index];
        return (
          line.expectedQuantity !== next?.expectedQuantity ||
          line.snapshotVersion !== next?.snapshotVersion
        );
      })
    )
      throw new CycleCountError("cycle count snapshots are immutable", 422);

    const linesChanged = current.lines.some((line, index) => {
      const next = count.lines[index];
      return line.countedQuantity !== next?.countedQuantity || line.variance !== next?.variance;
    });
    if (linesChanged && current.status !== "COUNTING")
      throw new CycleCountError("submitted cycle count lines are immutable", 422);
    if (linesChanged) {
      for (const line of count.lines) {
        await client.query(
          `UPDATE inventory.cycle_count_line
              SET counted_quantity = $3, variance = $4
            WHERE cycle_count_id = $1 AND sku = $2`,
          [count.id, line.sku, line.countedQuantity, line.variance],
        );
      }
    }

    const updated = await client.query<CycleCountRow>(
      `UPDATE inventory.cycle_count
          SET status = $4, updated_at = $5, updated_by = $6,
              submitted_at = $7, submitted_by = $8, approved_at = $9, approved_by = $10,
              completed_at = $11, rejected_at = $12, rejected_by = $13,
              rejection_reason = $14, stale_at = $15, stale_by = $16, version = $17
        WHERE warehouse_id = $1 AND id = $2 AND version = $3
        RETURNING ${HEADER_COLUMNS}`,
      [
        count.warehouseId,
        count.id,
        expectedVersion,
        count.status,
        count.updatedAt,
        count.updatedBy,
        count.submittedAt,
        count.submittedBy,
        count.approvedAt,
        count.approvedBy,
        count.completedAt,
        count.rejectedAt,
        count.rejectedBy,
        count.rejectionReason,
        count.staleAt,
        count.staleBy,
        count.version,
      ],
    );
    if (!updated.rows[0]) throw new CycleCountError("cycle count was changed by someone else", 409);
    return toCount(updated.rows[0], count.lines);
  }

  private queryable(transaction: DatabaseTransaction): Pool | PoolClient {
    return transaction ?? this.pool;
  }
}
