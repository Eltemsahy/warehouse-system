import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { listItems } from '../../api/endpoints/catalog'
import {
  CYCLE_COUNT_STATUSES,
  listCycleCounts,
  startCycleCount,
  type CycleCountStatus,
  type CycleCountView,
} from '../../api/endpoints/inventory'
import { listLocations } from '../../api/endpoints/locations'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { Drawer } from '../../components/ui/Drawer'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function CycleCountsPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canAdjust = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INVENTORY_ADJUST, activeWarehouseId)
    : false
  const canReadCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)
  const canReadLocations = can(me?.access, PERMISSIONS.LOCATIONS_READ)

  const [statusFilter, setStatusFilter] = useState<'ALL' | CycleCountStatus>('ALL')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [locationId, setLocationId] = useState('')
  const [skuInput, setSkuInput] = useState('')
  const [skus, setSkus] = useState<string[]>([])
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState(0)

  const countsQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'cycle-counts'],
    queryFn: ({ signal }) => listCycleCounts(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })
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

  const filteredRows = useMemo(() => {
    const all = countsQuery.data ?? []
    return statusFilter === 'ALL' ? all : all.filter((c) => c.status === statusFilter)
  }, [countsQuery.data, statusFilter])

  function addSkusFromText(raw: string) {
    const incoming = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (incoming.length === 0) return
    setSkus((prev) => {
      const seen = new Set(prev)
      const next = [...prev]
      for (const sku of incoming) {
        if (!seen.has(sku)) {
          seen.add(sku)
          next.push(sku)
        }
      }
      return next
    })
    setSkuInput('')
  }

  const startMutation = useMutation({
    mutationFn: () => startCycleCount(activeWarehouseId!, { locationId: locationId.trim(), skus }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'cycle-counts'] })
      push(`Started blind cycle count at ${created.locationId}.`)
      setDrawerOpen(false)
      navigate(`/app/inventory/cycle-counts/${created.id}`)
    },
    onError: (err) => {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not start cycle count.')
      setFocusKey((k) => k + 1)
    },
  })

  function handleStart(e: FormEvent) {
    e.preventDefault()
    if (!locationId.trim()) {
      setErrorMessage('Enter a location code.')
      setFocusKey((k) => k + 1)
      return
    }
    const pending = skuInput.trim()
    const finalSkus = pending && !skus.includes(pending) ? [...skus, pending] : skus
    if (finalSkus.length === 0) {
      setErrorMessage('Add at least one SKU to count.')
      setFocusKey((k) => k + 1)
      return
    }
    if (pending && !skus.includes(pending)) {
      setSkus(finalSkus)
      setSkuInput('')
    }
    setErrorMessage(null)
    startMutation.mutate()
  }

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
        <Link
          to="/app/locations/warehouses"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
        >
          Go to Warehouses
        </Link>
      </section>
    )
  }

  const columns: ColumnDef<CycleCountView>[] = [
    {
      key: 'location',
      header: 'Location',
      render: (c) => (
        <Link to={`/app/inventory/cycle-counts/${c.id}`} className="no-underline hover:opacity-80">
          <CodeBadge value={c.locationId} />
        </Link>
      ),
    },
    {
      key: 'lines',
      header: 'SKUs',
      align: 'right',
      render: (c) => (
        <span className="font-mono text-xs font-semibold text-ink tabular-nums">
          {c.lines.length}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (c) => <Badge tone={statusTone(c.status)} dot>{c.status}</Badge>,
    },
    {
      key: 'updated',
      header: 'Updated',
      render: (c) => (
        <span className="text-xs text-muted tabular-nums">{formatDateTime(c.updatedAt)}</span>
      ),
    },
    {
      key: 'version',
      header: 'Version',
      render: (c) => <span className="font-mono text-xs text-muted tabular-nums">v{c.version}</span>,
    },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (c) => (
        <Link
          to={`/app/inventory/cycle-counts/${c.id}`}
          className="inline-flex min-h-9 items-center rounded-lg border border-line-strong px-3 text-xs font-semibold text-ink no-underline transition-colors hover:border-green hover:text-green"
        >
          Open
        </Link>
      ),
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Inventory` : 'Inventory'}
        title="Cycle counts"
        description="Blind, location-batched physical counts with independent variance approval and stale-snapshot protection."
        actions={
          canAdjust ? (
            <Button
              onClick={() => {
                setLocationId('')
                setSkuInput('')
                setSkus([])
                setErrorMessage(null)
                setDrawerOpen(true)
              }}
            >
              <Plus className="size-4" aria-hidden="true" />
              Start cycle count
            </Button>
          ) : null
        }
      />

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter cycle counts by status">
        {(['ALL', ...CYCLE_COUNT_STATUSES] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setStatusFilter(status)}
            className={`min-h-9 cursor-pointer rounded-full border px-3 text-xs font-semibold transition-colors ${
              statusFilter === status
                ? 'border-green bg-green text-white'
                : 'border-line-strong bg-surface text-muted hover:border-green hover:text-green'
            }`}
          >
            {status === 'ALL' ? 'All' : status}
          </button>
        ))}
      </div>

      <DataTable
        caption="Cycle counts"
        columns={columns}
        rows={filteredRows}
        rowKey={(c) => c.id}
        loading={countsQuery.isLoading}
        emptyTitle="No cycle counts found"
        emptyDescription="Start a blind count batch for any location in this warehouse."
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Start blind cycle count"
        description="Snapshots current stock secretly. Expected quantities stay hidden until submitted."
      >
        <form onSubmit={handleStart} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} focusKey={focusKey} />
          <FormField id="cc-loc" label="Location code" required>
            <input
              id="cc-loc"
              list="cc-loc-list"
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              placeholder="A-01"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>

          <FormField
            id="cc-sku-input"
            label="Add SKUs (1 to 500 unique)"
            hint="Press Add or paste comma/newline-separated SKUs."
          >
            <div className="flex gap-2">
              <input
                id="cc-sku-input"
                list="cc-sku-list"
                value={skuInput}
                onChange={(e) => setSkuInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && skuInput.trim()) {
                    e.preventDefault()
                    addSkusFromText(skuInput)
                  }
                }}
                placeholder="WIDGET-100"
                className={`${INPUT_CLASSES} font-mono`}
              />
              <Button
                variant="secondary"
                onClick={() => addSkusFromText(skuInput)}
                disabled={!skuInput.trim()}
              >
                Add
              </Button>
            </div>
          </FormField>

          {skus.length > 0 ? (
            <div className="flex flex-wrap gap-2 rounded-lg border border-line bg-surface-subtle p-3">
              {skus.map((sku) => (
                <span
                  key={sku}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-2.5 py-1 font-mono text-xs text-ink"
                >
                  {sku}
                  <button
                    type="button"
                    onClick={() => setSkus((prev) => prev.filter((s) => s !== sku))}
                    aria-label={`Remove ${sku}`}
                    className="cursor-pointer rounded-full text-muted hover:text-danger-fg"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={startMutation.isPending}>
              Start count
            </Button>
          </div>
        </form>
      </Drawer>

      <datalist id="cc-sku-list">
        {(itemsQuery.data?.items ?? []).map((item) => (
          <option key={item.id} value={item.sku}>
            {item.description}
          </option>
        ))}
      </datalist>
      <datalist id="cc-loc-list">
        {(locationsQuery.data?.items ?? []).map((loc) => (
          <option key={loc.id} value={loc.code}>
            {loc.type} · {loc.status}
          </option>
        ))}
      </datalist>
    </div>
  )
}
