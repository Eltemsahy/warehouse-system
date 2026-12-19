import type { CycleCountRepository } from "../application/ports.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import { CycleCountError } from "../domain/errors.js";
import { canTransitionCycleCount, type CycleCount } from "../domain/cycle-count.js";

const copy = <T>(value: T): T => structuredClone(value);

export class InMemoryCycleCountRepository implements CycleCountRepository {
  private readonly counts = new Map<string, CycleCount>();
  private readonly locks = new Map<string, Promise<void>>();

  async withLock<T>(countId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(countId) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(countId, current);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.locks.get(countId) === current) this.locks.delete(countId);
    }
  }

  async create(count: CycleCount, _transaction: DatabaseTransaction): Promise<CycleCount> {
    if (this.counts.has(count.id)) throw new CycleCountError("cycle count already exists", 409);
    this.counts.set(count.id, copy(count));
    return copy(count);
  }

  async get(
    warehouseId: string,
    countId: string,
    _transaction: DatabaseTransaction,
    _forUpdate = false,
  ): Promise<CycleCount | null> {
    const count = this.counts.get(countId);
    return count?.warehouseId === warehouseId ? copy(count) : null;
  }

  async list(filter: { warehouseId: string; limit: number }): Promise<CycleCount[]> {
    return [...this.counts.values()]
      .filter((count) => count.warehouseId === filter.warehouseId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, filter.limit)
      .map(copy);
  }

  async save(
    count: CycleCount,
    expectedVersion: number,
    _transaction: DatabaseTransaction,
  ): Promise<CycleCount> {
    const current = this.counts.get(count.id);
    if (!current) throw new CycleCountError("cycle count not found", 404);
    if (current.version !== expectedVersion)
      throw new CycleCountError("cycle count was changed by someone else", 409);
    if (!canTransitionCycleCount(current.status, count.status))
      throw new CycleCountError("cycle count cannot make that status transition", 422);
    if (
      current.warehouseId !== count.warehouseId ||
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
    if (
      current.status !== "COUNTING" &&
      current.lines.some((line, index) => {
        const next = count.lines[index];
        return (
          line.countedQuantity !== next?.countedQuantity ||
          line.variance !== next?.variance ||
          line.expectedQuantity !== next?.expectedQuantity ||
          line.snapshotVersion !== next?.snapshotVersion
        );
      })
    )
      throw new CycleCountError("submitted cycle count lines are immutable", 422);
    this.counts.set(count.id, copy(count));
    return copy(count);
  }
}
