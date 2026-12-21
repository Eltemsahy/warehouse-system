import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Layers, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { listCustomerAddresses, listCustomers, listItems } from '../../api/endpoints/catalog'
import {
  createOutboundOrder,
  createPickWave,
  listOutboundOrders,
  OUTBOUND_ORDER_STATUSES,
  type OutboundOrderHeader,
  type OutboundOrderStatus,
} from '../../api/endpoints/outbound'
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

interface LineDraft {
  key: number
  sku: string
  uom: string
  orderedQty: string
}

export function OutboundOrdersPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.OUTBOUND_MANAGE, activeWarehouseId)
    : false
  const canReadCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)

  const [statusFilter, setStatusFilter] = useState('')
  const [customerFilter, setCustomerFilter] = useState('')
  const [selected, setSelected] = useState<string[]>([])

  // Create drawer state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [customerCode, setCustomerCode] = useState('')
  const [externalRef, setExternalRef] = useState('')
  const [requiredShipDate, setRequiredShipDate] = useState('')
  const [shipLinesText, setShipLinesText] = useState('')
  const [shipCity, setShipCity] = useState('')
  const [shipRegion, setShipRegion] = useState('')
  const [shipPostal, setShipPostal] = useState('')
  const [shipCountry, setShipCountry] = useState('EG')
  const [lines, setLines] = useState<LineDraft[]>([{ key: 1, sku: '', uom: '', orderedQty: '1' }])
  const [nextKey, setNextKey] = useState(2)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const ordersQuery = useInfiniteQuery({
    queryKey: ['outbound', activeWarehouseId, 'orders', { statusFilter, customerFilter }],
    queryFn: ({ pageParam, signal }) =>
      listOutboundOrders(
        activeWarehouseId!,
        {
          status: (statusFilter || undefined) as OutboundOrderStatus | undefined,
          customerCode: customerFilter.trim() || undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
    enabled: Boolean(activeWarehouseId),
  })

  const customersQuery = useQuery({
    queryKey: ['catalog', 'customers', 'suggestions'],
    queryFn: ({ signal }) => listCustomers({ status: 'ACTIVE', limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })
  const itemsQuery = useQuery({
    queryKey: ['catalog', 'items', 'suggestions'],
    queryFn: ({ signal }) => listItems({ status: 'ACTIVE', limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })

  const rows = useMemo(() => ordersQuery.data?.pages.flatMap((p) => p.items) ?? [], [ordersQuery.data])

  async function loadCustomerDefaultShipTo(code: string) {
    setCustomerCode(code)
    if (!canReadCatalog || !code.trim()) return
    try {
      const res = await listCustomerAddresses(code.trim(), 'SHIP')
      const preferred = res.items.find((a) => a.isDefault) ?? res.items[0]
      if (preferred) {
        setShipLinesText(preferred.lines.join('\n'))
        setShipCity(preferred.city)
        setShipRegion(preferred.region ?? '')
        setShipPostal(preferred.postal ?? '')
        setShipCountry(preferred.country)
      }
    } catch {
      // Operator can still fill address manually.
    }
  }

  const createMutation = useMutation({
    mutationFn: () =>
      createOutboundOrder(activeWarehouseId!, {
        customerCode: customerCode.trim(),
        externalRef: externalRef.trim() || null,
        requiredShipDate: requiredShipDate || null,
        shipTo: {
          lines: shipLinesText.split('\n').map((l) => l.trim()).filter(Boolean),
          city: shipCity.trim(),
          region: shipRegion.trim() || null,
          postal: shipPostal.trim() || null,
          country: shipCountry.trim().toUpperCase(),
        },
        lines: lines.map((l) => ({
          sku: l.sku.trim(),
          ...(l.uom.trim() ? { uom: l.uom.trim() } : {}),
          orderedQty: Number.parseInt(l.orderedQty, 10),
        })),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['outbound', activeWarehouseId] })
      push(`Created outbound order ${created.number}.`)
      setDrawerOpen(false)
      navigate(`/app/outbound/orders/${created.number}`)
    },
    onError: (err) => setErrorMessage(err instanceof ApiError ? err.message : 'Could not create order.'),
  })

  const releaseWaveMutation = useMutation({
    mutationFn: () => createPickWave(activeWarehouseId!, selected),
    onSuccess: (wave) => {
      queryClient.invalidateQueries({ queryKey: ['outbound', activeWarehouseId] })
      setSelected([])
      push(`Released pick wave ${wave.number}.`)
      navigate(`/app/outbound/waves/${wave.number}`)
    },
    onError: (err) => push(err instanceof ApiError ? err.message : 'Could not release wave.', 'error'),
  })

  function openCreate() {
    const firstCustomer = customersQuery.data?.items[0]?.code ?? ''
    setExternalRef('')
    setRequiredShipDate('')
    setShipLinesText('')
    setShipCity('')
    setShipRegion('')
    setShipPostal('')
    setShipCountry('EG')
    setLines([{ key: 1, sku: '', uom: '', orderedQty: '1' }])
    setNextKey(2)
    setErrorMessage(null)
    setDrawerOpen(true)
    if (firstCustomer) void loadCustomerDefaultShipTo(firstCustomer)
    else setCustomerCode('')
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const addrLines = shipLinesText.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!customerCode.trim()) {
      setErrorMessage('Customer code is required.')
      return
    }
    if (addrLines.length < 1 || addrLines.length > 4 || !shipCity.trim() || !/^[A-Za-z]{2}$/.test(shipCountry.trim())) {
      setErrorMessage('Enter 1–4 ship-to lines, city, and a 2-letter ISO country code.')
      return
    }
    if (lines.some((l) => !l.sku.trim() || !Number.isInteger(Number(l.orderedQty)) || Number(l.orderedQty) < 1)) {
      setErrorMessage('Each line requires a valid SKU and positive ordered quantity.')
      return
    }
    setErrorMessage(null)
    createMutation.mutate()
  }

  function toggleSelect(orderNumber: string) {
    setSelected((prev) =>
      prev.includes(orderNumber) ? prev.filter((n) => n !== orderNumber) : [...prev, orderNumber],
    )
  }

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
        <Link to="/app/locations/warehouses" className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-green px-4 text-sm font-semibold text-white no-underline">
          Go to Warehouses
        </Link>
      </section>
    )
  }

  const columns: ColumnDef<OutboundOrderHeader>[] = [
    ...(canManage
      ? [
          {
            key: 'select',
            header: '',
            className: 'w-10',
            render: (o: OutboundOrderHeader) =>
              o.status === 'ALLOCATED' ? (
                <input
                  type="checkbox"
                  aria-label={`Select ${o.number} for pick wave`}
                  checked={selected.includes(o.number)}
                  onChange={() => toggleSelect(o.number)}
                  className="size-4 cursor-pointer accent-green"
                />
              ) : null,
          } satisfies ColumnDef<OutboundOrderHeader>,
        ]
      : []),
    {
      key: 'number',
      header: 'Order #',
      render: (o) => (
        <Link to={`/app/outbound/orders/${o.number}`} className="no-underline hover:opacity-80">
          <CodeBadge value={o.number} />
        </Link>
      ),
    },
    { key: 'customer', header: 'Customer', render: (o) => <CodeBadge value={o.customerCode} /> },
    {
      key: 'shipDate',
      header: 'Required ship date',
      render: (o) => <span className="font-mono text-xs text-muted tabular-nums">{o.requiredShipDate ?? '—'}</span>,
    },
    { key: 'status', header: 'Status', render: (o) => <Badge tone={statusTone(o.status)} dot>{o.status}</Badge> },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (o) => (
        <Link
          to={`/app/outbound/orders/${o.number}`}
          className="inline-flex min-h-9 items-center rounded-lg border border-line-strong px-3 text-xs font-semibold text-ink no-underline hover:border-green hover:text-green"
        >
          Open
        </Link>
      ),
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Outbound` : 'Outbound'}
        title="Outbound orders"
        description="Sales order intake, holds, allocation, wave picking, packing verification, and shipment dispatch."
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              {selected.length > 0 ? (
                <Button variant="accent" loading={releaseWaveMutation.isPending} onClick={() => releaseWaveMutation.mutate()}>
                  <Layers className="size-4" aria-hidden="true" />
                  Release pick wave ({selected.length})
                </Button>
              ) : null}
              <Button onClick={openCreate}>
                <Plus className="size-4" aria-hidden="true" />
                New outbound order
              </Button>
            </div>
          ) : null
        }
      />

      <div className="card-elevated mb-5 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:max-w-xl">
        <FormField id="ob-filter-status" label="Status">
          <select id="ob-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All statuses</option>
            {OUTBOUND_ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </FormField>
        <FormField id="ob-filter-cust" label="Customer code">
          <input id="ob-filter-cust" value={customerFilter} onChange={(e) => setCustomerFilter(e.target.value)} placeholder="CUST-1" className={`${INPUT_CLASSES} font-mono`} />
        </FormField>
      </div>

      <DataTable
        caption="Outbound orders"
        columns={columns}
        rows={rows}
        rowKey={(o) => o.number}
        loading={ordersQuery.isLoading}
        hasNextPage={ordersQuery.hasNextPage}
        isFetchingNextPage={ordersQuery.isFetchingNextPage}
        onLoadMore={() => ordersQuery.fetchNextPage()}
        emptyTitle="No outbound orders found"
        emptyDescription="Create a sales order to begin allocation and fulfillment."
      />

      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Create outbound order" description={`Shipping from ${activeWarehouse?.code ?? ''}`}>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField id="ob-cust" label="Customer code" required>
              <input
                id="ob-cust"
                list="ob-cust-list"
                value={customerCode}
                onChange={(e) => void loadCustomerDefaultShipTo(e.target.value)}
                placeholder="CUST-1"
                className={`${INPUT_CLASSES} font-mono`}
              />
            </FormField>
            <FormField id="ob-date" label="Required ship date">
              <input id="ob-date" type="date" value={requiredShipDate} onChange={(e) => setRequiredShipDate(e.target.value)} className={INPUT_CLASSES} />
            </FormField>
          </div>

          <FormField id="ob-ref" label="External reference">
            <input id="ob-ref" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} placeholder="SO-9001" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>

          <fieldset className="space-y-3 rounded-xl border border-line bg-paper p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Ship-to address snapshot</legend>
            <FormField id="ob-addr-lines" label="Street lines (1–4, one per line)" required>
              <textarea id="ob-addr-lines" rows={2} value={shipLinesText} onChange={(e) => setShipLinesText(e.target.value)} className={`${INPUT_CLASSES} min-h-16 resize-y`} />
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField id="ob-city" label="City" required>
                <input id="ob-city" value={shipCity} onChange={(e) => setShipCity(e.target.value)} className={INPUT_CLASSES} />
              </FormField>
              <FormField id="ob-country" label="Country (ISO-2)" required>
                <input id="ob-country" maxLength={2} value={shipCountry} onChange={(e) => setShipCountry(e.target.value.toUpperCase())} className={`${INPUT_CLASSES} font-mono uppercase`} />
              </FormField>
              <FormField id="ob-region" label="Region">
                <input id="ob-region" value={shipRegion} onChange={(e) => setShipRegion(e.target.value)} className={INPUT_CLASSES} />
              </FormField>
              <FormField id="ob-postal" label="Postal code">
                <input id="ob-postal" value={shipPostal} onChange={(e) => setShipPostal(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
              </FormField>
            </div>
          </fieldset>

          <fieldset className="rounded-xl border border-line p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <legend className="px-1 text-xs font-semibold text-ink">Order lines</legend>
              <Button size="sm" variant="ghost" onClick={() => { setLines((p) => [...p, { key: nextKey, sku: '', uom: '', orderedQty: '1' }]); setNextKey((k) => k + 1) }}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add line
              </Button>
            </div>
            <div className="space-y-3">
              {lines.map((line) => (
                <div key={line.key} className="grid grid-cols-[1.2fr_0.7fr_0.8fr_auto] items-end gap-2">
                  <FormField id={`obl-sku-${line.key}`} label="SKU" required>
                    <input id={`obl-sku-${line.key}`} list="ob-sku-list" value={line.sku} onChange={(e) => setLines((p) => p.map((l) => (l.key === line.key ? { ...l, sku: e.target.value } : l)))} className={`${INPUT_CLASSES} font-mono`} />
                  </FormField>
                  <FormField id={`obl-uom-${line.key}`} label="UoM">
                    <input id={`obl-uom-${line.key}`} value={line.uom} onChange={(e) => setLines((p) => p.map((l) => (l.key === line.key ? { ...l, uom: e.target.value } : l)))} placeholder="base" className={`${INPUT_CLASSES} font-mono`} />
                  </FormField>
                  <FormField id={`obl-qty-${line.key}`} label="Qty" required>
                    <input id={`obl-qty-${line.key}`} type="number" min="1" step="1" value={line.orderedQty} onChange={(e) => setLines((p) => p.map((l) => (l.key === line.key ? { ...l, orderedQty: e.target.value } : l)))} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
                  </FormField>
                  <button
                    type="button"
                    disabled={lines.length === 1}
                    onClick={() => setLines((p) => p.filter((l) => l.key !== line.key))}
                    aria-label="Remove line"
                    className="grid size-11 cursor-pointer place-items-center rounded-lg border border-line text-muted hover:border-danger-fg hover:text-danger-fg disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>Cancel</Button>
            <Button type="submit" loading={createMutation.isPending}>Create order</Button>
          </div>
        </form>
      </Drawer>

      <datalist id="ob-cust-list">
        {(customersQuery.data?.items ?? []).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
      </datalist>
      <datalist id="ob-sku-list">
        {(itemsQuery.data?.items ?? []).map((i) => <option key={i.id} value={i.sku}>{i.description}</option>)}
      </datalist>
    </div>
  )
}
