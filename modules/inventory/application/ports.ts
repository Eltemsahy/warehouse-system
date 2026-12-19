import type { DomainEvent } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type { StockMovement } from "../domain/stock-movement.js";
import type {
  ReserveStockInput,
  StockAvailability,
  StockReservation,
} from "../domain/stock-reservation.js";
import type { CycleCount } from "../domain/cycle-count.js";
import type { ReplenishmentRule, ReplenishmentTask } from "../domain/replenishment.js";

export interface StockCountSnapshot {
  sku: string;
  locationId: string;
  quantity: number;
  version: number;
}

export interface StockCountVariance {
  sku: string;
  expectedVersion: number;
  delta: number;
}

export interface StockLedger {
  /**
   * Must append all movements AND persist `events` atomically (single DB transaction).
   * If any movement is rejected, no movement and no event is stored. Events are delivered
   * later by the outbox relay, so a crash after commit never loses them (TRD s5.4).
   */
  append(movements: StockMovement[], events?: readonly DomainEvent[]): Promise<void>;
  /** Balance of one SKU at one location of one warehouse (ADR 0004). */
  balance(warehouseId: string, sku: string, locationId: string): Promise<number>;
  /** On-hand quantity less active, unexpired reservations. */
  available(warehouseId: string, sku: string, locationId: string): Promise<number>;
  /** All stock locations for a SKU in a warehouse, including zero-available locations. */
  availabilityForSku(warehouseId: string, sku: string): Promise<StockAvailability[]>;
  /** Atomically reserve only stock that is not already reserved. `reservationKey` is idempotent. */
  reserve(input: ReserveStockInput, transaction?: DatabaseTransaction): Promise<StockReservation>;
  /** Rechecks the destination threshold and reserves source stock under the same key locks. */
  reserveForReplenishment(
    input: {
      reservation: ReserveStockInput;
      destinationLocationId: string;
      minimumQuantity: number;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation | null>;
  /** Release an active reservation. Releasing it more than once is safe. */
  releaseReservation(
    id: string,
    by?: string | null,
    transaction?: DatabaseTransaction,
  ): Promise<StockReservation>;
  /** Consume a replenishment reservation and transfer its stock in one transaction. */
  completeReplenishmentTransfer(
    input: {
      reservationId: string;
      warehouseId: string;
      sku: string;
      sourceLocationId: string;
      destinationLocationId: string;
      quantity: number;
      maximumQuantity: number;
      taskId: string;
      by: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<void>;
  /** Keep only the quantity physically picked, or release the reservation for a zero pick. */
  retainReservationForPick(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      allocatedQuantity: number;
      pickedQuantity: number;
      orderLineId: string;
      createdBy: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation>;
  settleReservation(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      quantity: number;
      orderLineId: string;
      consumedQuantity: number;
      pickTaskId: string;
      createdBy: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation>;
  /** Active, unexpired reservations for one business reference. */
  activeReservationsForReference(
    warehouseId: string,
    referenceType: string,
    referenceId: string,
  ): Promise<StockReservation[]>;
  captureCountSnapshots(
    warehouseId: string,
    locationId: string,
    skus: string[],
    transaction: DatabaseTransaction,
  ): Promise<StockCountSnapshot[]>;
  applyCountVariances(
    input: {
      warehouseId: string;
      locationId: string;
      countId: string;
      by: string | null;
      lines: StockCountVariance[];
    },
    transaction: DatabaseTransaction,
  ): Promise<StockMovement[]>;
}

export interface CycleCountFilter {
  warehouseId: string;
  limit: number;
}

export interface CycleCountRepository {
  withLock<T>(countId: string, work: () => Promise<T>): Promise<T>;
  create(count: CycleCount, transaction: DatabaseTransaction): Promise<CycleCount>;
  get(
    warehouseId: string,
    countId: string,
    transaction: DatabaseTransaction,
    forUpdate?: boolean,
  ): Promise<CycleCount | null>;
  list(filter: CycleCountFilter): Promise<CycleCount[]>;
  save(
    count: CycleCount,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<CycleCount>;
}

export interface ReplenishmentRuleFilter {
  warehouseId: string;
}

export interface ReplenishmentTaskFilter {
  warehouseId: string;
  limit: number;
}

export interface ReplenishmentRepository {
  withRuleLock<T>(
    ruleId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T>;
  withTaskLock<T>(
    taskId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T>;
  listRules(filter: ReplenishmentRuleFilter): Promise<ReplenishmentRule[]>;
  getRule(
    warehouseId: string,
    ruleId: string,
    transaction: DatabaseTransaction,
    forUpdate?: boolean,
  ): Promise<ReplenishmentRule | null>;
  createRule(rule: ReplenishmentRule, transaction: DatabaseTransaction): Promise<ReplenishmentRule>;
  saveRule(
    rule: ReplenishmentRule,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentRule>;
  getOpenTaskForRule(
    ruleId: string,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask | null>;
  createTask(task: ReplenishmentTask, transaction: DatabaseTransaction): Promise<ReplenishmentTask>;
  listTasks(filter: ReplenishmentTaskFilter): Promise<ReplenishmentTask[]>;
  getTask(
    warehouseId: string,
    taskId: string,
    transaction: DatabaseTransaction,
    forUpdate?: boolean,
  ): Promise<ReplenishmentTask | null>;
  saveTask(
    task: ReplenishmentTask,
    expectedVersion: number,
    transaction: DatabaseTransaction,
  ): Promise<ReplenishmentTask>;
}

export interface ReplenishmentReferences {
  getLocation(
    warehouseId: string,
    locationId: string,
  ): Promise<{
    isActive: boolean;
    status: "AVAILABLE" | "BLOCKED";
    isPickable: boolean;
    isStorable: boolean;
  } | null>;
  getItem(sku: string): Promise<{ isActive: boolean } | null>;
}

/**
 * Whether stock may be posted at a place, according to the master data (P1-5, ADR 0004).
 * The application layer only knows this port; the composition root supplies an adapter backed
 * by the catalog and locations modules.
 */
export interface StockReferences {
  /**
   * A message saying why stock cannot be posted, or undefined when it can.
   * "IN" adds stock: the warehouse, location and SKU must exist and be active.
   * "OUT" removes stock: they must exist but may be inactive, so that stock left in a retired
   * location (or of a retired SKU) can still be moved out.
   */
  problem(
    warehouseId: string,
    sku: string,
    locationId: string,
    direction: "IN" | "OUT",
  ): Promise<string | undefined>;
}

/** A (warehouse, sku, location) whose cached balance no longer matches the ledger (ADR 0002). */
export interface LedgerDiscrepancy {
  warehouseId: string;
  sku: string;
  locationId: string;
  /** sum(quantity_delta) over the ledger: the source of truth. */
  ledgerQuantity: number;
  /** The cached stock_levels.quantity (0 when there is no row). */
  cachedQuantity: number;
}

/** Read-only comparison of the ledger with the cached balances. */
export interface LedgerAuditor {
  /** Returns up to `limit` keys whose ledger sum differs from the cached balance. */
  findDiscrepancies(limit: number): Promise<LedgerDiscrepancy[]>;
}
