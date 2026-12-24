import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../src/api/client'
import { AuthContext, type AuthContextValue } from '../../../../src/auth/auth-context'
import { LoginPage } from '../../../../src/features/auth/LoginPage'

function renderLogin(loginImpl: AuthContextValue['login']) {
  const value: AuthContextValue = {
    status: 'anonymous',
    token: null,
    me: null,
    login: loginImpl,
    logout: vi.fn(),
    refreshMe: vi.fn(),
  }
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <AuthContext.Provider value={value}>
        <LoginPage />
      </AuthContext.Provider>
    </MemoryRouter>,
  )
}

describe('LoginPage', () => {
  it('preserves username and shows alert on 401 invalid credentials', async () => {
    const user = userEvent.setup()
    const login = vi.fn().mockRejectedValue(new ApiError({ status: 401, message: 'invalid' }))
    renderLogin(login)

    await user.type(screen.getByLabelText(/username/i), 'admin')
    await user.type(screen.getByLabelText(/password/i), 'wrong-password')
    await user.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/invalid username or password/i)
    })
    expect(screen.getByLabelText(/username/i)).toHaveValue('admin')
    expect(screen.getByLabelText(/password/i)).toHaveValue('')
  })

  it('locks submit and shows Retry-After countdown on 429', async () => {
    const user = userEvent.setup()
    const login = vi
      .fn()
      .mockRejectedValue(new ApiError({ status: 429, message: 'locked', retryAfterSeconds: 30 }))
    renderLogin(login)

    await user.type(screen.getByLabelText(/username/i), 'admin')
    await user.type(screen.getByLabelText(/password/i), 'wrong-password')
    await user.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/30s/i)
    })
    expect(screen.getByRole('button', { name: /try again in 30s/i })).toBeDisabled()
  })
})
