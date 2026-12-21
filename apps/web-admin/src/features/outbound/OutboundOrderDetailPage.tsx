import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Box,
  PauseCircle,
  PlayCircle,
  Send,
  Zap,
  XCircle,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  allocateOutboundOrder,
  cancelOutboundOrder,
  getOutboundOrder,
  placeOrderHold,
  releaseOrderHold,
  shipOutboundOrder,
  type OutboundOrderLine,
} from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

const PROGRESS_STEPS = ['OPEN', 'ALLOCATED', 'PICKING', 'PICKED', 'PACKED', 'SHIPPED'] as const

export function OutboundOrderDetailPage() {
  const { number = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = activeWarehouseId ? can(me?.access, PERMISSIONS.OUTBOUND_MANAGE, activeWarehouseId) : false
  const canPack = activeWarehouseId ? can(me?.access, PERMISSIONS.OUTBOUND_PACK, activeWarehouseId) : false
  const canShip = activeWarehouseId ? can(me?.access, PERMISSIONS.OUTBOUND_SHIP, activeWarehouseId) : false

  const orderQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'order', number],
    queryFn: ({ signal }) => getOutboundOrder(activeWarehouseId!, number, signal),
    enabled: Boolean(activeWarehouseId && number),
  })

  const [conflict, setConflict] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [holdOpen, setHoldOpen] = useState(false)
  const [holdReason, setHoldReason] = useState('')
  const [cancelOpen, setCancelOpen] = useState(false)
  const [shipOpen, setShipOpen] = useState(false)
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')

  function refresh() {
    setConflict(false)
    queryClient.invalidateQueries({ queryKey: ['outbound', activeWarehouseId] })
    queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId] })
    void orderQuery.refetch()
  }

  function handleError(err: unknown) {
    if (err instanceof ApiError && err.isConflict) {
      setConflict(true)
      setActionError(null)
    } else {
      setActionError(err instanceof ApiError ? err.message : 'Operation failed.')
    }
  }

  const allocateMutation = useMutation({
    mutationFn: () => allocateOutboundOrder(activeWarehouseId!, number, orderQuery.data!.version),
    onSuccess: (updated) => {
      push(`Order status is now ${updated.status}.`)
      refresh()
    },
    onError: handleError,
  })

  const holdMutation = useMutation({
    mutationFn: () =>
      placeOrderHold(activeWarehouseId!, number, {
        version: orderQuery.data!.version,
        reason: holdReason.trim(),
      }),
    onSuccess: () => {
      setHoldOpen(false)
      setHoldReason('')
      push('Hold placed on order.')
      refresh()
    },
    onError: (err) => {
      setHoldOpen(false)
      handleError(err)
    },
  })

  const releaseHoldMutation = useMutation({
    mutationFn: (holdId: string) =>
      releaseOrderHold(activeWarehouseId!, number, holdId, orderQuery.data!.version),
    onSuccess: (updated) => {
      push(`Hold released. Order is now ${updated.status}.`)
      refresh()
    },
    onError: handleError,
  })

  const cancelMutation = useMutation({
    mutationFn: () => cancelOutboundOrder(activeWarehouseId!, number, orderQuery.data!.version),
    onSuccess: () => {
      setCancelOpen(false)
      push('Outbound order cancelled.')
      refresh()
    },
    onError: (err) => {
      setCancelOpen(false)
      handleError(err)
    },
  })

  const shipMutation = useMutation({
    mutationFn: () =>
      shipOutboundOrder(activeWarehouseId!, number, {
        version: orderQuery.data!.version,
        carrier: carrier.trim(),
        tracking: tracking.trim() || null,
      }),
    onSuccess: () => {
      setShipOpen(false)
      push('Shipment dispatched.')
      refresh()
    },
    onError: (err) => {
      setShipOpen(false)
      handleError(err)
    },
  })

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  if (orderQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-line bg-surface" />
  }

  if (orderQuery.isError || !orderQuery.data) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Outbound order not found</h1>
        <Link to="/app/outbound/orders" className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline">
          Back to Outbound orders
        </Link>
      </section>
    )
  }

  const order = orderQuery.data
  const activeHolds = order.holds.filter((h) => h.releasedAt === null)
  const hasAnyPicked = order.lines.some((l) => l.pickedBaseQty > 0)
  const canAllocate = canManage && (order.status === 'OPEN' || order.status === 'BACKORDERED') && activeHolds.length === 0
  const canHold = canManage && order.status !== 'SHIPPED' && order.status !== 'CANCELLED'
  const canCancel = canManage && order.status !== 'SHIPPED' && order.status !== 'CANCELLED' && !hasAnyPicked
  const canOpenPack = canPack && order.status === 'PICKED'
  const canDispatch = canShip && order.status === 'PACKED'
  const currentStepIdx = PROGRESS_STEPS.indexOf(order.status as (typeof PROGRESS_STEPS)[number])

  const lineColumns: ColumnDef<OutboundOrderLine>[] = [
    { key: 'lineNo', header: '#', render: (l) => <span className="font-mono text-xs text-muted">{l.lineNo}</span> },
    { key: 'sku', header: 'SKU', render: (l) => <CodeBadge value={l.sku} /> },
    { key: 'uom', header: 'UoM', render: (l) => <span className="font-mono text-xs">{l.uom}</span> },
    { key: 'orderedBaseQty', header: 'Ordered (base)', align: 'right', render: (l) => <span className="font-mono text-sm tabular-nums">{l.orderedBaseQty}</span> },
    { key: 'pickedBaseQty', header: 'Picked (base)', align: 'right', render: (l) => <span className="font-mono text-sm font-semibold text-green tabular-nums">{l.pickedBaseQty}</span> },
    { key: 'remainingBaseQty', header: 'Remaining', align: 'right', render: (l) => <span className="font-mono text-sm text-muted tabular-nums">{l.remainingBaseQty}</span> },
  ]

  return (
    <div className="flex flex-col gap-6">
      <Link to="/app/outbound/orders" className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Outbound orders
      </Link>

      <PageHeader
        eyebrow={`Outbound · ${order.customerCode}`}
        title={order.number}
        description={`Required ship date: ${order.requiredShipDate ?? 'Unscheduled'}${order.externalRef ? ` · Ref: ${order.externalRef}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(order.status)} dot>{order.status}</Badge>
            <span className="font-mono text-xs text-muted tabular-nums">v{order.version}</span>
            {canAllocate ? (
              <Button size="sm" loading={allocateMutation.isPending} onClick={() => allocateMutation.mutate()}>
                <Zap className="size-3.5" aria-hidden="true" />
                {order.status === 'BACKORDERED' ? 'Retry allocation' : 'Allocate stock'}
              </Button>
            ) : null}
            {canOpenPack ? (
              <Button size="sm" variant="accent" onClick={() => navigate(`/app/outbound/orders/${order.number}/pack`)}>
                <Box className="size-3.5" aria-hidden="true" />
                Packing station
              </Button>
            ) : null}
            {canDispatch ? (
              <Button size="sm" onClick={() => { setCarrier(''); setTracking(''); setShipOpen(true) }}>
                <Send className="size-3.5" aria-hidden="true" />
                Dispatch shipment
              </Button>
            ) : null}
            {canHold ? (
              <Button size="sm" variant="secondary" onClick={() => setHoldOpen(true)}>
                <PauseCircle className="size-3.5" aria-hidden="true" />
                Place hold
              </Button>
            ) : null}
            {canCancel ? (
              <Button size="sm" variant="danger" onClick={() => setCancelOpen(true)}>
                <XCircle className="size-3.5" aria-hidden="true" />
                Cancel
              </Button>
            ) : null}
          </div>
        }
      />

      {conflict ? <ConflictBanner onReload={refresh} /> : null}
      {actionError ? <ErrorSummary message={actionError} /> : null}

      {/* Fulfillment Progress Strip */}
      <ol className="card-elevated grid grid-cols-3 gap-2 rounded-xl border border-line bg-surface p-4 sm:grid-cols-6" aria-label="Order fulfillment progress">
        {PROGRESS_STEPS.map((step, idx) => {
          const done = currentStepIdx >= idx && currentStepIdx !== -1
          return (
            <li
              key={step}
              className={`rounded-lg border px-2 py-2 text-center font-mono text-[11px] font-semibold ${
                order.status === step
                  ? 'border-green bg-green text-white'
                  : done
                    ? 'border-success-fg/25 bg-success-bg text-success-fg'
                    : 'border-line bg-surface-subtle text-muted'
              }`}
            >
              {step}
            </li>
          )
        })}
      </ol>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.45fr_0.55fr]">
        <div className="flex flex-col gap-6">
          <section>
            <h2 className="mb-3 font-display text-base font-bold text-ink">Order lines ({order.lines.length})</h2>
            <DataTable caption="Outbound order lines" columns={lineColumns} rows={order.lines} rowKey={(l) => String(l.lineNo)} />
          </section>

          {order.allocations.length > 0 ? (
            <section className="card-elevated rounded-xl border border-line bg-surface p-5">
              <h2 className="mb-3 font-display text-base font-bold text-ink">Active reservations</h2>
              <ul className="divide-y divide-line text-sm">
                {order.allocations.map((a) => (
                  <li key={a.reservationId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="flex items-center gap-2">
                      <CodeBadge value={a.sku} />
                      <span className="text-xs text-muted">from</span>
                      <CodeBadge value={a.locationId} />
                    </div>
                    <span className="font-mono text-sm font-bold text-green tabular-nums">{a.quantity}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {order.shipment ? (
            <section className="rounded-xl border border-success-fg/25 bg-success-bg p-5 text-success-fg">
              <h2 className="font-display text-base font-bold">Shipment dispatched</h2>
              <dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-xs opacity-80">Carrier</dt><dd className="font-semibold">{order.shipment.carrier}</dd></div>
                <div><dt className="text-xs opacity-80">Tracking</dt><dd className="font-mono">{order.shipment.tracking ?? '—'}</dd></div>
                <div><dt className="text-xs opacity-80">Shipped at</dt><dd className="font-mono text-xs">{new Date(order.shipment.shippedAt).toLocaleString()}</dd></div>
              </dl>
            </section>
          ) : null}
        </div>

        <aside className="flex flex-col gap-5">
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <h2 className="font-display text-sm font-bold text-ink">Ship-to snapshot</h2>
            <address className="mt-2 not-italic text-sm leading-relaxed text-muted">
              {order.shipTo.lines.map((line, i) => <div key={i}>{line}</div>)}
              <div>
                {order.shipTo.city}
                {order.shipTo.region ? `, ${order.shipTo.region}` : ''}
                {order.shipTo.postal ? ` ${order.shipTo.postal}` : ''} · <span className="font-mono text-xs">{order.shipTo.country}</span>
              </div>
            </address>
          </section>

          {order.holds.length > 0 ? (
            <section className="card-elevated rounded-xl border border-line bg-surface p-5">
              <h2 className="mb-3 font-display text-sm font-bold text-ink">Holds ({activeHolds.length} active)</h2>
              <ul className="space-y-2.5">
                {order.holds.map((h) => (
                  <li key={h.id} className="rounded-lg border border-line bg-paper p-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-ink">{h.reason}</span>
                      <Badge tone={h.releasedAt ? 'neutral' : 'warn'}>{h.releasedAt ? 'RELEASED' : 'ACTIVE'}</Badge>
                    </div>
                    {!h.releasedAt && canManage ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="mt-2"
                        loading={releaseHoldMutation.isPending}
                        onClick={() => releaseHoldMutation.mutate(h.id)}
                      >
                        <PlayCircle className="size-3.5" aria-hidden="true" />
                        Release hold
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <h2 className="mb-3 font-display text-sm font-bold text-ink">Status history</h2>
            <ol className="space-y-2.5 text-xs">
              {order.statusHistory.map((ev) => (
                <li key={ev.id} className="border-l-2 border-line pl-3">
                  <p className="font-mono font-semibold text-ink">
                    {ev.fromStatus ? `${ev.fromStatus} → ` : ''}{ev.toStatus}
                  </p>
                  {ev.reason ? <p className="text-muted">{ev.reason}</p> : null}
                  <p className="text-[11px] text-muted">{new Date(ev.changedAt).toLocaleString()}</p>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>

      <Modal open={holdOpen} onClose={() => setHoldOpen(false)} title="Place order hold" size="sm">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (holdReason.trim()) holdMutation.mutate() }} className="flex flex-col gap-4">
          <FormField id="hold-reason" label="Reason" required>
            <input id="hold-reason" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} maxLength={200} placeholder="Credit check pending" className={INPUT_CLASSES} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setHoldOpen(false)}>Cancel</Button>
            <Button type="submit" variant="accent" loading={holdMutation.isPending}>Place hold</Button>
          </div>
        </form>
      </Modal>

      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel outbound order?" description="Any active stock reservations will be released." size="sm">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep order</Button>
          <Button variant="danger" loading={cancelMutation.isPending} onClick={() => cancelMutation.mutate()}>Cancel order</Button>
        </div>
      </Modal>

      <Modal open={shipOpen} onClose={() => setShipOpen(false)} title="Dispatch shipment" description={`Moves ${order.number} to SHIPPED.`} size="sm">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (carrier.trim()) shipMutation.mutate() }} className="flex flex-col gap-4">
          <FormField id="ship-carrier" label="Carrier" required>
            <input id="ship-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="DHL" className={INPUT_CLASSES} />
          </FormField>
          <FormField id="ship-tracking" label="Tracking number (optional)">
            <input id="ship-tracking" value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="TRK-991" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setShipOpen(false)}>Cancel</Button>
            <Button type="submit" loading={shipMutation.isPending}>Dispatch</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
