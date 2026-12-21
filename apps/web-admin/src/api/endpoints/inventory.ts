import { apiRequest, encodeSeg } from '../client'

export const CYCLE_COUNT_STATUSES = [
  'COUNTING',
  'PENDING_APPROVAL',
  'COMPLETED',
  'APPROVED',
  'REJECTED',
  'STALE',
] as const
export type CycleCountStatus = (typeof CYCLE_COUNT_STATUSES)[number]

export const REPLENISHMENT_TASK_STATUSES = ['OPEN', 'COMPLETED', 'CANCELLED'] as const
export type ReplenishmentTaskStatus = (typeof REPLENISHMENT_TASK_STATUSES)[number]

export interface StockBalanceResponse {
  warehouseId: string
  sku: string
  locationId: string
  balance: number
}

export interface StockMovement {
  id: string
  warehouseId: string
  sku: string
  locationId: string
  quantityDelta: number
  type: string
  referenceId?: string | null
  reason?: string | null
  occurredAt: string
  createdBy: string | null
}

export interface TransferStockResponse {
  transferId: string
}

export interface CycleCountLineView {
  sku: string
  countedQuantity: number | null
  expectedQuantity?: number
  variance?: number | null
}

export interface CycleCountView {
  id: string
  warehouseId: string
  locationId: string
  status: CycleCountStatus
  lines: CycleCountLineView[]
  createdAt: string
  createdBy: string | null
  updatedAt: string
  updatedBy: string | null
  submittedAt: string | null
  submittedBy: string | null
  approvedAt: string | null
  approvedBy: string | null
  completedAt: string | null
  rejectedAt: string | null
  rejectedBy: string | null
  rejectionReason: string | null
  staleAt: string | null
  staleBy: string | null
  version: number
}

export interface ReplenishmentRule {
  id: string
  warehouseId: string
  sku: string
  destinationLocationId: string
  minimumQuantity: number
  maximumQuantity: number
  isActive: boolean
  createdAt: string
  createdBy: string | null
  updatedAt: string
  updatedBy: string | null
  version: number
}

export interface ReplenishmentTask {
  id: string
  ruleId: string
  warehouseId: string
  sku: string
  sourceLocationId: string
  destinationLocationId: string
  quantity: number
  reservationId: string
  status: ReplenishmentTaskStatus
  createdAt: string
  createdBy: string | null
  completedAt: string | null
  completedBy: string | null
  cancelledAt: string | null
  cancelledBy: string | null
  version: number
}

export interface EvaluateReplenishmentResult {
  created: ReplenishmentTask[]
  skipped: Array<{ ruleId: string; reason: string }>
}

// ---- Balance, Adjustments & Transfers

export function getStockBalance(
  warehouseId: string,
  sku: string,
  locationId: string,
  signal?: AbortSignal,
): Promise<StockBalanceResponse> {
  return apiRequest<StockBalanceResponse>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/skus/${encodeSeg(sku)}/locations/${encodeSeg(locationId)}/balance`,
    { signal },
  )
}

export function adjustStock(
  warehouseId: string,
  input: { sku: string; locationId: string; delta: number; reason: string },
  idempotencyKey?: string,
): Promise<StockMovement> {
  return apiRequest<StockMovement>(`/inventory/warehouses/${encodeSeg(warehouseId)}/adjustments`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function transferStock(
  warehouseId: string,
  input: { sku: string; from: string; to: string; quantity: number },
  idempotencyKey?: string,
): Promise<TransferStockResponse> {
  return apiRequest<TransferStockResponse>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/transfers`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

// ---- Cycle Counts (list returns a bare JSON array)

export function listCycleCounts(
  warehouseId: string,
  signal?: AbortSignal,
): Promise<CycleCountView[]> {
  return apiRequest<CycleCountView[]>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts`,
    { signal },
  )
}

export function getCycleCount(
  warehouseId: string,
  countId: string,
  signal?: AbortSignal,
): Promise<CycleCountView> {
  return apiRequest<CycleCountView>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts/${encodeSeg(countId)}`,
    { signal },
  )
}

export function startCycleCount(
  warehouseId: string,
  input: { locationId: string; skus: string[] },
  idempotencyKey?: string,
): Promise<CycleCountView> {
  return apiRequest<CycleCountView>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function submitCycleCount(
  warehouseId: string,
  countId: string,
  input: { version: number; lines: Array<{ sku: string; countedQuantity: number }> },
  idempotencyKey?: string,
): Promise<CycleCountView> {
  return apiRequest<CycleCountView>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts/${encodeSeg(countId)}/submit`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function approveCycleCount(
  warehouseId: string,
  countId: string,
  version: number,
  idempotencyKey?: string,
): Promise<CycleCountView> {
  return apiRequest<CycleCountView>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts/${encodeSeg(countId)}/approve`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}

export function rejectCycleCount(
  warehouseId: string,
  countId: string,
  input: { version: number; reason: string },
  idempotencyKey?: string,
): Promise<CycleCountView> {
  return apiRequest<CycleCountView>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/cycle-counts/${encodeSeg(countId)}/reject`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

// ---- Replenishment Rules & Tasks (lists return bare JSON arrays)

export function listReplenishmentRules(
  warehouseId: string,
  signal?: AbortSignal,
): Promise<ReplenishmentRule[]> {
  return apiRequest<ReplenishmentRule[]>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-rules`,
    { signal },
  )
}

export function createReplenishmentRule(
  warehouseId: string,
  input: {
    sku: string
    destinationLocationId: string
    minimumQuantity: number
    maximumQuantity: number
  },
  idempotencyKey?: string,
): Promise<ReplenishmentRule> {
  return apiRequest<ReplenishmentRule>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-rules`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function updateReplenishmentRule(
  warehouseId: string,
  ruleId: string,
  input: {
    version: number
    minimumQuantity: number
    maximumQuantity: number
    isActive: boolean
  },
  idempotencyKey?: string,
): Promise<ReplenishmentRule> {
  return apiRequest<ReplenishmentRule>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-rules/${encodeSeg(ruleId)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function evaluateReplenishmentRules(
  warehouseId: string,
  idempotencyKey?: string,
): Promise<EvaluateReplenishmentResult> {
  return apiRequest<EvaluateReplenishmentResult>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-rules/evaluate`,
    { method: 'POST', idempotencyKey },
  )
}

export function listReplenishmentTasks(
  warehouseId: string,
  signal?: AbortSignal,
): Promise<ReplenishmentTask[]> {
  return apiRequest<ReplenishmentTask[]>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-tasks`,
    { signal },
  )
}

export function getReplenishmentTask(
  warehouseId: string,
  taskId: string,
  signal?: AbortSignal,
): Promise<ReplenishmentTask> {
  return apiRequest<ReplenishmentTask>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-tasks/${encodeSeg(taskId)}`,
    { signal },
  )
}

export function completeReplenishmentTask(
  warehouseId: string,
  taskId: string,
  version: number,
  idempotencyKey?: string,
): Promise<ReplenishmentTask> {
  return apiRequest<ReplenishmentTask>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-tasks/${encodeSeg(taskId)}/complete`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}

export function cancelReplenishmentTask(
  warehouseId: string,
  taskId: string,
  version: number,
  idempotencyKey?: string,
): Promise<ReplenishmentTask> {
  return apiRequest<ReplenishmentTask>(
    `/inventory/warehouses/${encodeSeg(warehouseId)}/replenishment-tasks/${encodeSeg(taskId)}/cancel`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}
