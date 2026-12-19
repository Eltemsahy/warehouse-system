// PUBLIC INTERFACE of the inventory module. Other modules import ONLY from here.
import { AdjustStock } from "./application/adjust-stock.js";
import { CheckLedgerIntegrity } from "./application/check-ledger-integrity.js";
import { TransferStock } from "./application/transfer-stock.js";
import type { LedgerAuditor, StockLedger, StockReferences } from "./application/ports.js";
import { InMemoryLedger } from "./infrastructure/in-memory-ledger.js";
import { inventoryRoutes } from "./api/routes.js";
import { CycleCountService } from "./application/cycle-count-service.js";
import { ReplenishmentService } from "./application/replenishment-service.js";
import { InMemoryCycleCountRepository } from "./infrastructure/in-memory-cycle-count-repository.js";
import { InMemoryReplenishmentRepository } from "./infrastructure/in-memory-replenishment-repository.js";
import type {
  CycleCountRepository,
  ReplenishmentReferences,
  ReplenishmentRepository,
} from "./application/ports.js";
import { InMemoryUnitOfWork } from "../../shared/database/index.js";
import type { UnitOfWork } from "../../shared/database/index.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
  ReservationNotFoundError,
} from "./domain/errors.js";

/**
 * Events are no longer published directly: the ledger stores them in the outbox in the same
 * transaction as the stock change, and the composition root runs the relay (see app.ts).
 */
export function createInventoryModule(
  deps: {
    ledger?: StockLedger;
    auditor?: LedgerAuditor;
    references?: StockReferences;
    cycleCountRepository?: CycleCountRepository;
    replenishmentRepository?: ReplenishmentRepository;
    replenishmentReferences?: ReplenishmentReferences;
    unitOfWork?: UnitOfWork;
  } = {},
) {
  const ledger = deps.ledger ?? new InMemoryLedger();
  const cycleCountRepository = deps.cycleCountRepository ?? new InMemoryCycleCountRepository();
  const replenishmentRepository =
    deps.replenishmentRepository ?? new InMemoryReplenishmentRepository();
  const unitOfWork = deps.unitOfWork ?? new InMemoryUnitOfWork();
  const adjust = new AdjustStock(ledger, deps.references);
  const transfer = new TransferStock(ledger, deps.references);
  const cycleCounts = new CycleCountService(
    cycleCountRepository,
    ledger,
    deps.references,
    unitOfWork,
  );
  const replenishment = new ReplenishmentService(
    replenishmentRepository,
    ledger,
    unitOfWork,
    deps.replenishmentReferences,
    deps.references,
  );
  return {
    router: inventoryRoutes({ adjust, transfer, ledger, cycleCounts, replenishment }),
    // Public query used by other modules (e.g. outbound allocation)
    getBalance: (warehouseId: string, sku: string, locationId: string) =>
      ledger.balance(warehouseId, sku, locationId),
    getAvailable: (warehouseId: string, sku: string, locationId: string) =>
      ledger.available(warehouseId, sku, locationId),
    getAvailabilityForSku: (warehouseId: string, sku: string) =>
      ledger.availabilityForSku(warehouseId, sku),
    reserve: (input: Parameters<StockLedger["reserve"]>[0]) => ledger.reserve(input),
    reserveIfAvailable: async (input: Parameters<StockLedger["reserve"]>[0]) => {
      try {
        return await ledger.reserve(input);
      } catch (error) {
        if (error instanceof InsufficientAvailableStockError) return null;
        throw error;
      }
    },
    releaseReservation: (
      id: string,
      by?: string | null,
      transaction?: Parameters<StockLedger["releaseReservation"]>[2],
    ) => ledger.releaseReservation(id, by, transaction),
    retainReservationForPick: async (
      input: Parameters<StockLedger["retainReservationForPick"]>[0],
      transaction: Parameters<StockLedger["retainReservationForPick"]>[1],
    ) => {
      try {
        return await ledger.retainReservationForPick(input, transaction);
      } catch (error) {
        if (
          error instanceof InsufficientAvailableStockError ||
          error instanceof InsufficientStockError ||
          error instanceof ReservationConflictError ||
          error instanceof ReservationNotFoundError
        )
          return null;
        throw error;
      }
    },
    settleReservation: async (
      input: Parameters<StockLedger["settleReservation"]>[0],
      transaction: Parameters<StockLedger["settleReservation"]>[1],
    ) => {
      try {
        return await ledger.settleReservation(input, transaction);
      } catch (error) {
        if (
          error instanceof InsufficientAvailableStockError ||
          error instanceof InsufficientStockError ||
          error instanceof ReservationConflictError ||
          error instanceof ReservationNotFoundError
        )
          return null;
        throw error;
      }
    },
    activeReservationsForReference: (
      warehouseId: string,
      referenceType: string,
      referenceId: string,
    ) => ledger.activeReservationsForReference(warehouseId, referenceType, referenceId),
    adjust,
    transfer,
    cycleCounts,
    replenishment,
    // Only when an auditor is supplied: the in-memory ledger has nothing to compare against.
    checkIntegrity: deps.auditor ? new CheckLedgerIntegrity(deps.auditor) : undefined,
  };
}
export type {
  LedgerAuditor,
  LedgerDiscrepancy,
  StockCountSnapshot,
  StockCountVariance,
  StockLedger,
  StockReferences,
  ReplenishmentReferences,
  ReplenishmentRepository,
} from "./application/ports.js";
export type {
  ReserveStockInput,
  StockAvailability,
  StockReservation,
} from "./domain/stock-reservation.js";
export {
  CheckLedgerIntegrity,
  type LedgerIntegrityReport,
} from "./application/check-ledger-integrity.js";
export { CycleCountService } from "./application/cycle-count-service.js";
export { ReplenishmentService } from "./application/replenishment-service.js";
export { InMemoryLedger } from "./infrastructure/in-memory-ledger.js";
export { InMemoryCycleCountRepository } from "./infrastructure/in-memory-cycle-count-repository.js";
export { InMemoryReplenishmentRepository } from "./infrastructure/in-memory-replenishment-repository.js";
export { PgCycleCountRepository } from "./infrastructure/pg-cycle-count-repository.js";
export { PgReplenishmentRepository } from "./infrastructure/pg-replenishment-repository.js";
export type {
  CycleCount,
  CycleCountLine,
  CycleCountStatus,
  CycleCountView,
} from "./domain/cycle-count.js";
export { MAX_CYCLE_COUNT_LINES, MAX_CYCLE_COUNT_QUANTITY } from "./domain/cycle-count.js";
export { CycleCountError, StaleStockSnapshotError } from "./domain/errors.js";
export type {
  ReplenishmentRule,
  ReplenishmentTask,
  ReplenishmentTaskStatus,
} from "./domain/replenishment.js";
export { ReplenishmentError } from "./domain/replenishment.js";
export type { CycleCountRepository } from "./application/ports.js";
export type { ItemDirectory, LocationDirectory } from "./infrastructure/master-data-references.js";
export { MasterDataReferences } from "./infrastructure/master-data-references.js";
export { PgLedgerAuditor } from "./infrastructure/pg-ledger-auditor.js";
export { PgStockLedger } from "./infrastructure/pg-stock-ledger.js";
