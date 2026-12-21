import type { ZodFlatError } from './types'

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api'

export type QueryValue = string | number | boolean | null | undefined

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: Record<string, QueryValue>
  body?: unknown
  headers?: Record<string, string>
  idempotencyKey?: string
  skipAuth?: boolean
  suppressUnauthorizedEvent?: boolean
  signal?: AbortSignal
}

export class ApiError extends Error {
  readonly status: number
  readonly fieldErrors: Record<string, string[]>
  readonly formErrors: string[]
  readonly retryAfterSeconds: number | null
  readonly isConflict: boolean
  readonly isUnauthorized: boolean

  constructor(options: {
    status: number
    message: string
    fieldErrors?: Record<string, string[]>
    formErrors?: string[]
    retryAfterSeconds?: number | null
  }) {
    super(options.message)
    this.name = 'ApiError'
    this.status = options.status
    this.fieldErrors = options.fieldErrors ?? {}
    this.formErrors = options.formErrors ?? []
    this.retryAfterSeconds = options.retryAfterSeconds ?? null
    this.isConflict = options.status === 409
    this.isUnauthorized = options.status === 401
  }
}

let getToken: () => string | null = () => null
let onUnauthorized: () => void = () => {}

export function configureApiAuth(config: {
  getToken: () => string | null
  onUnauthorized: () => void
}): void {
  getToken = config.getToken
  onUnauthorized = config.onUnauthorized
}

/** Encode a business code, SKU, or barcode so `/` or special chars stay inside one path segment. */
export function encodeSeg(segment: string): string {
  return encodeURIComponent(segment)
}

function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const base = API_BASE.replace(/\/$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const url = `${base}${normalizedPath}`
  if (!query) return url
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `${url}?${qs}` : url
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null
  const seconds = Number.parseInt(header, 10)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds
  return null
}

function isZodFlatError(value: unknown): value is ZodFlatError {
  if (typeof value !== 'object' || value === null) return false
  return 'fieldErrors' in value || 'formErrors' in value
}

function normalizeFieldErrors(raw: Record<string, string[] | undefined> | undefined): Record<string, string[]> {
  if (!raw) return {}
  const result: Record<string, string[]> = {}
  for (const [key, messages] of Object.entries(raw)) {
    if (Array.isArray(messages) && messages.length > 0) {
      result[key] = messages
    }
  }
  return result
}

async function parseError(res: Response): Promise<ApiError> {
  const retryAfterSeconds = parseRetryAfter(res.headers.get('Retry-After'))
  let payload: unknown = null
  const contentType = res.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      payload = await res.json()
    } catch {
      payload = null
    }
  }

  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const errMessage = String((payload as { error: unknown }).error)
    return new ApiError({ status: res.status, message: errMessage, retryAfterSeconds })
  }

  if (res.status === 400 && isZodFlatError(payload)) {
    const fieldErrors = normalizeFieldErrors(payload.fieldErrors)
    const formErrors = Array.isArray(payload.formErrors) ? payload.formErrors : []
    const firstField = Object.entries(fieldErrors)[0]
    const message =
      formErrors[0] ??
      (firstField ? `${firstField[0]}: ${firstField[1][0]}` : 'Please review the highlighted fields.')
    return new ApiError({
      status: res.status,
      message,
      fieldErrors,
      formErrors,
      retryAfterSeconds,
    })
  }

  return new ApiError({
    status: res.status,
    message: res.statusText || `Request failed (${res.status})`,
    retryAfterSeconds,
  })
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const isMutation = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }

  if (!options.skipAuth) {
    const token = getToken()
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
  }

  // Identity routes are excluded from backend idempotency middleware (ADR 0006).
  if (isMutation && !path.startsWith('/identity')) {
    headers['Idempotency-Key'] = options.idempotencyKey ?? generateIdempotencyKey()
  }

  const hasBody = options.body !== undefined
  if (hasBody) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(buildUrl(path, options.query), {
    method,
    headers,
    body: hasBody ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  })

  if (!response.ok) {
    const error = await parseError(response)
    if (error.isUnauthorized && !options.suppressUnauthorizedEvent && !options.skipAuth) {
      onUnauthorized()
    }
    throw error
  }

  if (response.status === 204) {
    return undefined as T
  }

  return (await response.json()) as T
}
