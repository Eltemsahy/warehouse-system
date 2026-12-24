import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboundOrderDetails } from '../../../../src/api/endpoints/outbound'
import { AuthContext, type AuthContextValue } from '../../../../src/auth/auth-context'
import { PERMISSIONS } from '../../../../src/auth/permissions'
import { ToastProvider } from '../../../../src/components/ui/ToastProvider'
import {
  WarehouseContext,
  type WarehouseContextValue,
} from '../../../../src/warehouse/warehouse-context'
import { PackingStationPage } from '../../../../src/features/outbound/PackingStationPage'

const WH_ID = '00000000-0000-0000-0000-000000000001'
const ORDER_NO = 'SO-1001'

function makeOrder(packedQty: number): OutboundOrderDetails {
  return {
    number: ORDER_NO,
    customerCode: 'CUST-1',
    externalRef: null,
    status: 'PICKED',
    shipTo: {
      lines: ['1 Main St'],
      city: 'Cairo',
      region: null,
      postal: null,
      country: 'EG',
    },
    billTo: null,
    requiredShipDate: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    version: 3,
    lines: [
      {
        lineNo: 1,
        sku: 'SKU/100',
        uom: 'EA',
        orderedQty: 5,
        orderedBaseQty: 5,
        pickedBaseQty: 5,
        remainingBaseQty: 0,
      },
    ],
    statusHistory: [],
    holds: [],
    allocations: [],
    shipment: null,
    packingSession: {
      id: 'sess-1',
      orderId: 'order-1',
      status: 'OPEN',
      createdAt: '2026-01-01T11:00:00.000Z',
      updatedAt: '2026-01-01T11:00:00.000Z',
      createdBy: 'user-a',
      updatedBy: 'user-a',
      closedAt: null,
      closedBy: null,
      version: 2,
      cartons:
        packedQty > 0
          ? [
              {
                id: 'carton-1',
                sessionId: 'sess-1',
                cartonTypeCode: 'BOX-M',
                cartonTypeName: 'Medium Box',
                createdAt: '2026-01-01T11:05:00.000Z',
                createdBy: 'user-a',
                lines: [
                  {
                    orderLineId: 'ol-1',
                    lineNo: 1,
                    sku: 'SKU/100',
                    baseQuantity: packedQty,
                  },
                ],
              },
            ]
          : [],
    },
  }
}

function renderPacking(order: OutboundOrderDetails) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/carton-types')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'ct-1',
              code: 'BOX-M',
              name: 'Medium Box',
              isActive: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              version: 1,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify(order), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const authValue: AuthContextValue = {
    status: 'authenticated',
    token: 'wms_test',
    me: {
      user: {
        id: 'user-a',
        username: 'user-a',
        email: null,
        displayName: 'User A',
        status: 'ACTIVE',
        locale: 'en',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
      access: {
        permissions: [PERMISSIONS.OUTBOUND_READ, PERMISSIONS.OUTBOUND_PACK],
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
            <MemoryRouter initialEntries={[`/app/outbound/orders/${ORDER_NO}/pack`]}>
              <Routes>
                <Route
                  path="/app/outbound/orders/:number/pack"
                  element={<PackingStationPage />}
                />
              </Routes>
            </MemoryRouter>
          </WarehouseContext.Provider>
        </AuthContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('PackingStationPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('disables Close & pack order when packed quantity does not match pickedBaseQty', async () => {
    renderPacking(makeOrder(3))
    await waitFor(() => {
      expect(screen.getByText(/remaining/i)).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /close & pack order/i })).toBeDisabled()
  })

  it('enables Close & pack order when packed carton totals match pickedBaseQty exactly', async () => {
    renderPacking(makeOrder(5))
    await waitFor(() => {
      expect(screen.getByText(/all matched/i)).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /close & pack order/i })).toBeEnabled()
  })
})
