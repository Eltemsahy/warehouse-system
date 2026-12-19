import { currentActor } from "../../../shared/context/index.js";
import { err, newId, ok, type Result } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction, UnitOfWork } from "../../../shared/database/index.js";
import {
  CycleCountError,
  InsufficientAvailableStockError,
  StaleStockSnapshotError,
} from "../domain/errors.js";
import {
  MAX_CYCLE_COUNT_LINES,
  MAX_CYCLE_COUNT_QUANTITY,
  type CycleCount,
  type CycleCountLine,
  type CycleCountView,
} from "../domain/cycle-count.js";
import type { CycleCountRepository, StockLedger, StockReferences } from "./ports.js";

const CODE_PATTERN = /^[A-Za-z0-9._/-]{1,64}$/;
const MAX_REASON_LENGTH = 200;

const fail = (message: string, statusCode: 404 | 409 | 422 = 422) =>
  err(new CycleCountError(message, statusCode));

function toView(count: CycleCount): CycleCountView {
  const { lines, ...header } = count;
  return {
    ...header,
    lines: lines.map((line) => {
      if (count.status === "COUNTING" || (count.status === "STALE" && count.submittedAt === null))
        return { sku: line.sku, countedQuantity: line.countedQuantity };
      return {
        sku: line.sku,
        countedQuantity: line.countedQuantity,
        expectedQuantity: line.expectedQuantity,
        variance: line.variance,
      };
    }),
  };
}

async function attempt<T>(work: () => Promise<T>): Promise<Result<T, CycleCountError>> {
  try {
    return ok(await work());
  } catch (error) {
    if (error instanceof CycleCountError) return err(error);
    if (error instanceof InsufficientAvailableStockError)
      return err(
        new CycleCountError(
          "the variance would reduce on-hand below reserved stock; release or reallocate reservations first",
          422,
        ),
      );
    if (error instanceof StaleStockSnapshotError)
      return err(new CycleCountError(error.message, 409));
    throw error;
  }
}

export class CycleCountService {
  constructor(
    private readonly repository: CycleCountRepository,
    private readonly ledger: StockLedger,
    private readonly references: StockReferences | undefined,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  async list(warehouseId: string): Promise<CycleCountView[]> {
    return (await this.repository.list({ warehouseId, limit: 100 })).map(toView);
  }

  async get(
    warehouseId: string,
    countId: string,
  ): Promise<Result<CycleCountView, CycleCountError>> {
    const count = await this.repository.get(warehouseId, countId, null);
    return count ? ok(toView(count)) : fail("cycle count not found", 404);
  }

  async start(input: {
    warehouseId: string;
    locationId: string;
    skus: string[];
  }): Promise<Result<CycleCountView, CycleCountError>> {
    const warehouseId = input.warehouseId.trim();
    const locationId = input.locationId.trim();
    const skus = input.skus.map((sku) => sku.trim());
    if (!CODE_PATTERN.test(locationId)) return fail("location code is invalid");
    if (skus.length < 1 || skus.length > MAX_CYCLE_COUNT_LINES)
      return fail(`a cycle count must include 1 to ${MAX_CYCLE_COUNT_LINES} SKUs`);
    if (skus.some((sku) => !CODE_PATTERN.test(sku)))
      return fail("every SKU must be a valid business code");
    if (new Set(skus).size !== skus.length) return fail("a cycle count cannot repeat a SKU");
    if (!currentActor()) return fail("a signed-in user must start a cycle count");

    for (const sku of skus) {
      const problem = await this.references?.problem(warehouseId, sku, locationId, "OUT");
      if (problem) return fail(problem);
    }

    return attempt(() =>
      this.unitOfWork.execute(async (transaction) => {
        const snapshots = await this.ledger.captureCountSnapshots(
          warehouseId,
          locationId,
          skus,
          transaction,
        );
        const now = new Date();
        const count: CycleCount = {
          id: newId(),
          warehouseId,
          locationId,
          status: "COUNTING",
          lines: snapshots.map((snapshot) => ({
            sku: snapshot.sku,
            expectedQuantity: snapshot.quantity,
            snapshotVersion: snapshot.version,
            countedQuantity: null,
            variance: null,
          })),
          createdAt: now,
          createdBy: currentActor(),
          updatedAt: now,
          updatedBy: currentActor(),
          submittedAt: null,
          submittedBy: null,
          approvedAt: null,
          approvedBy: null,
          completedAt: null,
          rejectedAt: null,
          rejectedBy: null,
          rejectionReason: null,
          staleAt: null,
          staleBy: null,
          version: 1,
        };
        return toView(await this.repository.create(count, transaction));
      }),
    );
  }

  async submit(
    warehouseId: string,
    countId: string,
    expectedVersion: number,
    countedLines: Array<{ sku: string; countedQuantity: number }>,
  ): Promise<Result<CycleCountView, CycleCountError>> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      return fail("cycle count version must be a positive whole number");
    return attempt(() =>
      this.repository.withLock(countId, () =>
        this.unitOfWork.execute(async (transaction) => {
          const count = await this.loadForUpdate(warehouseId, countId, transaction);
          this.requireVersion(count, expectedVersion);
          if (count.status !== "COUNTING")
            throw new CycleCountError("only a count in progress can be submitted", 422);
          const by = currentActor();
          if (!by) throw new CycleCountError("a signed-in user must submit the count", 422);
          const bySku = new Map<string, number>();
          for (const line of countedLines) {
            const sku = line.sku.trim();
            if (!CODE_PATTERN.test(sku))
              throw new CycleCountError("every SKU must be a valid business code", 422);
            if (
              !Number.isSafeInteger(line.countedQuantity) ||
              line.countedQuantity < 0 ||
              line.countedQuantity > MAX_CYCLE_COUNT_QUANTITY
            )
              throw new CycleCountError(
                "counted quantity must be a whole number from 0 to 2000000000",
                422,
              );
            if (bySku.has(sku)) throw new CycleCountError("a SKU can only be counted once", 422);
            bySku.set(sku, line.countedQuantity);
          }
          if (bySku.size !== count.lines.length || count.lines.some((line) => !bySku.has(line.sku)))
            throw new CycleCountError(
              "a counted quantity is required for every cycle count SKU",
              422,
            );

          const snapshots = await this.ledger.captureCountSnapshots(
            count.warehouseId,
            count.locationId,
            count.lines.map((line) => line.sku),
            transaction,
          );
          if (
            count.lines.some(
              (line) =>
                snapshots.find((snapshot) => snapshot.sku === line.sku)?.version !==
                line.snapshotVersion,
            )
          ) {
            const now = new Date();
            return this.saveAndReportStale(
              { ...count, status: "STALE", staleAt: now, staleBy: currentActor() },
              count.version,
              transaction,
            );
          }

          const lines: CycleCountLine[] = count.lines.map((line) => {
            const countedQuantity = bySku.get(line.sku)!;
            return {
              ...line,
              countedQuantity,
              variance: countedQuantity - line.expectedQuantity,
            };
          });
          const hasVariance = lines.some((line) => line.variance !== 0);
          const now = new Date();
          const saved = await this.repository.save(
            {
              ...count,
              lines,
              status: hasVariance ? "PENDING_APPROVAL" : "COMPLETED",
              submittedAt: now,
              submittedBy: by,
              completedAt: hasVariance ? null : now,
              updatedAt: now,
              updatedBy: by,
              version: count.version + 1,
            },
            count.version,
            transaction,
          );
          return toView(saved);
        }),
      ),
    ).then((result) =>
      result.ok && result.value.status === "STALE"
        ? fail("stock changed while the cycle count was in progress; start a new count", 409)
        : result,
    );
  }

  async approve(
    warehouseId: string,
    countId: string,
    expectedVersion: number,
  ): Promise<Result<CycleCountView, CycleCountError>> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      return fail("cycle count version must be a positive whole number");
    return attempt(() =>
      this.repository.withLock(countId, () =>
        this.unitOfWork.execute(async (transaction) => {
          const count = await this.loadForUpdate(warehouseId, countId, transaction);
          this.requireVersion(count, expectedVersion);
          if (count.status !== "PENDING_APPROVAL")
            throw new CycleCountError("only a count with variances can be approved", 422);
          const by = currentActor();
          if (!by || by === count.submittedBy)
            throw new CycleCountError("a different signed-in user must approve the variance", 422);
          for (const line of count.lines) {
            if (line.variance === null || line.variance === 0) continue;
            const problem = await this.references?.problem(
              count.warehouseId,
              line.sku,
              count.locationId,
              line.variance > 0 ? "IN" : "OUT",
            );
            if (problem) throw new CycleCountError(problem, 422);
          }
          try {
            await this.ledger.applyCountVariances(
              {
                warehouseId: count.warehouseId,
                locationId: count.locationId,
                countId: count.id,
                by,
                lines: count.lines.map((line) => ({
                  sku: line.sku,
                  expectedVersion: line.snapshotVersion,
                  delta: line.variance!,
                })),
              },
              transaction,
            );
          } catch (error) {
            if (!(error instanceof StaleStockSnapshotError)) throw error;
            const now = new Date();
            return this.saveAndReportStale(
              { ...count, status: "STALE", staleAt: now, staleBy: by },
              count.version,
              transaction,
            );
          }
          const now = new Date();
          return toView(
            await this.repository.save(
              {
                ...count,
                status: "APPROVED",
                approvedAt: now,
                approvedBy: by,
                updatedAt: now,
                updatedBy: by,
                version: count.version + 1,
              },
              count.version,
              transaction,
            ),
          );
        }),
      ),
    ).then((result) =>
      result.ok && result.value.status === "STALE"
        ? fail("stock changed while the cycle count was in progress; start a new count", 409)
        : result,
    );
  }

  async reject(
    warehouseId: string,
    countId: string,
    expectedVersion: number,
    reason: string,
  ): Promise<Result<CycleCountView, CycleCountError>> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      return fail("cycle count version must be a positive whole number");
    const rejectionReason = reason.trim();
    if (rejectionReason.length < 1 || rejectionReason.length > MAX_REASON_LENGTH)
      return fail(`rejection reason must be 1 to ${MAX_REASON_LENGTH} characters`);
    return attempt(() =>
      this.repository.withLock(countId, () =>
        this.unitOfWork.execute(async (transaction) => {
          const count = await this.loadForUpdate(warehouseId, countId, transaction);
          this.requireVersion(count, expectedVersion);
          if (count.status !== "PENDING_APPROVAL")
            throw new CycleCountError("only a count with variances can be rejected", 422);
          const by = currentActor();
          if (!by || by === count.submittedBy)
            throw new CycleCountError("a different signed-in user must reject the variance", 422);
          const now = new Date();
          return toView(
            await this.repository.save(
              {
                ...count,
                status: "REJECTED",
                rejectedAt: now,
                rejectedBy: by,
                rejectionReason,
                updatedAt: now,
                updatedBy: by,
                version: count.version + 1,
              },
              count.version,
              transaction,
            ),
          );
        }),
      ),
    );
  }

  private async loadForUpdate(
    warehouseId: string,
    countId: string,
    transaction: DatabaseTransaction,
  ): Promise<CycleCount> {
    const count = await this.repository.get(warehouseId, countId, transaction, true);
    if (!count) throw new CycleCountError("cycle count not found", 404);
    return count;
  }

  private requireVersion(count: CycleCount, expectedVersion: number) {
    if (count.version !== expectedVersion)
      throw new CycleCountError(
        `the cycle count changed by someone else (expected version ${expectedVersion}, found ${count.version})`,
        409,
      );
  }

  private async saveAndReportStale(
    count: CycleCount,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<CycleCountView> {
    const by = currentActor();
    const saved = await this.repository.save(
      {
        ...count,
        updatedAt: new Date(),
        updatedBy: by,
        version: expectedVersion + 1,
      },
      expectedVersion,
      transaction,
    );
    return toView(saved);
  }
}
