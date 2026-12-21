import { createBrowserRouter, Navigate } from 'react-router-dom'
import { PERMISSIONS } from './auth/permissions'
import { RequireAuth } from './auth/RequireAuth'
import { RequirePermission } from './auth/RequirePermission'
import { ConsoleLayout } from './components/layout/ConsoleLayout'
import { NotFoundPage, RouteFallback } from './components/layout/RouteShell'
import { LoginPage } from './features/auth/LoginPage'
import { WarehouseProvider } from './warehouse/WarehouseContext'

export const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/app" replace /> },
  { path: '/login', element: <LoginPage /> },
  {
    path: '/app',
    HydrateFallback: RouteFallback,
    element: (
      <RequireAuth>
        <WarehouseProvider>
          <ConsoleLayout />
        </WarehouseProvider>
      </RequireAuth>
    ),
    children: [
      {
        index: true,
        lazy: async () => {
          const { DashboardPage } = await import('./features/dashboard/DashboardPage')
          return { Component: DashboardPage }
        },
      },
      {
        path: 'inbound/orders',
        lazy: async () => {
          const { InboundOrdersPage } = await import('./features/inbound/InboundOrdersPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INBOUND_READ}>
                <InboundOrdersPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inbound/orders/:number',
        lazy: async () => {
          const { InboundOrderDetailPage } = await import(
            './features/inbound/InboundOrderDetailPage'
          )
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INBOUND_READ}>
                <InboundOrderDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inbound/asns',
        lazy: async () => {
          const { AsnsPage } = await import('./features/inbound/AsnsPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INBOUND_READ}>
                <AsnsPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inbound/asns/:asnNumber',
        lazy: async () => {
          const { AsnDetailPage } = await import('./features/inbound/AsnDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INBOUND_READ}>
                <AsnDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/orders',
        lazy: async () => {
          const { OutboundOrdersPage } = await import('./features/outbound/OutboundOrdersPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_READ}>
                <OutboundOrdersPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/orders/:number',
        lazy: async () => {
          const { OutboundOrderDetailPage } = await import(
            './features/outbound/OutboundOrderDetailPage'
          )
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_READ}>
                <OutboundOrderDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/orders/:number/pack',
        lazy: async () => {
          const { PackingStationPage } = await import('./features/outbound/PackingStationPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_PACK}>
                <PackingStationPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/waves',
        lazy: async () => {
          const { PickWavesPage } = await import('./features/outbound/PickWavesPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_READ}>
                <PickWavesPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/waves/:waveNumber',
        lazy: async () => {
          const { PickWaveDetailPage } = await import('./features/outbound/PickWaveDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_READ}>
                <PickWaveDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'outbound/carton-types',
        lazy: async () => {
          const { CartonTypesPage } = await import('./features/outbound/CartonTypesPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.OUTBOUND_READ}>
                <CartonTypesPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inventory',
        lazy: async () => {
          const { InventoryStockPage } = await import('./features/inventory/InventoryStockPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INVENTORY_READ}>
                <InventoryStockPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inventory/cycle-counts',
        lazy: async () => {
          const { CycleCountsPage } = await import('./features/inventory/CycleCountsPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INVENTORY_READ}>
                <CycleCountsPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inventory/cycle-counts/:countId',
        lazy: async () => {
          const { CycleCountDetailPage } = await import('./features/inventory/CycleCountDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INVENTORY_READ}>
                <CycleCountDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'inventory/replenishment',
        lazy: async () => {
          const { ReplenishmentPage } = await import('./features/inventory/ReplenishmentPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.INVENTORY_READ}>
                <ReplenishmentPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'locations/warehouses',
        lazy: async () => {
          const { WarehousesPage } = await import('./features/locations/WarehousesPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.LOCATIONS_READ}>
                <WarehousesPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'locations/zones',
        lazy: async () => {
          const { ZonesPage } = await import('./features/locations/ZonesPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.LOCATIONS_READ}>
                <ZonesPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'locations/bins',
        lazy: async () => {
          const { LocationsPage } = await import('./features/locations/LocationsPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.LOCATIONS_READ}>
                <LocationsPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'locations/reference',
        lazy: async () => {
          const { ReferenceDataPage } = await import('./features/locations/ReferenceDataPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.LOCATIONS_READ}>
                <ReferenceDataPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/items',
        lazy: async () => {
          const { ItemsPage } = await import('./features/catalog/ItemsPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <ItemsPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/items/:sku',
        lazy: async () => {
          const { ItemDetailPage } = await import('./features/catalog/ItemDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <ItemDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/scan',
        lazy: async () => {
          const { BarcodeLookupPage } = await import('./features/catalog/BarcodeLookupPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <BarcodeLookupPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/categories',
        lazy: async () => {
          const { CategoriesUomsPage } = await import('./features/catalog/CategoriesUomsPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <CategoriesUomsPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/suppliers',
        lazy: async () => {
          const { SuppliersPage } = await import('./features/catalog/SuppliersPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <SuppliersPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/customers',
        lazy: async () => {
          const { CustomersPage } = await import('./features/catalog/CustomersPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <CustomersPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'catalog/customers/:code',
        lazy: async () => {
          const { CustomerDetailPage } = await import('./features/catalog/CustomerDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.CATALOG_READ}>
                <CustomerDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'admin/users',
        lazy: async () => {
          const { UsersPage } = await import('./features/admin/UsersPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.IDENTITY_USERS_READ}>
                <UsersPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'admin/users/:id',
        lazy: async () => {
          const { UserDetailPage } = await import('./features/admin/UserDetailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.IDENTITY_USERS_READ}>
                <UserDetailPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'admin/roles',
        lazy: async () => {
          const { RolesPage } = await import('./features/admin/RolesPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.IDENTITY_USERS_READ}>
                <RolesPage />
              </RequirePermission>
            ),
          }
        },
      },
      {
        path: 'admin/audit',
        lazy: async () => {
          const { AuditTrailPage } = await import('./features/admin/AuditTrailPage')
          return {
            element: (
              <RequirePermission permission={PERMISSIONS.AUDIT_READ}>
                <AuditTrailPage />
              </RequirePermission>
            ),
          }
        },
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  { path: '*', element: <Navigate to="/app" replace /> },
])
