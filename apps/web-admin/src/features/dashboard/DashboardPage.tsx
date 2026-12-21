import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Building2,
  ClipboardCheck,
  Layers,
  MapPin,
  Package,
  PackageCheck,
  PackagePlus,
  RefreshCw,
  ScanBarcode,
  Truck,
  Users,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { listCustomers, listItems, listSuppliers } from '../../api/endpoints/catalog'
import { listInboundOrders } from '../../api/endpoints/inbound'
import { listCycleCounts, listReplenishmentTasks } from '../../api/endpoints/inventory'
import { listLocations, listZones } from '../../api/endpoints/locations'
import { listOutboundOrders } from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Button } from '../../components/ui/Button'
import { useWarehouse } from '../../warehouse/warehouse-context'

function MetricCard({
  label,
  value,
  scope,
  to,
  accent,
  icon: Icon,
}: {
  label: string
  value: string
  scope: string
  to: string
  accent: 'forest' | 'terracotta'
  icon: typeof Building2
}) {
  return (
    <Link
      to={to}
      className="card-elevated group flex h-full flex-col justify-between gap-5 rounded-xl border border-line bg-surface p-6 no-underline transition-all duration-150 hover:-translate-y-0.5 hover:border-line-strong"
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className={`grid size-10 place-items-center rounded-lg transition-colors ${
            accent === 'terracotta'
              ? 'bg-terracotta-soft text-terracotta group-hover:bg-terracotta group-hover:text-white'
              : 'bg-forest-tint text-green group-hover:bg-green group-hover:text-white'
          }`}
        >
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <span className="rounded-full bg-surface-subtle px-2.5 py-1 font-mono text-[11px] font-medium text-muted">
          {scope}
        </span>
      </div>

      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="font-display text-[38px] font-bold leading-none tracking-[-0.03em] text-ink tabular-nums">
            {value}
          </p>
          <p className="mt-2 text-sm font-medium text-muted">{label}</p>
        </div>
        <ArrowRight
          className="mb-1 size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-green"
          aria-hidden="true"
        />
      </div>
    </Link>
  )
}

export function DashboardPage() {
  const { me } = useAuth()
  const { warehouses, activeWarehouse, activeWarehouseId } = useWarehouse()
  const navigate = useNavigate()
  const [scanCode, setScanCode] = useState('')

  const canLocations = can(me?.access, PERMISSIONS.LOCATIONS_READ)
  const canCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)
  const canInventory = can(me?.access, PERMISSIONS.INVENTORY_READ)
  const canInbound = can(me?.access, PERMISSIONS.INBOUND_READ)
  const canOutbound = can(me?.access, PERMISSIONS.OUTBOUND_READ)

  const inboundOrdersQuery = useQuery({
    queryKey: ['inbound', activeWarehouseId, 'orders', 'summary'],
    queryFn: ({ signal }) => listInboundOrders(activeWarehouseId!, { limit: 200 }, signal),
    enabled: canInbound && Boolean(activeWarehouseId),
  })

  const outboundOrdersQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'orders', 'summary'],
    queryFn: ({ signal }) => listOutboundOrders(activeWarehouseId!, { limit: 200 }, signal),
    enabled: canOutbound && Boolean(activeWarehouseId),
  })

  const cycleCountsQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'cycle-counts'],
    queryFn: ({ signal }) => listCycleCounts(activeWarehouseId!, signal),
    enabled: canInventory && Boolean(activeWarehouseId),
  })

  const replenishmentTasksQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'replenishment-tasks'],
    queryFn: ({ signal }) => listReplenishmentTasks(activeWarehouseId!, signal),
    enabled: canInventory && Boolean(activeWarehouseId),
  })

  const zonesQuery = useQuery({
    queryKey: ['locations', activeWarehouseId, 'zones'],
    queryFn: ({ signal }) => listZones(activeWarehouseId!, signal),
    enabled: canLocations && Boolean(activeWarehouseId),
  })

  const locationsQuery = useQuery({
    queryKey: ['locations', activeWarehouseId, 'summary'],
    queryFn: ({ signal }) => listLocations(activeWarehouseId!, { limit: 200 }, signal),
    enabled: canLocations && Boolean(activeWarehouseId),
  })

  const itemsQuery = useQuery({
    queryKey: ['catalog', 'items', 'summary'],
    queryFn: ({ signal }) => listItems({ limit: 200 }, signal),
    enabled: canCatalog,
  })

  const suppliersQuery = useQuery({
    queryKey: ['catalog', 'suppliers', 'summary'],
    queryFn: ({ signal }) => listSuppliers({ limit: 200 }, signal),
    enabled: canCatalog,
  })

  const customersQuery = useQuery({
    queryKey: ['catalog', 'customers', 'summary'],
    queryFn: ({ signal }) => listCustomers({ limit: 200 }, signal),
    enabled: canCatalog,
  })

  function handleQuickScan(e: FormEvent) {
    e.preventDefault()
    const trimmed = scanCode.trim()
    if (!trimmed) return
    navigate(`/app/catalog/scan?code=${encodeURIComponent(trimmed)}`)
  }

  function formatCursorCount(
    items: readonly unknown[] | undefined,
    nextAfter: string | null | undefined,
    loading: boolean,
  ): string {
    if (loading) return '…'
    const count = items?.length ?? 0
    return nextAfter ? `${count}+` : String(count)
  }

  const firstName = (me?.user.displayName ?? me?.user.username ?? '').split(/\s+/)[0] || 'there'

  return (
    <div className="flex flex-col gap-7">
      {/* Forest-Green Editorial Hero Banner with Concentric Rings */}
      <section className="relative overflow-hidden rounded-2xl bg-rail p-7 text-white shadow-[0_14px_34px_-18px_rgb(1_45_29/45%)] sm:p-8">
        <svg
          className="pointer-events-none absolute right-0 top-0 h-full w-96 opacity-40"
          viewBox="0 0 400 240"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="320" cy="120" r="64" stroke="#2D5A45" strokeWidth="1.25" />
          <circle cx="320" cy="120" r="112" stroke="#2D5A45" strokeWidth="1.25" />
          <circle cx="320" cy="120" r="160" stroke="#2D5A45" strokeWidth="1" strokeDasharray="5 5" />
          <circle cx="320" cy="120" r="208" stroke="#2D5A45" strokeWidth="1" />
        </svg>

        <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-xl">
            <div className="mb-3 flex flex-wrap items-center gap-2.5">
              {activeWarehouse ? (
                <>
                  <span className="rounded-full border border-rail-border bg-rail-container px-2.5 py-0.5 font-mono text-xs font-medium text-rail-sage">
                    {activeWarehouse.code}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-rail-border bg-rail-container px-2.5 py-0.5 text-xs font-medium text-rail-sage">
                    <span
                      className={`size-1.5 rounded-full ${
                        activeWarehouse.status === 'ACTIVE' ? 'bg-[#4ade80]' : 'bg-[#fca5a5]'
                      }`}
                      aria-hidden="true"
                    />
                    {activeWarehouse.status}
                  </span>
                  <span className="text-xs text-rail-sage/85">
                    {activeWarehouse.address || activeWarehouse.timezone}
                  </span>
                </>
              ) : (
                <span className="rounded-full border border-rail-border bg-rail-container px-2.5 py-0.5 font-mono text-xs font-medium text-rail-sage">
                  WORKSPACE
                </span>
              )}
            </div>
            <h1 className="font-display text-[28px] font-bold leading-tight tracking-[-0.025em] text-white sm:text-[32px]">
              Good day, {firstName}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-rail-sage/90">
              {activeWarehouse
                ? `${activeWarehouse.name} is live. All counts below come directly from the API.`
                : 'Select or create a warehouse to inspect zone and location master data.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {canLocations ? (
              <Link
                to="/app/locations/bins"
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#fcf9f2] px-4 text-sm font-semibold text-[#012d1d] no-underline transition-colors hover:bg-[#f1eee7]"
              >
                <MapPin className="size-4" aria-hidden="true" />
                Storage locations
              </Link>
            ) : null}
            {canCatalog ? (
              <>
                <Link
                  to="/app/catalog/items"
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-rail-border bg-rail-container px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-green"
                >
                  <PackagePlus className="size-4" aria-hidden="true" />
                  Items
                </Link>
                <Link
                  to="/app/catalog/scan"
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-terracotta px-4 text-sm font-semibold text-white no-underline transition-colors hover:bg-terracotta-hover"
                >
                  <ScanBarcode className="size-4" aria-hidden="true" />
                  Barcode lookup
                </Link>
              </>
            ) : null}
          </div>
        </div>
      </section>

      {/* Bento KPI Grid (real API counts only) */}
      <section aria-label="Master data metrics" className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {canLocations ? (
          <>
            <MetricCard
              label="Accessible warehouses"
              value={String(warehouses.length)}
              scope={me?.access.allWarehouses ? 'ALL SITES' : 'SCOPED'}
              to="/app/locations/warehouses"
              accent="forest"
              icon={Building2}
            />
            <MetricCard
              label="Zones in active warehouse"
              value={
                activeWarehouseId
                  ? zonesQuery.isLoading
                    ? '…'
                    : String(zonesQuery.data?.items.length ?? 0)
                  : '—'
              }
              scope={activeWarehouse ? activeWarehouse.code : 'NONE'}
              to="/app/locations/zones"
              accent="terracotta"
              icon={Layers}
            />
            <MetricCard
              label="Storage locations"
              value={
                activeWarehouseId
                  ? formatCursorCount(
                      locationsQuery.data?.items,
                      locationsQuery.data?.nextAfter,
                      locationsQuery.isLoading,
                    )
                  : '—'
              }
              scope={locationsQuery.data?.nextAfter ? 'FIRST 200' : 'TOTAL'}
              to="/app/locations/bins"
              accent="forest"
              icon={MapPin}
            />
          </>
        ) : null}

        {canCatalog ? (
          <>
            <MetricCard
              label="Catalog items"
              value={formatCursorCount(
                itemsQuery.data?.items,
                itemsQuery.data?.nextAfter,
                itemsQuery.isLoading,
              )}
              scope="SKUS"
              to="/app/catalog/items"
              accent="terracotta"
              icon={Package}
            />
            <MetricCard
              label="Suppliers"
              value={formatCursorCount(
                suppliersQuery.data?.items,
                suppliersQuery.data?.nextAfter,
                suppliersQuery.isLoading,
              )}
              scope="VENDORS"
              to="/app/catalog/suppliers"
              accent="forest"
              icon={Truck}
            />
            <MetricCard
              label="Customers"
              value={formatCursorCount(
                customersQuery.data?.items,
                customersQuery.data?.nextAfter,
                customersQuery.isLoading,
              )}
              scope="ACCOUNTS"
              to="/app/catalog/customers"
              accent="terracotta"
              icon={Users}
            />
          </>
        ) : null}

        {canInventory && activeWarehouseId ? (
          <>
            <MetricCard
              label="Active cycle counts"
              value={
                cycleCountsQuery.isLoading
                  ? '…'
                  : String(
                      (cycleCountsQuery.data ?? []).filter(
                        (c) => c.status === 'COUNTING' || c.status === 'PENDING_APPROVAL',
                      ).length,
                    )
              }
              scope={activeWarehouse ? activeWarehouse.code : 'ACTIVE'}
              to="/app/inventory/cycle-counts"
              accent="forest"
              icon={ClipboardCheck}
            />
            <MetricCard
              label="Open replenishment tasks"
              value={
                replenishmentTasksQuery.isLoading
                  ? '…'
                  : String(
                      (replenishmentTasksQuery.data ?? []).filter((t) => t.status === 'OPEN')
                        .length,
                    )
              }
              scope="QUEUE"
              to="/app/inventory/replenishment"
              accent="terracotta"
              icon={RefreshCw}
            />
          </>
        ) : null}

        {canInbound && activeWarehouseId ? (
          <MetricCard
            label="Inbound orders"
            value={formatCursorCount(
              inboundOrdersQuery.data?.items,
              inboundOrdersQuery.data?.nextAfter,
              inboundOrdersQuery.isLoading,
            )}
            scope={inboundOrdersQuery.data?.nextAfter ? 'FIRST 200' : 'INBOUND'}
            to="/app/inbound/orders"
            accent="forest"
            icon={PackagePlus}
          />
        ) : null}

        {canOutbound && activeWarehouseId ? (
          <MetricCard
            label="Outbound orders"
            value={formatCursorCount(
              outboundOrdersQuery.data?.items,
              outboundOrdersQuery.data?.nextAfter,
              outboundOrdersQuery.isLoading,
            )}
            scope={outboundOrdersQuery.data?.nextAfter ? 'FIRST 200' : 'OUTBOUND'}
            to="/app/outbound/orders"
            accent="terracotta"
            icon={PackageCheck}
          />
        ) : null}
      </section>

      {/* Terracotta-Soft Quick Barcode Lookup Spotlight */}
      {canCatalog ? (
        <section className="flex flex-col justify-between gap-5 rounded-2xl border border-terracotta-border bg-terracotta-soft p-6 lg:flex-row lg:items-center">
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-terracotta text-white shadow-[0_6px_14px_-6px_rgb(164_60_36/55%)]">
              <ScanBarcode className="size-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-lg font-bold tracking-[-0.015em] text-ink">
                Quick barcode lookup
              </h2>
              <p className="mt-1 max-w-lg text-sm text-muted">
                Scan or enter any exact-match barcode to inspect the item, pack multiplier, and
                active status.
              </p>
            </div>
          </div>

          <form onSubmit={handleQuickScan} className="flex w-full flex-col gap-2.5 sm:flex-row lg:w-auto">
            <label htmlFor="dashboard-barcode" className="sr-only">
              Barcode
            </label>
            <input
              id="dashboard-barcode"
              type="text"
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              placeholder="e.g. 2000000000015 or BC/100"
              className="min-h-11 w-full rounded-lg border border-terracotta-border bg-surface px-3.5 font-mono text-sm text-ink placeholder:text-muted/75 transition-colors focus:border-terracotta sm:w-72"
            />
            <Button type="submit" variant="accent" disabled={!scanCode.trim()}>
              Lookup barcode
            </Button>
          </form>
        </section>
      ) : null}
    </div>
  )
}
