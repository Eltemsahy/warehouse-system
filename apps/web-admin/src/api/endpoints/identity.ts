import { apiRequest, encodeSeg } from '../client'
import type { AuditedFields, CursorPage, ListWrapper } from '../types'

export const USER_STATUSES = ['ACTIVE', 'DISABLED'] as const
export type UserStatus = (typeof USER_STATUSES)[number]

export interface UserAccount extends AuditedFields {
  id: string
  username: string
  email: string | null
  displayName: string
  status: UserStatus
  locale: string
}

export interface UserAccess {
  permissions: string[]
  allWarehouses: boolean
  warehouseIds: string[]
}

export interface PermissionItem {
  code: string
  resource: string
  action: string
}

export interface RoleDefinition {
  code: string
  name: string
  description: string
  isSystem: boolean
  allWarehouses: boolean
  permissions: string[]
}

export interface LoginResponse {
  token: string
  tokenType: 'Bearer'
  expiresAt: string
  user: UserAccount
}

export interface MeResponse {
  user: UserAccount
  access: UserAccess
  session: { expiresAt: string }
}

// ---- Auth & self-service

export function login(credentials: { username: string; password: string }): Promise<LoginResponse> {
  return apiRequest<LoginResponse>('/identity/login', {
    method: 'POST',
    body: credentials,
    skipAuth: true,
    suppressUnauthorizedEvent: true,
  })
}

export function logout(): Promise<void> {
  return apiRequest<void>('/identity/logout', {
    method: 'POST',
    suppressUnauthorizedEvent: true,
  })
}

export function getMe(signal?: AbortSignal): Promise<MeResponse> {
  return apiRequest<MeResponse>('/identity/me', {
    signal,
    suppressUnauthorizedEvent: true,
  })
}

export function changeOwnPassword(input: {
  currentPassword: string
  newPassword: string
}): Promise<void> {
  return apiRequest<void>('/identity/me/password', {
    method: 'PUT',
    body: input,
    suppressUnauthorizedEvent: true,
  })
}

// ---- Admin: Permissions & Roles (fixed system catalog per ADR 0005)

export function listPermissions(signal?: AbortSignal): Promise<ListWrapper<PermissionItem>> {
  return apiRequest<ListWrapper<PermissionItem>>('/identity/permissions', { signal })
}

export function listRoles(signal?: AbortSignal): Promise<ListWrapper<RoleDefinition>> {
  return apiRequest<ListWrapper<RoleDefinition>>('/identity/roles', { signal })
}

// ---- Admin: Users

export function listUsers(
  params: { status?: UserStatus; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<CursorPage<UserAccount>> {
  return apiRequest<CursorPage<UserAccount>>('/identity/users', {
    query: {
      status: params.status,
      after: params.after,
      limit: params.limit,
    },
    signal,
  })
}

export function getUser(userId: string, signal?: AbortSignal): Promise<UserAccount> {
  return apiRequest<UserAccount>(`/identity/users/${encodeSeg(userId)}`, { signal })
}

export function createUser(input: {
  username: string
  email?: string | null
  displayName: string
  password: string
  locale?: string
}): Promise<UserAccount> {
  return apiRequest<UserAccount>('/identity/users', {
    method: 'POST',
    body: input,
  })
}

export function updateUser(
  userId: string,
  input: {
    version: number
    email?: string | null
    displayName?: string
    locale?: string
    status?: UserStatus
  },
): Promise<UserAccount> {
  return apiRequest<UserAccount>(`/identity/users/${encodeSeg(userId)}`, {
    method: 'PATCH',
    body: input,
  })
}

export function setUserPassword(userId: string, password: string): Promise<void> {
  return apiRequest<void>(`/identity/users/${encodeSeg(userId)}/password`, {
    method: 'PUT',
    body: { password },
  })
}

export function revokeUserSessions(userId: string): Promise<void> {
  return apiRequest<void>(`/identity/users/${encodeSeg(userId)}/sessions`, {
    method: 'DELETE',
  })
}

// ---- Admin: User Roles, Warehouses & Effective Access

export function getUserRoles(
  userId: string,
  signal?: AbortSignal,
): Promise<ListWrapper<RoleDefinition>> {
  return apiRequest<ListWrapper<RoleDefinition>>(`/identity/users/${encodeSeg(userId)}/roles`, {
    signal,
  })
}

export function assignUserRole(userId: string, roleCode: string): Promise<void> {
  return apiRequest<void>(`/identity/users/${encodeSeg(userId)}/roles/${encodeSeg(roleCode)}`, {
    method: 'PUT',
  })
}

export function removeUserRole(userId: string, roleCode: string): Promise<void> {
  return apiRequest<void>(`/identity/users/${encodeSeg(userId)}/roles/${encodeSeg(roleCode)}`, {
    method: 'DELETE',
  })
}

export function getUserWarehouses(
  userId: string,
  signal?: AbortSignal,
): Promise<ListWrapper<string>> {
  return apiRequest<ListWrapper<string>>(`/identity/users/${encodeSeg(userId)}/warehouses`, {
    signal,
  })
}

export function grantUserWarehouse(userId: string, warehouseId: string): Promise<void> {
  return apiRequest<void>(
    `/identity/users/${encodeSeg(userId)}/warehouses/${encodeSeg(warehouseId)}`,
    { method: 'PUT' },
  )
}

export function revokeUserWarehouse(userId: string, warehouseId: string): Promise<void> {
  return apiRequest<void>(
    `/identity/users/${encodeSeg(userId)}/warehouses/${encodeSeg(warehouseId)}`,
    { method: 'DELETE' },
  )
}

export function getUserAccess(userId: string, signal?: AbortSignal): Promise<UserAccess> {
  return apiRequest<UserAccess>(`/identity/users/${encodeSeg(userId)}/access`, { signal })
}
