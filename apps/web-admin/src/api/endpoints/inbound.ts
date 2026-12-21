import { apiRequest, encodeSeg } from '../client'
import type { AuditedFields, CursorPage } from '../types'

export const INBOUND_ORDER_TYPES = ['PO', 'TRANSFER', 'RETURN'] as const
export type InboundOrderType = (typeof INBOUND_ORDER_TYPES)[number]

export const CREATABLE_INBOUND_TYPES = ['PO', 'TRANSFER'] as const
export type CreatableInboundType = (typeof CREATABLE_INBOUND_TYPES)[number]

export const INBOUND_ORDER_STATUSES = [
  'EXPECTED',
  'ARRIVING',
  'RECEIVING',
  'RECEIVED',
  'PUTAWAY_COMPLETE',
  'CANCELLED',
] as const
export type InboundOrderStatus = (typeof INBOUND_ORDER_STATUSES)[number]

export const ASN_STATUSES = ['ANNOUNCED', 'ARRIVED', 'RECEIVED', 'CANCELLED'] as const
export type AsnStatus = (typeof ASN_STATUSES)[number]

export interface InboundOrderLine {
  lineNo: number
  sku: string
  uom: string
  expectedQty: number
  expectedBaseQty: number
  status: string
}

export interface InboundOrderHeader extends AuditedFields {
  number: string
  type: InboundOrderType
  supplierCode: string | null
  status: InboundOrderStatus
  expectedDate: string | null
  externalRef: string | null
}

export interface InboundOrderWithLines extends InboundOrderHeader {
  lines: InboundOrderLine[]
}

export interface AsnLine {
  lineNo: number
  orderLineNo: number
  sku: string
  uom: string
  qty: number
  qtyBase: number
  lotCode: string | null
  expiryDate: string | null
}

export interface AsnHeader extends AuditedFields {
  number: string
  orderNumber: string
  carrier: string | null
  tracking: string | null
  eta: string | null
  status: AsnStatus
}

export interface AsnWithLines extends AsnHeader {
  lines: AsnLine[]
}

// ---- Inbound Orders

export function listInboundOrders(
  warehouseId: string,
  params: {
    status?: InboundOrderStatus
    type?: InboundOrderType
    supplierCode?: string
    after?: string
    limit?: number
  } = {},
  signal?: AbortSignal,
): Promise<CursorPage<InboundOrderHeader>> {
  return apiRequest<CursorPage<InboundOrderHeader>>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders`,
    {
      query: {
        status: params.status,
        type: params.type,
        supplierCode: params.supplierCode,
        after: params.after,
        limit: params.limit,
      },
      signal,
    },
  )
}

export function getInboundOrder(
  warehouseId: string,
  orderNumber: string,
  signal?: AbortSignal,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}`,
    { signal },
  )
}

export function createInboundOrder(
  warehouseId: string,
  input: {
    type?: CreatableInboundType
    supplierCode?: string | null
    expectedDate?: string | null
    externalRef?: string | null
    lines: Array<{ sku: string; uom?: string; expectedQty: number }>
  },
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function updateInboundOrder(
  warehouseId: string,
  orderNumber: string,
  input: { version: number; expectedDate?: string | null; externalRef?: string | null },
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function cancelInboundOrder(
  warehouseId: string,
  orderNumber: string,
  version: number,
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/cancel`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}

export function addInboundOrderLine(
  warehouseId: string,
  orderNumber: string,
  input: { version: number; sku: string; uom?: string; expectedQty: number },
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/lines`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function updateInboundOrderLine(
  warehouseId: string,
  orderNumber: string,
  lineNo: number,
  input: { version: number; uom?: string; expectedQty?: number },
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/lines/${lineNo}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function removeInboundOrderLine(
  warehouseId: string,
  orderNumber: string,
  lineNo: number,
  version: number,
  idempotencyKey?: string,
): Promise<InboundOrderWithLines> {
  return apiRequest<InboundOrderWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/lines/${lineNo}`,
    { method: 'DELETE', query: { version }, idempotencyKey },
  )
}

// ---- Advance Ship Notices (ASNs)

export function createAsn(
  warehouseId: string,
  orderNumber: string,
  input: {
    carrier?: string | null
    tracking?: string | null
    eta?: string | null
    lines: Array<{
      orderLineNo: number
      qty: number
      lotCode?: string | null
      expiryDate?: string | null
    }>
  },
  idempotencyKey?: string,
): Promise<AsnWithLines> {
  return apiRequest<AsnWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/orders/${encodeSeg(orderNumber)}/asns`,
    { method: 'POST', body: input, idempotencyKey },
  )
}

export function listAsns(
  warehouseId: string,
  params: { status?: AsnStatus; orderNumber?: string; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<AsnHeader>> {
  return apiRequest<CursorPage<AsnHeader>>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/asns`,
    {
      query: {
        status: params.status,
        orderNumber: params.orderNumber,
        after: params.after,
        limit: params.limit,
      },
      signal,
    },
  )
}

export function getAsn(
  warehouseId: string,
  asnNumber: string,
  signal?: AbortSignal,
): Promise<AsnWithLines> {
  return apiRequest<AsnWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/asns/${encodeSeg(asnNumber)}`,
    { signal },
  )
}

export function updateAsn(
  warehouseId: string,
  asnNumber: string,
  input: { version: number; carrier?: string | null; tracking?: string | null; eta?: string | null },
  idempotencyKey?: string,
): Promise<AsnWithLines> {
  return apiRequest<AsnWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/asns/${encodeSeg(asnNumber)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function cancelAsn(
  warehouseId: string,
  asnNumber: string,
  version: number,
  idempotencyKey?: string,
): Promise<AsnWithLines> {
  return apiRequest<AsnWithLines>(
    `/inbound/warehouses/${encodeSeg(warehouseId)}/asns/${encodeSeg(asnNumber)}/cancel`,
    { method: 'POST', body: { version }, idempotencyKey },
  )
}
