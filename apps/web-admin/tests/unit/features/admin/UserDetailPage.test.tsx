import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoleDefinition, UserAccess, UserAccount } from '../../../../src/api/endpoints/identity'
import { AuthContext, type AuthContextValue } from '../../../../src/auth/auth-context'
import { PERMISSIONS } from '../../../../src/auth/permissions'
import { ToastProvider } from '../../../../src/components/ui/ToastProvider'
import { WarehouseContext, type WarehouseContextValue } from '../../../../src/warehouse/warehouse-context'
import { UserDetailPage } from '../../../../src/features/admin/UserDetailPage'

const USER_ID = '11111111-1111-1111-1111-111111111111'
const WH_ID = '00000000-0000-0000-0000-000000000001'

const ADMIN_ROLE: RoleDefinition = {
  code: 'ADMIN',
  name: 'System administrator',
  description: 'Manages users and everything else.',
  isSystem: true,
  allWarehouses: true,
  permissions: ['identity.users.read', 'identity.access.manage'],
}

const PICKER_ROLE: RoleDefinition = {
  code: 'PICKER',
  name: 'Picker',
  description: 'Picks orders.',
  isSystem: true,
  allWarehouses: false,
  permissions: ['outbound.read', 'outbound.pick'],
}

const SAMPLE_USER: UserAccount = {
  id: USER_ID,
  username: 'admin',
  email: 'admin@example.com',
  displayName: 'Default Admin',
  status: 'ACTIVE',
  locale: 'en',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  version: 1,
}

const SAMPLE_ACCESS: UserAccess = {
  permissions: ['identity.users.read', 'identity.access.manage'],
  allWarehouses: true,
  warehouseIds: [],
}

function renderUserDetail(currentUserId = USER_ID) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()

    if (method === 'DELETE' && url.endsWith(`/identity/users/${USER_ID}/roles/ADMIN`)) {
      return new Response(
        JSON.stringify({
          error: 'the last active administrator cannot lose the administrator role',
        }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      )
    }

    if (url.endsWith('/identity/roles')) {
      return new Response(JSON.stringify({ items: [ADMIN_ROLE, PICKER_ROLE] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.endsWith(`/identity/users/${USER_ID}/roles`)) {
      return new Response(JSON.stringify({ items: [ADMIN_ROLE] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.endsWith(`/identity/users/${USER_ID}/warehouses`)) {
      return new Response(JSON.stringify({ items: [WH_ID] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.endsWith(`/identity/users/${USER_ID}/access`)) {
      return new Response(JSON.stringify(SAMPLE_ACCESS), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify(SAMPLE_USER), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const authValue: AuthContextValue = {
    status: 'authenticated',
    token: 'wms_test',
    me: {
      user: { ...SAMPLE_USER, id: currentUserId },
      access: {
        permissions: [
          PERMISSIONS.IDENTITY_USERS_READ,
          PERMISSIONS.IDENTITY_USERS_MANAGE,
          PERMISSIONS.IDENTITY_ACCESS_MANAGE,
        ],
        allWarehouses: true,
        warehouseIds: [],
      },
      session: { expiresAt: '2026-01-02T00:00:00.000Z' },
    },
    login: vi.fn(),
    logout: vi.fn(),
    refreshMe: vi.fn(),
  }

  const whValue: WarehouseContextValue = {
    warehouses: [
      {
        id: WH_ID,
        code: 'CAI-1',
        name: 'Cairo DC',
        timezone: 'Africa/Cairo',
        address: null,
        status: 'ACTIVE',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
    ],
    activeWarehouseId: WH_ID,
    activeWarehouse: null,
    setActiveWarehouseId: vi.fn(),
    isLoading: false,
    canReadLocations: true,
  }

  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthContext.Provider value={authValue}>
          <WarehouseContext.Provider value={whValue}>
            <MemoryRouter initialEntries={[`/app/admin/users/${USER_ID}`]}>
              <Routes>
                <Route path="/app/admin/users/:id" element={<UserDetailPage />} />
              </Routes>
            </MemoryRouter>
          </WarehouseContext.Provider>
        </AuthContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('UserDetailPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders effective access, resolved warehouse grant, and self sign-out warning', async () => {
    const user = userEvent.setup()
    renderUserDetail(USER_ID)

    await waitFor(() => {
      expect(screen.getByText('ALL WAREHOUSES')).toBeInTheDocument()
      expect(screen.getByText('Cairo DC')).toBeInTheDocument()
    })
    expect(screen.getByText('identity.access.manage')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /force sign-out/i }))
    expect(screen.getByText(/this is your own account/i)).toBeInTheDocument()
  })

  it('displays the 422 error banner when removing ADMIN from the last active administrator', async () => {
    const user = userEvent.setup()
    renderUserDetail(USER_ID)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^remove$/i })).toBeEnabled()
    })

    await user.click(screen.getByRole('button', { name: /^remove$/i }))

    await waitFor(() => {
      expect(
        screen.getByText(/last active administrator cannot lose the administrator role/i),
      ).toBeInTheDocument()
    })
  })
})
