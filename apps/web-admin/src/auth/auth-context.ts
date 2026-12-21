import { createContext, useContext } from 'react'
import type { MeResponse } from '../api/endpoints/identity'

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous'

export interface AuthContextValue {
  status: AuthStatus
  token: string | null
  me: MeResponse | null
  login: (credentials: { username: string; password: string }) => Promise<MeResponse>
  logout: () => Promise<void>
  refreshMe: () => Promise<MeResponse | null>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
