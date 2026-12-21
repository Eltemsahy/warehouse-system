import { apiRequest, encodeSeg } from '../client'
import type { AuditedFields, CursorPage, ListWrapper } from '../types'

export const WAREHOUSE_STATUSES = ['ACTIVE', 'INACTIVE'] as const
export type WarehouseStatus = (typeof WAREHOUSE_STATUSES)[number]

export const ZONE_TYPES = [
  'RECEIVING',
  'STORAGE',
  'PICKING',
  'PACKING',
  'SHIPPING',
  'QUARANTINE',
] as const
export type ZoneType = (typeof ZONE_TYPES)[number]

export const LOCATION_STATUSES = ['AVAILABLE', 'BLOCKED'] as const
export type LocationStatus = (typeof LOCATION_STATUSES)[number]

export interface Warehouse extends AuditedFields {
  id: string
  code: string
  name: string
  address: string | null
  timezone: string
  status: WarehouseStatus
}

export interface Zone extends AuditedFields {
  id: string
  warehouseId: string
  code: string
  type: ZoneType
  isActive: boolean
}

export interface LocationCapacity {
  maxUnits: number | null
  maxWeight: number | null
  maxVolume: number | null
  maxLpns: number | null
}

export interface LocationItem extends AuditedFields {
  id: string
  warehouseId: string
  zoneId: string | null
  code: string
  type: string
  isPickable: boolean
  isStorable: boolean
  isStaging: boolean
  aisle: string | null
  bay: string | null
  level: string | null
  position: string | null
  status: LocationStatus
  isActive: boolean
  capacity: LocationCapacity | null
  storageClasses: string[]
}

export interface LocationType {
  code: string
  name: string
  isPickable: boolean
  isStorable: boolean
  isStaging: boolean
}

export interface StorageClass {
  code: string
  name: string
}

export function listWarehouses(signal?: AbortSignal): Promise<ListWrapper<Warehouse>> {
  return apiRequest<ListWrapper<Warehouse>>('/locations/warehouses', { signal })
}

export function getWarehouse(warehouseId: string, signal?: AbortSignal): Promise<Warehouse> {
  return apiRequest<Warehouse>(`/locations/warehouses/${encodeSeg(warehouseId)}`, { signal })
}

export function createWarehouse(
  input: { code: string; name: string; address?: string | null; timezone?: string },
  idempotencyKey?: string,
): Promise<Warehouse> {
  return apiRequest<Warehouse>('/locations/warehouses', {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updateWarehouse(
  warehouseId: string,
  input: {
    version: number
    name?: string
    address?: string | null
    timezone?: string
    status?: WarehouseStatus
  },
  idempotencyKey?: string,
): Promise<Warehouse> {
  return apiRequest<Warehouse>(`/locations/warehouses/${encodeSeg(warehouseId)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey,
  })
}

export function listZones(warehouseId: string, signal?: AbortSignal): Promise<ListWrapper<Zone>> {
  return apiRequest<ListWrapper<Zone>>(`/locations/warehouses/${encodeSeg(warehouseId)}/zones`, {
    signal,
  })
}

export function createZone(
  warehouseId: string,
  input: { code: string; type: ZoneType },
  idempotencyKey?: string,
): Promise<Zone> {
  return apiRequest<Zone>(`/locations/warehouses/${encodeSeg(warehouseId)}/zones`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function updateZone(
  warehouseId: string,
  zoneId: string,
  input: { version: number; type?: ZoneType; isActive?: boolean },
  idempotencyKey?: string,
): Promise<Zone> {
  return apiRequest<Zone>(
    `/locations/warehouses/${encodeSeg(warehouseId)}/zones/${encodeSeg(zoneId)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export interface ListLocationsParams {
  zoneId?: string
  type?: string
  status?: LocationStatus
  active?: 'true' | 'false'
  after?: string
  limit?: number
}

export function listLocations(
  warehouseId: string,
  params: ListLocationsParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<LocationItem>> {
  return apiRequest<CursorPage<LocationItem>>(
    `/locations/warehouses/${encodeSeg(warehouseId)}/locations`,
    {
      query: {
        zoneId: params.zoneId,
        type: params.type,
        status: params.status,
        active: params.active,
        after: params.after,
        limit: params.limit,
      },
      signal,
    },
  )
}

export function getLocation(
  warehouseId: string,
  code: string,
  signal?: AbortSignal,
): Promise<LocationItem> {
  return apiRequest<LocationItem>(
    `/locations/warehouses/${encodeSeg(warehouseId)}/locations/${encodeSeg(code)}`,
    { signal },
  )
}

export interface CreateLocationInput {
  code: string
  zoneId?: string | null
  type: string
  aisle?: string | null
  bay?: string | null
  level?: string | null
  position?: string | null
  capacity?: Partial<LocationCapacity> | null
  storageClasses?: string[]
}

export function createLocation(
  warehouseId: string,
  input: CreateLocationInput,
  idempotencyKey?: string,
): Promise<LocationItem> {
  return apiRequest<LocationItem>(`/locations/warehouses/${encodeSeg(warehouseId)}/locations`, {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export interface UpdateLocationInput {
  version: number
  zoneId?: string | null
  type?: string
  aisle?: string | null
  bay?: string | null
  level?: string | null
  position?: string | null
  status?: LocationStatus
  isActive?: boolean
  capacity?: Partial<LocationCapacity> | null
  storageClasses?: string[]
}

export function updateLocation(
  warehouseId: string,
  code: string,
  input: UpdateLocationInput,
  idempotencyKey?: string,
): Promise<LocationItem> {
  return apiRequest<LocationItem>(
    `/locations/warehouses/${encodeSeg(warehouseId)}/locations/${encodeSeg(code)}`,
    { method: 'PATCH', body: input, idempotencyKey },
  )
}

export function listLocationTypes(signal?: AbortSignal): Promise<ListWrapper<LocationType>> {
  return apiRequest<ListWrapper<LocationType>>('/locations/location-types', { signal })
}

export function createLocationType(
  input: {
    code: string
    name: string
    isPickable?: boolean
    isStorable?: boolean
    isStaging?: boolean
  },
  idempotencyKey?: string,
): Promise<LocationType> {
  return apiRequest<LocationType>('/locations/location-types', {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}

export function listStorageClasses(signal?: AbortSignal): Promise<ListWrapper<StorageClass>> {
  return apiRequest<ListWrapper<StorageClass>>('/locations/storage-classes', { signal })
}

export function createStorageClass(
  input: { code: string; name: string },
  idempotencyKey?: string,
): Promise<StorageClass> {
  return apiRequest<StorageClass>('/locations/storage-classes', {
    method: 'POST',
    body: input,
    idempotencyKey,
  })
}
