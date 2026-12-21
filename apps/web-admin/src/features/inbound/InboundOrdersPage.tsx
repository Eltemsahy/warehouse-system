import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Info, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { listItems, listSuppliers } from '../../api/endpoints/catalog'
import {
  CREATABLE_INBOUND_TYPES,
  createInboundOrder,
  INBOUND_ORDER_STATUSES,
  INBOUND_ORDER_TYPES,
  listInboundOrders,
  type CreatableInboundType,
  type InboundOrderHeader,
  type InboundOrderStatus,
  type InboundOrderType,
} from '../../api/endpoints/inbound'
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
  expectedQty: string
}

export function InboundOrdersPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INBOUND_MANAGE, activeWarehouseId)
    : false
  const canReadCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)

  const [statusFilter, setStatusFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [supplierFilter, setSupplierFilter] = useState('')

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [orderType, setOrderType] = useState<CreatableInboundType>('PO')
  const [supplierCode, setSupplierCode] = useState('')
  const [expectedDate, setExpectedDate] = useState('')
  const [externalRef, setExternalRef] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([{ key: 1, sku: '', uom: '', expectedQty: '10' }])
  const [nextKey, setNextKey] = useState(2)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const ordersQuery = useInfiniteQuery({
    queryKey: ['inbound', activeWarehouseId, 'orders', { statusFilter, typeFilter, supplierFilter }],
    queryFn: ({ pageParam, signal }) =>
      listInboundOrders(
        activeWarehouseId!,
        {
          status: (statusFilter || undefined) as InboundOrderStatus | undefined,
          type: (typeFilter || undefined) as InboundOrderType | undefined,
          supplierCode: supplierFilter.trim() || undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
    enabled: Boolean(activeWarehouseId),
  })

  const suppliersQuery = useQuery({
    queryKey: ['catalog', 'suppliers', 'suggestions'],
    queryFn: ({ signal }) => listSuppliers({ status: 'ACTIVE', limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })
  const itemsQuery = useQuery({
    queryKey: ['catalog', 'items', 'suggestions'],
    queryFn: ({ signal }) => listItems({ status: 'ACTIVE', limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })

  const rows = useMemo(
    () => ordersQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [ordersQuery.data],
  )

  const createMutation = useMutation({
    mutationFn: () =>
      createInboundOrder(activeWarehouseId!, {
        type: orderType,
        supplierCode: orderType === 'PO' ? supplierCode.trim() : null,
        expectedDate: expectedDate || null,
        externalRef: externalRef.trim() || null,
        lines: lines.map((l) => ({
          sku: l.sku.trim(),
          ...(l.uom.trim() ? { uom: l.uom.trim() } : {}),
          expectedQty: Number.parseInt(l.expectedQty, 10),
        })),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['inbound', activeWarehouseId] })
      push(`Created inbound order ${created.number}.`)
      setDrawerOpen(false)
      navigate(`/app/inbound/orders/${created.number}`)
    },
    onError: (err) =>
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not create inbound order.'),
  })

  function openCreate() {
    setOrderType('PO')
    setSupplierCode(suppliersQuery.data?.items[0]?.code ?? '')
    setExpectedDate('')
    setExternalRef('')
    setLines([{ key: 1, sku: '', uom: '', expectedQty: '10' }])
    setNextKey(2)
    setErrorMessage(null)
    setDrawerOpen(true)
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (orderType === 'PO' && !supplierCode.trim()) {
      setErrorMessage('A supplier code is required for PO orders.')
      return
    }
    if (lines.some((l) => !l.sku.trim() || !Number.isInteger(Number(l.expectedQty)) || Number(l.expectedQty) < 1)) {
      setErrorMessage('Each line requires a valid SKU and positive expected quantity.')
      return
    }
    setErrorMessage(null)
    createMutation.mutate()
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

  const columns: ColumnDef<InboundOrderHeader>[] = [
    {
      key: 'number',
      header: 'Order #',
      render: (o) => (
        <Link to={`/app/inbound/orders/${o.number}`} className="no-underline hover:opacity-80">
          <CodeBadge value={o.number} />
        </Link>
      ),
    },
    { key: 'type', header: 'Type', render: (o) => <Badge tone="neutral">{o.type}</Badge> },
    {
      key: 'supplier',
      header: 'Supplier',
      render: (o) =>
        o.supplierCode ? <CodeBadge value={o.supplierCode} /> : <span className="text-xs text-muted">—</span>,
    },
    {
      key: 'expected',
      header: 'Expected date',
      render: (o) => (
        <span className="font-mono text-xs text-muted tabular-nums">{o.expectedDate ?? '—'}</span>
      ),
    },
    { key: 'status', header: 'Status', render: (o) => <Badge tone={statusTone(o.status)} dot>{o.status}</Badge> },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (o) => (
        <Link
          to={`/app/inbound/orders/${o.number}`}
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
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Inbound` : 'Inbound'}
        title="Inbound orders"
        description="Purchase orders and incoming transfers with line editing and Advance Ship Notices (ASNs)."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New inbound order
            </Button>
          ) : null
        }
      />

      <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-line bg-surface-subtle p-3.5 text-xs text-muted">
        <Info className="mt-0.5 size-4 shrink-0 text-green" aria-hidden="true" />
        <span>
          Physical dock receiving & putaway check-in endpoints are upcoming backend milestones.
          Inbound orders, lines, and ASNs can be managed end-to-end here.
        </span>
      </div>

      <div className="card-elevated mb-5 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-3">
        <FormField id="ib-filter-status" label="Status">
          <select id="ib-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All statuses</option>
            {INBOUND_ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </FormField>
        <FormField id="ib-filter-type" label="Type">
          <select id="ib-filter-type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All types</option>
            {INBOUND_ORDER_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </FormField>
        <FormField id="ib-filter-sup" label="Supplier code">
          <input id="ib-filter-sup" value={supplierFilter} onChange={(e) => setSupplierFilter(e.target.value)} placeholder="SUP-1" className={`${INPUT_CLASSES} font-mono`} />
        </FormField>
      </div>

      <DataTable
        caption="Inbound orders"
        columns={columns}
        rows={rows}
        rowKey={(o) => o.number}
        loading={ordersQuery.isLoading}
        hasNextPage={ordersQuery.hasNextPage}
        isFetchingNextPage={ordersQuery.isFetchingNextPage}
        onLoadMore={() => ordersQuery.fetchNextPage()}
        emptyTitle="No inbound orders found"
        emptyDescription="Create a purchase order or transfer to announce incoming goods."
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Create inbound order"
        description={`Receiving warehouse: ${activeWarehouse?.code ?? ''}`}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="ib-type" label="Order type" required>
              <select
                id="ib-type"
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as CreatableInboundType)}
                className={INPUT_CLASSES}
              >
                {CREATABLE_INBOUND_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </FormField>
            {orderType === 'PO' ? (
              <FormField id="ib-supplier" label="Supplier code" required>
                <input
                  id="ib-supplier"
                  list="ib-sup-list"
                  value={supplierCode}
                  onChange={(e) => setSupplierCode(e.target.value)}
                  placeholder="SUP-1"
                  className={`${INPUT_CLASSES} font-mono`}
                />
              </FormField>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="ib-date" label="Expected date">
              <input id="ib-date" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} className={INPUT_CLASSES} />
            </FormField>
            <FormField id="ib-ref" label="External reference">
              <input id="ib-ref" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} placeholder="ERP-PO-1042" className={`${INPUT_CLASSES} font-mono`} />
            </FormField>
          </div>

          <fieldset className="rounded-xl border border-line p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <legend className="px-1 text-xs font-semibold text-ink">Order lines</legend>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLines((prev) => [...prev, { key: nextKey, sku: '', uom: '', expectedQty: '10' }])
                  setNextKey((k) => k + 1)
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                Add line
              </Button>
            </div>
            <div className="space-y-3">
              {lines.map((line) => (
                <div key={line.key} className="grid grid-cols-[1.2fr_0.7fr_0.8fr_auto] items-end gap-2">
                  <FormField id={`ibl-sku-${line.key}`} label="SKU" required>
                    <input
                      id={`ibl-sku-${line.key}`}
                      list="ib-sku-list"
                      value={line.sku}
                      onChange={(e) => setLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, sku: e.target.value } : l)))}
                      placeholder="SKU-1"
                      className={`${INPUT_CLASSES} font-mono`}
                    />
                  </FormField>
                  <FormField id={`ibl-uom-${line.key}`} label="UoM">
                    <input
                      id={`ibl-uom-${line.key}`}
                      value={line.uom}
                      onChange={(e) => setLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, uom: e.target.value } : l)))}
                      placeholder="base"
                      className={`${INPUT_CLASSES} font-mono`}
                    />
                  </FormField>
                  <FormField id={`ibl-qty-${line.key}`} label="Qty" required>
                    <input
                      id={`ibl-qty-${line.key}`}
                      type="number"
                      min="1"
                      step="1"
                      value={line.expectedQty}
                      onChange={(e) => setLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, expectedQty: e.target.value } : l)))}
                      className={`${INPUT_CLASSES} font-mono tabular-nums`}
                    />
                  </FormField>
                  <button
                    type="button"
                    disabled={lines.length === 1}
                    onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                    aria-label="Remove line"
                    className="grid size-11 cursor-pointer place-items-center rounded-lg border border-line text-muted hover:border-danger-fg hover:text-danger-fg disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>Cancel</Button>
            <Button type="submit" loading={createMutation.isPending}>Create order</Button>
          </div>
        </form>
      </Drawer>

      <datalist id="ib-sup-list">
        {(suppliersQuery.data?.items ?? []).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
      </datalist>
      <datalist id="ib-sku-list">
        {(itemsQuery.data?.items ?? []).map((i) => <option key={i.id} value={i.sku}>{i.description}</option>)}
      </datalist>
    </div>
  )
}
