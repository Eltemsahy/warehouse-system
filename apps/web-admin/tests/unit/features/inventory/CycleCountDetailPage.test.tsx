import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type CycleCountView } from '../../../../src/api/endpoints/inventory'
import { AuthContext, type AuthContextValue } from '../../../../src/auth/auth-context'
import { PERMISSIONS } from '../../../../src/auth/permissions'
import { ToastProvider } from '../../../../src/components/ui/ToastProvider'
import {
  WarehouseContext,
  type WarehouseContextValue,
} from '../../../../src/warehouse/warehouse-context'
import { CycleCountDetailPage } from '../../../../src/features/inventory/CycleCountDetailPage'

const WH_ID = '00000000-0000-0000-0000-000000000001'
const COUNT_ID = '11111111-1111-1111-1111-111111111111'

function makeCount(overrides: Partial<CycleCountView>): CycleCountView {
  return {
    id: COUNT_ID,
    warehouseId: WH_ID,
    locationId: 'A-01',
    status: 'COUNTING',
    lines: [{ sku: 'SKU-1', countedQuantity: null }],
    createdAt: '2026-01-01T10:00:00.000Z',
    createdBy: 'user-a',
    updatedAt: '2026-01-01T10:00:00.000Z',
    updatedBy: 'user-a',
    submittedAt: null,
    submittedBy: null,
    approvedAt: null,
    approvedBy: null,
    completedAt: null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    staleAt: null,
    staleBy: null,
    version: 1,
    ...overrides,
  }
}

function renderDetail(count: CycleCountView, currentUserId = 'user-a') {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(count), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  )

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const authValue: AuthContextValue = {
    status: 'authenticated',
    token: 'wms_test',
    me: {
      user: {
        id: currentUserId,
        username: currentUserId,
        email: null,
        displayName: currentUserId,
        status: 'ACTIVE',
        locale: 'en',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
      access: {
        permissions: [PERMISSIONS.INVENTORY_READ, PERMISSIONS.INVENTORY_ADJUST],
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
    warehouses: [],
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
            <MemoryRouter initialEntries={[`/app/inventory/cycle-counts/${COUNT_ID}`]}>
              <Routes>
                <Route path="/app/inventory/cycle-counts/:countId" element={<CycleCountDetailPage />} />
              </Routes>
            </MemoryRouter>
          </WarehouseContext.Provider>
        </AuthContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('CycleCountDetailPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hides expected and variance columns while COUNTING (blind count)', async () => {
    renderDetail(makeCount({ status: 'COUNTING' }))
    await waitFor(() => {
      expect(screen.getByText(/blind count active/i)).toBeInTheDocument()
    })
    expect(screen.queryByRole('columnheader', { name: /expected/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /variance/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /submit count/i })).toBeEnabled()
  })

  it('blocks self-approval during PENDING_APPROVAL and allows a different user', async () => {
    const pending = makeCount({
      status: 'PENDING_APPROVAL',
      submittedBy: 'user-a',
      submittedAt: '2026-01-01T11:00:00.000Z',
      lines: [{ sku: 'SKU-1', countedQuantity: 7, expectedQuantity: 5, variance: 2 }],
      version: 2,
    })

    const { unmount } = renderDetail(pending, 'user-a')
    await waitFor(() => {
      expect(screen.getByText(/dual-control policy/i)).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /approve variances/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /reject variances/i })).toBeDisabled()
    unmount()

    renderDetail(pending, 'user-b')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /approve variances/i })).toBeEnabled()
      expect(screen.getByRole('button', { name: /reject variances/i })).toBeEnabled()
    })
  })

  it('renders stale warning and recount button when STALE', async () => {
    renderDetail(makeCount({ status: 'STALE', version: 2 }))
    await waitFor(() => {
      expect(screen.getByText(/count snapshot is stale/i)).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /start recount/i })).toBeEnabled()
  })
})
