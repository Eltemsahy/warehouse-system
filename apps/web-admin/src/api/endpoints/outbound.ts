import { apiRequest, encodeSeg } from '../client'
import type { AuditedFields, CursorPage, ListWrapper } from '../types'

export const OUTBOUND_ORDER_STATUSES = [
  'OPEN',
  'ON_HOLD',
  'ALLOCATED',
  'BACKORDERED',
  'PICKING',
  'PICKED',
  'PACKED',
  'SHIPPED',
  'CANCELLED',
] as const
export type OutboundOrderStatus = (typeof OUTBOUND_ORDER_STATUSES)[number]

export interface OrderAddress {
  lines: string[]
  city: string
  region: string | null
  postal: string | null
  country: string
}

export interface OutboundCartonType extends AuditedFields {
  code: string
  name: string
  isActive: boolean
}

export interface OutboundOrderHeader extends AuditedFields {
  number: string
  customerCode: string
  externalRef: string | null
  status: OutboundOrderStatus
  shipTo: OrderAddress
  billTo: OrderAddress | null
  requiredShipDate: string | null
}

export interface OutboundOrderLine {
  lineNo: number
  sku: string
  uom: string
  orderedQty: number
  orderedBaseQty: number
  pickedBaseQty: number
  remainingBaseQty: number
}

export interface OrderStatusChange {
  id: string
  orderId: string
  fromStatus: OutboundOrderStatus | null
  toStatus: OutboundOrderStatus
  reason: string | null
  changedAt: string
  changedBy: string | null
}

export interface OrderHold {
  id: string
  orderId: string
  reason: string
  createdAt: string
  createdBy: string | null
  releasedAt: string | null
  releasedBy: string | null
}

export interface OrderAllocation {
  reservationId: string
  lineId: string
  lineNo: number
  sku: string
  locationId: string
  quantity: number
  expiresAt: string | null
}

export interface OutboundPackCartonLine {
  orderLineId: string
  lineNo: number
  sku: string
  baseQuantity: number
}

export interface OutboundPackCarton {
  id: string
  sessionId: string
  cartonTypeCode: string
  cartonTypeName: string
  createdAt: string
  createdBy: string | null
  lines: OutboundPackCartonLine[]
}

export interface OutboundPackingSession {
  id: string
  orderId: string
  status: 'OPEN' | 'CLOSED'
  createdAt: string
  updatedAt: string
  createdBy: string | null
  updatedBy: string | null
  closedAt: string | null
  closedBy: string | null
  version: number
  cartons: OutboundPackCarton[]
}

export interface OutboundShipment {
  id: string
  orderId: string
  carrier: string
  tracking: string | null
  shippedAt: string
  shippedBy: string | null
}

export interface OutboundOrderDetails extends OutboundOrderHeader {
  lines: OutboundOrderLine[]
  statusHistory: OrderStatusChange[]
  holds: OrderHold[]
  allocations: OrderAllocation[]
  packingSession: OutboundPackingSession | null
  shipment: OutboundShipment | null
}

export interface PickWave {
  id: string
  number: string
  warehouseId: string
  status: 'RELEASED' | 'COMPLETED'
  createdAt: string
  createdBy: string | null
}

export interface PickWaveOrder {
  id: string
  number: string
  customerCode: string
  requiredShipDate: string | null
}

export interface PickTask {
  id: string
  waveId: string
  orderId: string
  orderNumber: string
  orderLineId: string
  lineNo: number
  reservationId: string
  sku: string
  locationId: string
  quantity: number
  pickedQuantity: number
  status: 'OPEN' | 'COMPLETE'
  version: number
  issuePosted: boolean
}

export interface PickWaveDetails extends PickWave {
  orders: PickWaveOrder[]
  pickList: PickTask[]
}

// ---- Carton Types (organisation-wide)

export function listCartonTypes(signal?: AbortSignal): Promise<ListWrapper<OutboundCartonType>> {
  return apiRequest<ListWrapper<OutboundCartonType>>('/outbound/carton-types', { signal })
}

export function createCartonType(
  input: { code: string; name: string },
  idempotencyKey?: string,
): Promise<OutboundCartonType> {
  return apiRequest<OutboundCartonType>('/outbound/carton-types', {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updateCartonType(
  code: string,
  input: { version: number; name?: string; isActive?: boolean },
  idempotencyKey?: string,
): Promise<OutboundCartonType> {
  return apiRequest<OutboundCartonType>(`/outbound/carton-types/${encodeSeg(code)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

// ---- Outbound Orders

export function listOutboundOrders(
  warehouseId: string,
  params: { status?: OutboundOrderStatus; customerCode?: string; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<OutboundOrderHeader>> {
  return apiRequest<CursorPage<OutboundOrderHeader>>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders`,
    {
      query: {
        status: params.status,
        customerCode: params.customerCode,
        after: params.after,
        limit: params.limit,
      },
      signal,
    },
  )
}

export function getOutboundOrder(
  warehouseId: string,
  orderNumber: string,
  signal?: AbortSignal,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}`,
    { signal },
  )
}

export function createOutboundOrder(
  warehouseId: string,
  input: {
    customerCode: string
    externalRef?: string | null
    requiredShipDate?: string | null
    shipTo: OrderAddress
    billTo?: OrderAddress | null
    lines: Array<{ sku: string; uom?: string; orderedQty: number }>
  },
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function allocateOutboundOrder(
  warehouseId: string,
  orderNumber: string,
  version: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/allocate`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}

export function cancelOutboundOrder(
  warehouseId: string,
  orderNumber: string,
  version: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/cancel`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}

export function placeOrderHold(
  warehouseId: string,
  orderNumber: string,
  input: { version: number; reason: string },
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/holds`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function releaseOrderHold(
  warehouseId: string,
  orderNumber: string,
  holdId: string,
  version: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/holds/${encodeSeg(holdId)}`,
    { method: 'DELETE', body: { version }, idempotencyKey },
  )
}

export function shipOutboundOrder(
  warehouseId: string,
  orderNumber: string,
  input: { version: number; carrier: string; tracking?: string | null },
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/ship`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

// ---- Packing Sessions (carton ops use session.version, start uses order.version)

export function startPackingSession(
  warehouseId: string,
  orderNumber: string,
  orderVersion: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/packing-sessions`,
    { method: 'POST', body: { version: orderVersion }, idempotencyKey },
  )
}

export function addPackCarton(
  warehouseId: string,
  orderNumber: string,
  sessionId: string,
  input: {
    version: number
    cartonTypeCode: string
    lines: Array<{ lineNo: number; baseQuantity: number }>
  },
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/packing-sessions/${encodeSeg(sessionId)}/cartons`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function removePackCarton(
  warehouseId: string,
  orderNumber: string,
  sessionId: string,
  cartonId: string,
  sessionVersion: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/packing-sessions/${encodeSeg(sessionId)}/cartons/${encodeSeg(cartonId)}`,
    { method: 'DELETE', body: { version: sessionVersion }, idempotencyKey },
  )
}

export function closePackingSession(
  warehouseId: string,
  orderNumber: string,
  sessionId: string,
  sessionVersion: number,
  idempotencyKey?: string,
): Promise<OutboundOrderDetails> {
  return apiRequest<OutboundOrderDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/packing-sessions/${encodeSeg(sessionId)}/close`,
    { method: 'POST', body: { version: sessionVersion }, idempotencyKey },
  )
}

// ---- Pick Waves & Pick Tasks

export function listPickWaves(
  warehouseId: string,
  params: { after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<PickWave>> {
  return apiRequest<CursorPage<PickWave>>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/waves`,
    { query: { after: params.after, limit: params.limit }, signal },
  )
}

export function getPickWave(
  warehouseId: string,
  waveNumber: string,
  signal?: AbortSignal,
): Promise<PickWaveDetails> {
  return apiRequest<PickWaveDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/waves/${encodeSeg(waveNumber)}`,
    { signal },
  )
}

export function createPickWave(
  warehouseId: string,
  orderNumbers: string[],
  idempotencyKey?: string,
): Promise<PickWaveDetails> {
  return apiRequest<PickWaveDetails>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/waves`,
    { method: 'POST', body: { orderNumbers }, idempotencyKey },
  )
}

export function confirmPickTask(
  warehouseId: string,
  waveNumber: string,
  taskId: string,
  input: { version: number; pickedQuantity: number },
  idempotencyKey?: string,
): Promise<unknown> {
  return apiRequest<unknown>(
    `/outbound/warehouses/${encodeSeg(warehouseId)}/waves/${encodeSeg(waveNumber)}/tasks/${encodeSeg(taskId)}/confirm`,
    { method: 'POST', body: input, idempotencyKey },
  )
}
