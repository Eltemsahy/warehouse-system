import type { UserAccess } from '../api/endpoints/identity'

export const PERMISSIONS = {
  IDENTITY_USERS_READ: 'identity.users.read',
  IDENTITY_USERS_MANAGE: 'identity.users.manage',
  IDENTITY_ACCESS_MANAGE: 'identity.access.manage',
  LOCATIONS_READ: 'locations.read',
  LOCATIONS_MANAGE: 'locations.manage',
  CATALOG_READ: 'catalog.read',
  CATALOG_MANAGE: 'catalog.manage',
  INVENTORY_READ: 'inventory.read',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_TRANSFER: 'inventory.transfer',
  AUDIT_READ: 'audit.read',
  INBOUND_READ: 'inbound.read',
  INBOUND_MANAGE: 'inbound.manage',
  OUTBOUND_READ: 'outbound.read',
  OUTBOUND_MANAGE: 'outbound.manage',
  OUTBOUND_PICK: 'outbound.pick',
  OUTBOUND_PACK: 'outbound.pack',
  OUTBOUND_SHIP: 'outbound.ship',
} as const

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS]

const permissionCache = new WeakMap<UserAccess, Set<string>>()
const warehouseCache = new WeakMap<UserAccess, Set<string>>()

function permissionSetOf(access: UserAccess): Set<string> {
  let set = permissionCache.get(access)
  if (!set) {
    set = new Set(access.permissions)
    permissionCache.set(access, set)
  }
  return set
}

function warehouseSetOf(access: UserAccess): Set<string> {
  let set = warehouseCache.get(access)
  if (!set) {
    set = new Set(access.warehouseIds.map((id) => id.toLowerCase()))
    warehouseCache.set(access, set)
  }
  return set
}

/** Client-side mirror of modules/identity/domain/model.ts `can()` (server remains authoritative). */
export function can(
  access: UserAccess | null | undefined,
  permission: PermissionCode | string,
  warehouseId?: string,
): boolean {
  if (!access) return false
  if (!permissionSetOf(access).has(permission)) return false
  if (warehouseId === undefined || access.allWarehouses) return true
  return warehouseSetOf(access).has(warehouseId.toLowerCase())
}
