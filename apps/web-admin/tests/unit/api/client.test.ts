import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiRequest, configureApiAuth, encodeSeg } from '../../../src/api/client'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('apiRequest', () => {
  const onUnauthorized = vi.fn()

  beforeEach(() => {
    onUnauthorized.mockReset()
    configureApiAuth({ getToken: () => 'wms_test_token', onUnauthorized })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('attaches bearer token and encodes path segments with slashes', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ok: true }))
    await apiRequest(`/catalog/items/${encodeSeg('SKU/100')}`)
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/catalog/items/SKU%2F100',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer wms_test_token' }),
      }),
    )
  })

  it('sends Idempotency-Key on mutations outside /identity/*', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 201))
    await apiRequest('/locations/warehouses', { method: 'POST', body: { code: 'W1', name: 'One' } })
    const headers = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers['Idempotency-Key']).toBeTruthy()
  })

  it('omits Idempotency-Key on /identity/* routes', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}))
    await apiRequest('/identity/login', {
      method: 'POST',
      body: { username: 'admin', password: 'secret' },
      skipAuth: true,
      suppressUnauthorizedEvent: true,
    })
    const headers = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(headers['Idempotency-Key']).toBeUndefined()
  })

  it('forwards JSON body on DELETE', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}, 200))
    await apiRequest('/outbound/test', { method: 'DELETE', body: { version: 3 } })
    expect(fetchSpy.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ version: 3 }))
  })

  it('parses 400 Zod fieldErrors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ formErrors: [], fieldErrors: { code: ['Invalid code'] } }, 400),
    )
    await expect(apiRequest('/locations/warehouses', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 400,
      fieldErrors: { code: ['Invalid code'] },
    })
  })

  it('flags 409 conflict and parses 429 Retry-After', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'stale version' }, 409))
    await expect(apiRequest('/locations/warehouses/1', { method: 'PATCH', body: { version: 1 } })).rejects.toMatchObject({
      status: 409,
      isConflict: true,
      message: 'stale version',
    })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: 'locked' }, 429, { 'Retry-After': '45' }),
    )
    try {
      await apiRequest('/identity/login', { method: 'POST', skipAuth: true, suppressUnauthorizedEvent: true })
      expect.fail('should throw')
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect((err as ApiError).retryAfterSeconds).toBe(45)
    }
  })

  it('invokes onUnauthorized on 401 except when suppressed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'auth' }, 401))
    await expect(apiRequest('/locations/warehouses')).rejects.toMatchObject({ isUnauthorized: true })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'bad creds' }, 401))
    await expect(
      apiRequest('/identity/login', { method: 'POST', skipAuth: true, suppressUnauthorizedEvent: true }),
    ).rejects.toMatchObject({ isUnauthorized: true })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})
