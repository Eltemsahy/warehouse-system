export const AUTH_STORAGE_KEY = 'cargo.auth.v1'
export const WAREHOUSE_STORAGE_KEY = 'cargo.warehouse.v1'

interface StoredAuth {
  token: string
}

const memoryFallback = new Map<string, string>()

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return memoryFallback.get(key) ?? null
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    memoryFallback.set(key, value)
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    memoryFallback.delete(key)
  }
}

export function readStoredToken(): string | null {
  const raw = safeGet(AUTH_STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAuth>
    return typeof parsed.token === 'string' && parsed.token.length > 0 ? parsed.token : null
  } catch {
    safeRemove(AUTH_STORAGE_KEY)
    return null
  }
}

export function writeStoredToken(token: string | null): void {
  if (!token) {
    safeRemove(AUTH_STORAGE_KEY)
    return
  }
  const payload: StoredAuth = { token }
  safeSet(AUTH_STORAGE_KEY, JSON.stringify(payload))
}

export function readStoredWarehouseId(): string | null {
  const raw = safeGet(WAREHOUSE_STORAGE_KEY)
  return raw && raw.length > 0 ? raw : null
}

export function writeStoredWarehouseId(warehouseId: string | null): void {
  if (!warehouseId) {
    safeRemove(WAREHOUSE_STORAGE_KEY)
    return
  }
  safeSet(WAREHOUSE_STORAGE_KEY, warehouseId)
}
