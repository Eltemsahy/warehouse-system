import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  ArrowRight,
  ClipboardCheck,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { listItems } from '../../api/endpoints/catalog'
import {
  adjustStock,
  getStockBalance,
  listCycleCounts,
  listReplenishmentTasks,
  transferStock,
} from '../../api/endpoints/inventory'
import { listLocations } from '../../api/endpoints/locations'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { Drawer } from '../../components/ui/Drawer'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

export function InventoryStockPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const canAdjust = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INVENTORY_ADJUST, activeWarehouseId)
    : false
  const canTransfer = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INVENTORY_TRANSFER, activeWarehouseId)
    : false
  const canReadCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)
  const canReadLocations = can(me?.access, PERMISSIONS.LOCATIONS_READ)

  const querySku = (searchParams.get('sku') ?? '').trim()
  const queryLocation = (searchParams.get('location') ?? '').trim()

  const [lookupSku, setLookupSku] = useState(querySku)
  const [lookupLocation, setLookupLocation] = useState(queryLocation)

  // Adjust drawer state
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [adjSku, setAdjSku] = useState('')
  const [adjLocation, setAdjLocation] = useState('')
  const [adjDelta, setAdjDelta] = useState('')
  const [adjReason, setAdjReason] = useState('')
  const [adjError, setAdjError] = useState<string | null>(null)
  const [adjFocusKey, setAdjFocusKey] = useState(0)

  // Transfer drawer state
  const [transferOpen, setTransferOpen] = useState(false)
  const [trSku, setTrSku] = useState('')
  const [trFrom, setTrFrom] = useState('')
  const [trTo, setTrTo] = useState('')
  const [trQty, setTrQty] = useState('')
  const [trError, setTrError] = useState<string | null>(null)
  const [trFocusKey, setTrFocusKey] = useState(0)

  // Optional suggestion lists (users may still type any exact business code).
  const itemsQuery = useQuery({
    queryKey: ['catalog', 'items', 'suggestions'],
    queryFn: ({ signal }) => listItems({ limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })
  const locationsQuery = useQuery({
    queryKey: ['locations', activeWarehouseId, 'suggestions'],
    queryFn: ({ signal }) => listLocations(activeWarehouseId!, { limit: 200 }, signal),
    enabled: canReadLocations && Boolean(activeWarehouseId),
    staleTime: 60_000,
  })

  const balanceQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'balance', querySku, queryLocation],
    queryFn: ({ signal }) => getStockBalance(activeWarehouseId!, querySku, queryLocation, signal),
    enabled: Boolean(activeWarehouseId && querySku && queryLocation),
    retry: false,
  })

  const countsQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'cycle-counts'],
    queryFn: ({ signal }) => listCycleCounts(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })
  const tasksQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'replenishment-tasks'],
    queryFn: ({ signal }) => listReplenishmentTasks(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })

  function openAdjust(prefillSku = '', prefillLocation = '') {
    setAdjSku(prefillSku)
    setAdjLocation(prefillLocation)
    setAdjDelta('')
    setAdjReason('')
    setAdjError(null)
    setAdjustOpen(true)
  }

  function openTransfer(prefillSku = '', prefillFrom = '') {
    setTrSku(prefillSku)
    setTrFrom(prefillFrom)
    setTrTo('')
    setTrQty('')
    setTrError(null)
    setTransferOpen(true)
  }

  function handleLookup(e: FormEvent) {
    e.preventDefault()
    const sku = lookupSku.trim()
    const loc = lookupLocation.trim()
    if (!sku || !loc) return
    if (sku === querySku && loc === queryLocation) {
      void balanceQuery.refetch()
      return
    }
    setSearchParams({ sku, location: loc })
  }

  const adjustMutation = useMutation({
    mutationFn: () =>
      adjustStock(activeWarehouseId!, {
        sku: adjSku.trim(),
        locationId: adjLocation.trim(),
        delta: Number.parseInt(adjDelta, 10),
        reason: adjReason.trim(),
      }),
    onSuccess: (movement) => {
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'balance'] })
      setSearchParams({ sku: movement.sku, location: movement.locationId })
      setLookupSku(movement.sku)
      setLookupLocation(movement.locationId)
      const sign = movement.quantityDelta > 0 ? `+${movement.quantityDelta}` : String(movement.quantityDelta)
      push(`Posted adjustment ${sign} for ${movement.sku} at ${movement.locationId}.`)
      setAdjustOpen(false)
    },
    onError: (err) => {
      setAdjError(err instanceof ApiError ? err.message : 'Could not post stock adjustment.')
      setAdjFocusKey((k) => k + 1)
    },
  })

  const transferMutation = useMutation({
    mutationFn: () =>
      transferStock(activeWarehouseId!, {
        sku: trSku.trim(),
        from: trFrom.trim(),
        to: trTo.trim(),
        quantity: Number.parseInt(trQty, 10),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'balance'] })
      setSearchParams({ sku: trSku.trim(), location: trTo.trim() })
      setLookupSku(trSku.trim())
      setLookupLocation(trTo.trim())
      push(`Transferred ${trQty} units (ID ${res.transferId.slice(0, 8)}…).`)
      setTransferOpen(false)
    },
    onError: (err) => {
      setTrError(err instanceof ApiError ? err.message : 'Could not post stock transfer.')
      setTrFocusKey((k) => k + 1)
    },
  })

  function submitAdjust(e: FormEvent) {
    e.preventDefault()
    const delta = Number(adjDelta)
    if (!adjSku.trim() || !adjLocation.trim()) {
      setAdjError('SKU and location code are required.')
      setAdjFocusKey((k) => k + 1)
      return
    }
    if (!Number.isInteger(delta) || delta === 0) {
      setAdjError('Delta must be a non-zero whole number (negative to remove stock).')
      setAdjFocusKey((k) => k + 1)
      return
    }
    if (!adjReason.trim()) {
      setAdjError('Enter a reason for this ledger adjustment.')
      setAdjFocusKey((k) => k + 1)
      return
    }
    setAdjError(null)
    adjustMutation.mutate()
  }

  function submitTransfer(e: FormEvent) {
    e.preventDefault()
    const qty = Number(trQty)
    if (!trSku.trim() || !trFrom.trim() || !trTo.trim()) {
      setTrError('SKU, source location, and destination location are required.')
      setTrFocusKey((k) => k + 1)
      return
    }
    if (trFrom.trim() === trTo.trim()) {
      setTrError('Source and destination locations must differ.')
      setTrFocusKey((k) => k + 1)
      return
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      setTrError('Quantity must be a positive whole number.')
      setTrFocusKey((k) => k + 1)
      return
    }
    setTrError(null)
    transferMutation.mutate()
  }

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
        <p className="mt-1 text-sm text-muted">
          Inventory balances, adjustments, and transfers are scoped to a warehouse.
        </p>
        <Link
          to="/app/locations/warehouses"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
        >
          Go to Warehouses
        </Link>
      </section>
    )
  }

  const activeCounts = (countsQuery.data ?? []).filter(
    (c) => c.status === 'COUNTING' || c.status === 'PENDING_APPROVAL',
  ).length
  const openTasks = (tasksQuery.data ?? []).filter((t) => t.status === 'OPEN').length

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Inventory` : 'Inventory'}
        title="Stock & movements"
        description="Check on-hand balances per SKU and location, post ledger adjustments, or transfer stock inside this warehouse."
        actions={
          <>
            {canTransfer ? (
              <Button variant="secondary" onClick={() => openTransfer(querySku, queryLocation)}>
                <ArrowLeftRight className="size-4" aria-hidden="true" />
                Transfer stock
              </Button>
            ) : null}
            {canAdjust ? (
              <Button onClick={() => openAdjust(querySku, queryLocation)}>
                <SlidersHorizontal className="size-4" aria-hidden="true" />
                Adjust stock
              </Button>
            ) : null}
          </>
        }
      />

      {/* Quick operational workflow summary cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Link
          to="/app/inventory/cycle-counts"
          className="card-elevated group flex items-center justify-between gap-4 rounded-xl border border-line bg-surface p-5 no-underline transition-all duration-150 hover:-translate-y-0.5 hover:border-line-strong"
        >
          <div className="flex items-center gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-forest-tint text-green transition-colors group-hover:bg-green group-hover:text-white">
              <ClipboardCheck className="size-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-2xl font-bold leading-none text-ink tabular-nums">
                {countsQuery.isLoading ? '…' : activeCounts}
              </p>
              <p className="mt-1 text-xs font-medium text-muted">
                Active cycle counts (counting or awaiting approval)
              </p>
            </div>
          </div>
          <ArrowRight className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-green" aria-hidden="true" />
        </Link>

        <Link
          to="/app/inventory/replenishment"
          className="card-elevated group flex items-center justify-between gap-4 rounded-xl border border-line bg-surface p-5 no-underline transition-all duration-150 hover:-translate-y-0.5 hover:border-line-strong"
        >
          <div className="flex items-center gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-terracotta-soft text-terracotta transition-colors group-hover:bg-terracotta group-hover:text-white">
              <RefreshCw className="size-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-2xl font-bold leading-none text-ink tabular-nums">
                {tasksQuery.isLoading ? '…' : openTasks}
              </p>
              <p className="mt-1 text-xs font-medium text-muted">
                Open replenishment tasks reserved for transfer
              </p>
            </div>
          </div>
          <ArrowRight className="size-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-terracotta" aria-hidden="true" />
        </Link>
      </div>

      {/* Balance Lookup Spotlight */}
      <section className="rounded-2xl border border-terracotta-border bg-terracotta-soft p-6">
        <div className="mb-4 flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-terracotta text-white">
            <Search className="size-5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-display text-lg font-bold text-ink">On-hand balance lookup</h2>
            <p className="text-xs text-muted">
              Query the exact ledger-backed balance for one SKU and location code (exact-match, case-sensitive).
            </p>
          </div>
        </div>

        <form onSubmit={handleLookup} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <FormField id="bal-sku" label="SKU" required>
            <input
              id="bal-sku"
              list="inv-sku-list"
              value={lookupSku}
              onChange={(e) => setLookupSku(e.target.value)}
              placeholder="e.g. WIDGET-100"
              className={`${INPUT_CLASSES} border-terracotta-border font-mono focus:border-terracotta`}
            />
          </FormField>
          <FormField id="bal-loc" label="Location code" required>
            <input
              id="bal-loc"
              list="inv-loc-list"
              value={lookupLocation}
              onChange={(e) => setLookupLocation(e.target.value)}
              placeholder="e.g. A-01"
              className={`${INPUT_CLASSES} border-terracotta-border font-mono focus:border-terracotta`}
            />
          </FormField>
          <Button
            type="submit"
            variant="accent"
            loading={balanceQuery.isFetching}
            disabled={!lookupSku.trim() || !lookupLocation.trim()}
          >
            Check balance
          </Button>
        </form>

        {balanceQuery.isError ? (
          <div className="mt-4">
            <ErrorSummary
              title="Could not load balance"
              message={
                balanceQuery.error instanceof ApiError
                  ? balanceQuery.error.message
                  : 'Balance lookup failed.'
              }
            />
          </div>
        ) : null}

        {balanceQuery.data ? (
          <div className="mt-5 flex flex-col justify-between gap-4 rounded-xl border border-line bg-surface p-5 sm:flex-row sm:items-center">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CodeBadge value={balanceQuery.data.sku} copyable />
                <span className="text-xs text-muted">at</span>
                <CodeBadge value={balanceQuery.data.locationId} copyable />
              </div>
              <p className="mt-3 font-display text-4xl font-bold leading-none tracking-[-0.03em] text-green-dark tabular-nums">
                {balanceQuery.data.balance}
                <span className="ml-2 font-sans text-sm font-medium text-muted">base units on hand</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canAdjust ? (
                <Button
                  size="sm"
                  onClick={() => openAdjust(balanceQuery.data!.sku, balanceQuery.data!.locationId)}
                >
                  Adjust this balance
                </Button>
              ) : null}
              {canTransfer ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openTransfer(balanceQuery.data!.sku, balanceQuery.data!.locationId)}
                >
                  Transfer from here
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <datalist id="inv-sku-list">
        {(itemsQuery.data?.items ?? []).map((item) => (
          <option key={item.id} value={item.sku}>
            {item.description}
          </option>
        ))}
      </datalist>
      <datalist id="inv-loc-list">
        {(locationsQuery.data?.items ?? []).map((loc) => (
          <option key={loc.id} value={loc.code}>
            {loc.type} · {loc.status}
          </option>
        ))}
      </datalist>

      {/* Adjust Stock Drawer */}
      <Drawer
        open={adjustOpen}
        onClose={() => setAdjustOpen(false)}
        title="Adjust stock"
        description={`Appends an immutable ADJUSTMENT movement in ${activeWarehouse?.code ?? 'this warehouse'}.`}
      >
        <form onSubmit={submitAdjust} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={adjError} focusKey={adjFocusKey} />
          <FormField id="adj-sku" label="SKU" required>
            <input
              id="adj-sku"
              list="inv-sku-list"
              value={adjSku}
              onChange={(e) => setAdjSku(e.target.value)}
              placeholder="WIDGET-100"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>
          <FormField id="adj-loc" label="Location code" required>
            <input
              id="adj-loc"
              list="inv-loc-list"
              value={adjLocation}
              onChange={(e) => setAdjLocation(e.target.value)}
              placeholder="B-01"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>
          <FormField
            id="adj-delta"
            label="Quantity delta (base units)"
            hint="Use a positive integer to add stock, or negative (e.g. -5) to remove stock."
            required
          >
            <input
              id="adj-delta"
              type="number"
              step="1"
              value={adjDelta}
              onChange={(e) => setAdjDelta(e.target.value)}
              placeholder="50"
              className={`${INPUT_CLASSES} font-mono tabular-nums`}
            />
          </FormField>
          <FormField id="adj-reason" label="Reason" required>
            <input
              id="adj-reason"
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="Initial opening balance"
              className={INPUT_CLASSES}
            />
          </FormField>
          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setAdjustOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={adjustMutation.isPending}>
              Post adjustment
            </Button>
          </div>
        </form>
      </Drawer>

      {/* Transfer Stock Drawer */}
      <Drawer
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        title="Transfer stock"
        description={`Moves stock atomically between two locations in ${activeWarehouse?.code ?? 'this warehouse'}.`}
      >
        <form onSubmit={submitTransfer} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={trError} focusKey={trFocusKey} />
          <FormField id="tr-sku" label="SKU" required>
            <input
              id="tr-sku"
              list="inv-sku-list"
              value={trSku}
              onChange={(e) => setTrSku(e.target.value)}
              placeholder="WIDGET-100"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="tr-from" label="From location" required>
              <input
                id="tr-from"
                list="inv-loc-list"
                value={trFrom}
                onChange={(e) => setTrFrom(e.target.value)}
                placeholder="B-01"
                className={`${INPUT_CLASSES} font-mono`}
              />
            </FormField>
            <FormField id="tr-to" label="To location" required>
              <input
                id="tr-to"
                list="inv-loc-list"
                value={trTo}
                onChange={(e) => setTrTo(e.target.value)}
                placeholder="A-01"
                className={`${INPUT_CLASSES} font-mono`}
              />
            </FormField>
          </div>
          <FormField id="tr-qty" label="Quantity (base units)" required>
            <input
              id="tr-qty"
              type="number"
              min="1"
              step="1"
              value={trQty}
              onChange={(e) => setTrQty(e.target.value)}
              placeholder="10"
              className={`${INPUT_CLASSES} font-mono tabular-nums`}
            />
          </FormField>
          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setTransferOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={transferMutation.isPending}>
              Post transfer
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
