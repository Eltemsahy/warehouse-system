import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ASN_STATUSES, listAsns, type AsnHeader, type AsnStatus } from '../../api/endpoints/inbound'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useWarehouse } from '../../warehouse/warehouse-context'

export function AsnsPage() {
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const [statusFilter, setStatusFilter] = useState('')
  const [orderFilter, setOrderFilter] = useState('')

  const query = useInfiniteQuery({
    queryKey: ['inbound', activeWarehouseId, 'asns', { statusFilter, orderFilter }],
    queryFn: ({ pageParam, signal }) =>
      listAsns(
        activeWarehouseId!,
        {
          status: (statusFilter || undefined) as AsnStatus | undefined,
          orderNumber: orderFilter.trim() || undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
    enabled: Boolean(activeWarehouseId),
  })

  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data])

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  const columns: ColumnDef<AsnHeader>[] = [
    {
      key: 'number',
      header: 'ASN #',
      render: (a) => (
        <Link to={`/app/inbound/asns/${a.number}`} className="no-underline hover:opacity-80">
          <CodeBadge value={a.number} />
        </Link>
      ),
    },
    {
      key: 'order',
      header: 'Order #',
      render: (a) => (
        <Link to={`/app/inbound/orders/${a.orderNumber}`} className="no-underline hover:opacity-80">
          <CodeBadge value={a.orderNumber} />
        </Link>
      ),
    },
    { key: 'carrier', header: 'Carrier', render: (a) => <span className="text-xs text-ink">{a.carrier ?? '—'}</span> },
    { key: 'tracking', header: 'Tracking', render: (a) => a.tracking ? <CodeBadge value={a.tracking} /> : <span className="text-xs text-muted">—</span> },
    { key: 'eta', header: 'ETA', render: (a) => <span className="font-mono text-xs text-muted tabular-nums">{a.eta ? new Date(a.eta).toLocaleString() : '—'}</span> },
    { key: 'status', header: 'Status', render: (a) => <Badge tone={statusTone(a.status)} dot>{a.status}</Badge> },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (a) => (
        <Link
          to={`/app/inbound/asns/${a.number}`}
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
        title="Advance Ship Notices"
        description="Track announced incoming shipments linked to inbound orders."
      />

      <div className="card-elevated mb-5 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:max-w-xl">
        <FormField id="asns-filter-status" label="Status">
          <select id="asns-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All statuses</option>
            {ASN_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </FormField>
        <FormField id="asns-filter-order" label="Order number">
          <input id="asns-filter-order" value={orderFilter} onChange={(e) => setOrderFilter(e.target.value)} placeholder="IB-00000001" className={`${INPUT_CLASSES} font-mono`} />
        </FormField>
      </div>

      <DataTable
        caption="Advance Ship Notices"
        columns={columns}
        rows={rows}
        rowKey={(a) => a.number}
        loading={query.isLoading}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => query.fetchNextPage()}
        emptyTitle="No ASNs found"
        emptyDescription="Announce an ASN from any Expected or Arriving inbound order."
      />
    </div>
  )
}
