import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { configureApiAuth } from '../api/client'
import {
  getMe,
  login as apiLogin,
  logout as apiLogout,
  type MeResponse,
} from '../api/endpoints/identity'
import { AuthContext, type AuthStatus } from './auth-context'
import { AUTH_STORAGE_KEY, readStoredToken, writeStoredToken } from './storage'

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [token, setToken] = useState<string | null>(() => readStoredToken())
  const [me, setMe] = useState<MeResponse | null>(null)
  const [status, setStatus] = useState<AuthStatus>(() =>
    readStoredToken() ? 'loading' : 'anonymous',
  )
  const tokenRef = useRef<string | null>(token)

  useEffect(() => {
    tokenRef.current = token
  }, [token])

  const clearSession = useCallback(() => {
    tokenRef.current = null
    writeStoredToken(null)
    setToken(null)
    setMe(null)
    setStatus('anonymous')
    queryClient.clear()
  }, [queryClient])

  useEffect(() => {
    configureApiAuth({
      getToken: () => tokenRef.current,
      onUnauthorized: clearSession,
    })
  }, [clearSession])

  // Hydrate user profile & permissions whenever a token exists without profile data.
  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    getMe(controller.signal)
      .then((profile) => {
        if (controller.signal.aborted) return
        setMe(profile)
        setStatus('authenticated')
      })
      .catch(() => {
        if (controller.signal.aborted) return
        clearSession()
      })
    return () => controller.abort()
  }, [token, clearSession])

  // Sync sign-in / sign-out across open tabs.
  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key !== AUTH_STORAGE_KEY) return
      const nextToken = readStoredToken()
      if (!nextToken) {
        tokenRef.current = null
        setToken(null)
        setMe(null)
        setStatus('anonymous')
        queryClient.clear()
        return
      }
      if (nextToken !== tokenRef.current) {
        tokenRef.current = nextToken
        setStatus('loading')
        setToken(nextToken)
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [queryClient])

  const login = useCallback(
    async (credentials: { username: string; password: string }): Promise<MeResponse> => {
      const loginRes = await apiLogin(credentials)
      tokenRef.current = loginRes.token
      writeStoredToken(loginRes.token)
      const profile = await getMe()
      queryClient.clear()
      setMe(profile)
      setToken(loginRes.token)
      setStatus('authenticated')
      return profile
    },
    [queryClient],
  )

  const logout = useCallback(async (): Promise<void> => {
    try {
      if (tokenRef.current) {
        await apiLogout()
      }
    } catch {
      // Session may already be expired/revoked; always clear locally.
    } finally {
      clearSession()
    }
  }, [clearSession])

  const refreshMe = useCallback(async (): Promise<MeResponse | null> => {
    if (!tokenRef.current) return null
    try {
      const profile = await getMe()
      setMe(profile)
      setStatus('authenticated')
      return profile
    } catch {
      clearSession()
      return null
    }
  }, [clearSession])

  const value = useMemo(
    () => ({ status, token, me, login, logout, refreshMe }),
    [status, token, me, login, logout, refreshMe],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
