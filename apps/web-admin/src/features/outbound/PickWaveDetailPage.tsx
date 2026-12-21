import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CheckCircle2 } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { confirmPickTask, getPickWave, type PickTask } from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

export function PickWaveDetailPage() {
  const { waveNumber = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canPick = activeWarehouseId
    ? can(me?.access, PERMISSIONS.OUTBOUND_PICK, activeWarehouseId)
    : false

  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const waveQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'wave', waveNumber],
    queryFn: ({ signal }) => getPickWave(activeWarehouseId!, waveNumber, signal),
    enabled: Boolean(activeWarehouseId && waveNumber),
  })

  function refresh() {
    setConflict(false)
    queryClient.invalidateQueries({ queryKey: ['outbound', activeWarehouseId] })
    queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId] })
    void waveQuery.refetch()
  }

  const confirmMutation = useMutation({
    mutationFn: ({ task, pickedQuantity }: { task: PickTask; pickedQuantity: number }) =>
      confirmPickTask(activeWarehouseId!, waveNumber, task.id, {
        version: task.version,
        pickedQuantity,
      }),
    onMutate: ({ task }) => {
      setConfirmingId(task.id)
      setActionError(null)
    },
    onSuccess: (_data, { task }) => {
      setDrafts((prev) => {
        const next = { ...prev }
        delete next[task.id]
        return next
      })
      push(`Confirmed pick for ${task.sku} at ${task.locationId}.`)
      refresh()
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict) {
        setConflict(true)
        setActionError(null)
      } else {
        setActionError(err instanceof ApiError ? err.message : 'Failed to confirm pick task.')
      }
    },
    onSettled: () => setConfirmingId(null),
  })

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  if (waveQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-line bg-surface" />
  }

  if (waveQuery.isError || !waveQuery.data) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Pick wave not found</h1>
        <Link
          to="/app/outbound/waves"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline"
        >
          Back to Pick waves
        </Link>
      </section>
    )
  }

  const wave = waveQuery.data
  const sortedTasks = [...wave.pickList].sort(
    (a, b) =>
      a.locationId.localeCompare(b.locationId) ||
      a.sku.localeCompare(b.sku) ||
      a.orderNumber.localeCompare(b.orderNumber),
  )
  const completedCount = sortedTasks.filter((t) => t.status === 'COMPLETE').length

  function parseQty(task: PickTask): number | null {
    const raw = drafts[task.id] ?? String(task.quantity)
    if (!/^\d+$/.test(raw.trim())) return null
    const val = Number(raw.trim())
    if (val < 0 || val > task.quantity) return null
    return val
  }

  const columns: ColumnDef<PickTask>[] = [
    {
      key: 'locationId',
      header: 'Location',
      render: (t) => <CodeBadge value={t.locationId} />,
    },
    {
      key: 'sku',
      header: 'SKU',
      render: (t) => <CodeBadge value={t.sku} />,
    },
    {
      key: 'orderNumber',
      header: 'Order / line',
      render: (t) => (
        <div className="flex items-center gap-1.5">
          <Link
            to={`/app/outbound/orders/${encodeURIComponent(t.orderNumber)}`}
            className="font-mono text-xs font-semibold text-green no-underline hover:underline"
          >
            {t.orderNumber}
          </Link>
          <span className="font-mono text-[11px] text-muted">#{t.lineNo}</span>
        </div>
      ),
    },
    {
      key: 'quantity',
      header: 'Target',
      align: 'right',
      render: (t) => <span className="font-mono text-sm font-semibold tabular-nums">{t.quantity}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (t) => (
        <Badge tone={statusTone(t.status)} dot>
          {t.status}
        </Badge>
      ),
    },
    {
      key: 'picked',
      header: 'Picked qty',
      render: (t) => {
        if (t.status === 'COMPLETE') {
          return (
            <span className="inline-flex items-center gap-1.5 font-mono text-sm font-semibold text-success-fg tabular-nums">
              <CheckCircle2 className="size-4" aria-hidden="true" />
              {t.pickedQuantity}
            </span>
          )
        }
        const raw = drafts[t.id] ?? String(t.quantity)
        const parsed = parseQty(t)
        const isShortPick = parsed !== null && parsed < t.quantity
        return (
          <div className="flex flex-col gap-1">
            <input
              type="number"
              min={0}
              max={t.quantity}
              step={1}
              aria-label={`Picked quantity for ${t.sku} at ${t.locationId}`}
              value={raw}
              disabled={!canPick}
              onChange={(e) => setDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))}
              className={`${INPUT_CLASSES} min-h-9 w-24 py-1 font-mono tabular-nums`}
            />
            {isShortPick ? (
              <span className="text-[11px] font-medium text-warn-fg">
                Short pick: {t.quantity - parsed} backordered
              </span>
            ) : null}
          </div>
        )
      },
    },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      render: (t) => {
        if (t.status === 'COMPLETE') {
          return <span className="font-mono text-xs text-muted">v{t.version}</span>
        }
        const parsed = parseQty(t)
        return (
          <Button
            size="sm"
            disabled={!canPick || parsed === null || confirmMutation.isPending}
            loading={confirmingId === t.id && confirmMutation.isPending}
            onClick={() => {
              if (parsed !== null) {
                confirmMutation.mutate({ task: t, pickedQuantity: parsed })
              }
            }}
          >
            Confirm pick
          </Button>
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <Link
        to="/app/outbound/waves"
        className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Pick waves
      </Link>

      <PageHeader
        eyebrow="Outbound · Pick wave"
        title={wave.number}
        description={`Released ${new Date(wave.createdAt).toLocaleString()} · ${completedCount}/${sortedTasks.length} tasks complete`}
        actions={
          <Badge tone={statusTone(wave.status)} dot>
            {wave.status}
          </Badge>
        }
      />

      {conflict ? <ConflictBanner onReload={refresh} /> : null}
      {actionError ? <ErrorSummary message={actionError} /> : null}

      <section className="card-elevated rounded-xl border border-line bg-surface p-5">
        <h2 className="mb-3 font-display text-sm font-bold text-ink">
          Included orders ({wave.orders.length})
        </h2>
        <div className="flex flex-wrap gap-2">
          {wave.orders.map((order) => (
            <Link
              key={order.id}
              to={`/app/outbound/orders/${encodeURIComponent(order.number)}`}
              className="inline-flex items-center gap-2 rounded-lg border border-line bg-paper px-3 py-1.5 text-xs no-underline transition-colors hover:border-green"
            >
              <CodeBadge value={order.number} />
              <span className="font-medium text-muted">{order.customerCode}</span>
            </Link>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 font-display text-base font-bold text-ink">
          Pick list (sorted by location)
        </h2>
        <DataTable
          caption="Location-sorted pick list"
          columns={columns}
          rows={sortedTasks}
          rowKey={(t) => t.id}
          emptyTitle="No pick tasks"
          emptyDescription="This wave has no pick tasks."
        />
      </section>
    </div>
  )
}
