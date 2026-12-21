import { apiRequest, encodeSeg } from '../client'
import type { AuditedFields, CursorPage, ListWrapper } from '../types'

export const ITEM_STATUSES = ['ACTIVE', 'INACTIVE'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

export const BARCODE_TYPES = ['EAN13', 'EAN8', 'UPC_A', 'ITF14', 'CODE128', 'OTHER'] as const
export type BarcodeType = (typeof BARCODE_TYPES)[number]

export const SUPPLIER_STATUSES = ['ACTIVE', 'INACTIVE'] as const
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number]

export const CUSTOMER_STATUSES = ['ACTIVE', 'INACTIVE'] as const
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number]

export const ADDRESS_TYPES = ['SHIP', 'BILL'] as const
export type AddressType = (typeof ADDRESS_TYPES)[number]

export interface Uom {
  code: string
  name: string
}

export interface Category {
  code: string
  name: string
  parent: string | null
  updatedAt: string
  version: number
}

export interface ItemUnit {
  uom: string
  qtyInBase: number
  length: number | null
  width: number | null
  height: number | null
  weight: number | null
  updatedAt: string
  version: number
}

export interface ItemSummary extends AuditedFields {
  id: string
  sku: string
  description: string
  category: string | null
  baseUom: string
  status: ItemStatus
  isLotTracked: boolean
  isSerialTracked: boolean
  hasExpiry: boolean
  shelfLifeDays: number | null
}

export interface ItemDetail extends ItemSummary {
  units: ItemUnit[]
}

export interface ItemBarcode {
  barcode: string
  type: BarcodeType
  uom: string
  qtyInBase: number
}

export interface ScannedBarcode extends ItemBarcode {
  item: {
    sku: string
    description: string
    status: ItemStatus
    baseUom: string
  }
}

export interface Supplier extends AuditedFields {
  code: string
  name: string
  status: SupplierStatus
  leadTimeDays: number | null
}

export interface ItemSupplierLink {
  supplier: { code: string; name: string; status: SupplierStatus }
  supplierSku: string | null
  isPrimary: boolean
  version: number
}

export interface Customer extends AuditedFields {
  code: string
  name: string
  status: CustomerStatus
  defaultCarrierService: string | null
}

export interface CustomerAddress {
  id: string
  type: AddressType
  lines: string[]
  city: string
  region: string | null
  postal: string | null
  country: string
  isDefault: boolean
  version: number
}

// ---- UoMs & Categories

export function listUoms(signal?: AbortSignal): Promise<ListWrapper<Uom>> {
  return apiRequest<ListWrapper<Uom>>('/catalog/uoms', { signal })
}

export function createUom(input: { code: string; name: string }, idempotencyKey?: string): Promise<Uom> {
  return apiRequest<Uom>('/catalog/uoms', { method: 'POST', body: input, idempotencyKey })
}

export function listCategories(signal?: AbortSignal): Promise<ListWrapper<Category>> {
  return apiRequest<ListWrapper<Category>>('/catalog/categories', { signal })
}

export function createCategory(
  input: { code: string; name: string; parent?: string | null },
  idempotencyKey?: string,
): Promise<Category> {
  return apiRequest<Category>('/catalog/categories', { method: 'POST', body: input, idempotencyKey })
}

export function renameCategory(
  code: string,
  input: { version: number; name: string },
  idempotencyKey?: string,
): Promise<Category> {
  return apiRequest<Category>(`/catalog/categories/${encodeSeg(code)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

// ---- Items

export interface CreateItemUnitInput {
  uom: string
  qtyInBase?: number
  length?: number | null
  width?: number | null
  height?: number | null
  weight?: number | null
}

export interface CreateItemInput {
  sku: string
  description: string
  baseUom: string
  category?: string | null
  isLotTracked?: boolean
  isSerialTracked?: boolean
  hasExpiry?: boolean
  shelfLifeDays?: number | null
  units?: CreateItemUnitInput[]
}

export function listItems(
  params: { status?: ItemStatus; category?: string; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<ItemSummary>> {
  return apiRequest<CursorPage<ItemSummary>>('/catalog/items', {
    query: {
      status: params.status,
      category: params.category,
      after: params.after,
      limit: params.limit,
    },
    signal,
  })
}

export function getItem(sku: string, signal?: AbortSignal): Promise<ItemDetail> {
  return apiRequest<ItemDetail>(`/catalog/items/${encodeSeg(sku)}`, { signal })
}

export function createItem(input: CreateItemInput, idempotencyKey?: string): Promise<ItemDetail> {
  return apiRequest<ItemDetail>('/catalog/items', { method: 'POST', body: input, idempotencyKey })
}

export function updateItem(
  sku: string,
  input: {
    version: number
    description?: string
    category?: string | null
    status?: ItemStatus
    shelfLifeDays?: number | null
  },
  idempotencyKey?: string,
): Promise<ItemDetail> {
  return apiRequest<ItemDetail>(`/catalog/items/${encodeSeg(sku)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

// ---- Item Units

export function listItemUnits(sku: string, signal?: AbortSignal): Promise<ListWrapper<ItemUnit>> {
  return apiRequest<ListWrapper<ItemUnit>>(`/catalog/items/${encodeSeg(sku)}/units`, { signal })
}

export function addItemUnit(
  sku: string,
  input: {
    uom: string
    qtyInBase: number
    length?: number | null
    width?: number | null
    height?: number | null
    weight?: number | null
  },
  idempotencyKey?: string,
): Promise<ItemUnit> {
  return apiRequest<ItemUnit>(`/catalog/items/${encodeSeg(sku)}/units`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updateItemUnit(
  sku: string,
  uom: string,
  input: {
    version: number
    qtyInBase?: number
    length?: number | null
    width?: number | null
    height?: number | null
    weight?: number | null
  },
  idempotencyKey?: string,
): Promise<ItemUnit> {
  return apiRequest<ItemUnit>(`/catalog/items/${encodeSeg(sku)}/units/${encodeSeg(uom)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

// ---- Barcodes

export function listItemBarcodes(sku: string, signal?: AbortSignal): Promise<ListWrapper<ItemBarcode>> {
  return apiRequest<ListWrapper<ItemBarcode>>(`/catalog/items/${encodeSeg(sku)}/barcodes`, { signal })
}

export function addItemBarcode(
  sku: string,
  input: { barcode: string; uom: string; type?: BarcodeType },
  idempotencyKey?: string,
): Promise<ItemBarcode> {
  return apiRequest<ItemBarcode>(`/catalog/items/${encodeSeg(sku)}/barcodes`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function deleteItemBarcode(sku: string, barcode: string, idempotencyKey?: string): Promise<void> {
  return apiRequest<void>(`/catalog/items/${encodeSeg(sku)}/barcodes/${encodeSeg(barcode)}`, {
    method: 'DELETE',
    idempotencyKey,
  })
}

export function resolveBarcode(barcode: string, signal?: AbortSignal): Promise<ScannedBarcode> {
  return apiRequest<ScannedBarcode>(`/catalog/barcodes/${encodeSeg(barcode)}`, { signal })
}

// ---- Suppliers

export function listSuppliers(
  params: { status?: SupplierStatus; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<Supplier>> {
  return apiRequest<CursorPage<Supplier>>('/catalog/suppliers', {
    query: { status: params.status, after: params.after, limit: params.limit },
    signal,
  })
}

export function getSupplier(code: string, signal?: AbortSignal): Promise<Supplier> {
  return apiRequest<Supplier>(`/catalog/suppliers/${encodeSeg(code)}`, { signal })
}

export function createSupplier(
  input: { code: string; name: string; leadTimeDays?: number | null },
  idempotencyKey?: string,
): Promise<Supplier> {
  return apiRequest<Supplier>('/catalog/suppliers', { method: 'POST', body: input, idempotencyKey })
}

export function updateSupplier(
  code: string,
  input: { version: number; name?: string; status?: SupplierStatus; leadTimeDays?: number | null },
  idempotencyKey?: string,
): Promise<Supplier> {
  return apiRequest<Supplier>(`/catalog/suppliers/${encodeSeg(code)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

export function listItemSuppliers(
  sku: string,
  signal?: AbortSignal,
): Promise<ListWrapper<ItemSupplierLink>> {
  return apiRequest<ListWrapper<ItemSupplierLink>>(`/catalog/items/${encodeSeg(sku)}/suppliers`, {
    signal,
  })
}

export function linkItemSupplier(
  sku: string,
  supplierCode: string,
  input: { supplierSku?: string | null; isPrimary?: boolean },
  idempotencyKey?: string,
): Promise<ItemSupplierLink> {
  return apiRequest<ItemSupplierLink>(
    `/catalog/items/${encodeSeg(sku)}/suppliers/${encodeSeg(supplierCode)}`,
    { method: 'PUT', body: input, idempotencyKey },
  )
}

export function unlinkItemSupplier(
  sku: string,
  supplierCode: string,
  idempotencyKey?: string,
): Promise<void> {
  return apiRequest<void>(
    `/catalog/items/${encodeSeg(sku)}/suppliers/${encodeSeg(supplierCode)}`,
    { method: 'DELETE', idempotencyKey },
  )
}

// ---- Customers & Addresses

export function listCustomers(
  params: { status?: CustomerStatus; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<Customer>> {
  return apiRequest<CursorPage<Customer>>('/catalog/customers', {
    query: { status: params.status, after: params.after, limit: params.limit },
    signal,
  })
}

export function getCustomer(code: string, signal?: AbortSignal): Promise<Customer> {
  return apiRequest<Customer>(`/catalog/customers/${encodeSeg(code)}`, { signal })
}

export function createCustomer(
  input: { code: string; name: string; defaultCarrierService?: string | null },
  idempotencyKey?: string,
): Promise<Customer> {
  return apiRequest<Customer>('/catalog/customers', { method: 'POST', body: input, idempotencyKey })
}

export function updateCustomer(
  code: string,
  input: {
    version: number
    name?: string
    status?: CustomerStatus
    defaultCarrierService?: string | null
  },
  idempotencyKey?: string,
): Promise<Customer> {
  return apiRequest<Customer>(`/catalog/customers/${encodeSeg(code)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

export function listCustomerAddresses(
  code: string,
  type?: AddressType,
  signal?: AbortSignal,
): Promise<ListWrapper<CustomerAddress>> {
  return apiRequest<ListWrapper<CustomerAddress>>(
    `/catalog/customers/${encodeSeg(code)}/addresses`,
    { query: { type }, signal },
  )
}

export interface AddAddressInput {
  type: AddressType
  lines: string[]
  city: string
  region?: string | null
  postal?: string | null
  country: string
  isDefault?: boolean
}

export function addCustomerAddress(
  code: string,
  input: AddAddressInput,
  idempotencyKey?: string,
): Promise<CustomerAddress> {
  return apiRequest<CustomerAddress>(`/catalog/customers/${encodeSeg(code)}/addresses`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updateCustomerAddress(
  code: string,
  addressId: string,
  input: {
    version: number
    lines?: string[]
    city?: string
    region?: string | null
    postal?: string | null
    country?: string
    isDefault?: boolean
  },
  idempotencyKey?: string,
): Promise<CustomerAddress> {
  return apiRequest<CustomerAddress>(
    `/catalog/customers/${encodeSeg(code)}/addresses/${encodeSeg(addressId)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function deleteCustomerAddress(
  code: string,
  addressId: string,
  idempotencyKey?: string,
): Promise<void> {
  return apiRequest<void>(
    `/catalog/customers/${encodeSeg(code)}/addresses/${encodeSeg(addressId)}`,
    { method: 'DELETE', idempotencyKey },
  )
}
