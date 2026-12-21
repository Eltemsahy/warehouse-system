import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CheckCircle2, EyeOff, RefreshCw, ShieldAlert, XCircle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  approveCycleCount,
  getCycleCount,
  rejectCycleCount,
  startCycleCount,
  submitCycleCount,
  type CycleCountView,
} from '../../api/endpoints/inventory'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

function BlindCountForm({
  count,
  canAdjust,
  onChanged,
}: {
  count: CycleCountView
  canAdjust: boolean
  onChanged: () => void
}) {
  const { push } = useToast()
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      count.lines.map((line) => [
        line.sku,
        line.countedQuantity !== null ? String(line.countedQuantity) : '',
      ]),
    ),
  )
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState(0)

  const submitMutation = useMutation({
    mutationFn: (lines: Array<{ sku: string; countedQuantity: number }>) =>
      submitCycleCount(count.warehouseId, count.id, { version: count.version, lines }),
    onSuccess: (updated) => {
      push(
        updated.status === 'COMPLETED'
          ? 'Zero variance — cycle count completed.'
          : 'Count submitted for independent variance approval.',
      )
      onChanged()
    },
    onError: (err) => {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not submit cycle count.')
      setFocusKey((k) => k + 1)
      if (err instanceof ApiError && err.isConflict) {
        onChanged()
      }
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const lines: Array<{ sku: string; countedQuantity: number }> = []
    for (const line of count.lines) {
      const raw = (quantities[line.sku] ?? '').trim()
      const num = Number(raw)
      if (raw === '' || !Number.isInteger(num) || num < 0) {
        setErrorMessage(`Enter a whole number >= 0 for SKU ${line.sku}.`)
        setFocusKey((k) => k + 1)
        return
      }
      lines.push({ sku: line.sku, countedQuantity: num })
    }
    setErrorMessage(null)
    submitMutation.mutate(lines)
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
      <div className="flex items-start gap-3 rounded-xl border border-line-strong bg-forest-tint p-4 text-sm text-green-dark">
        <EyeOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>
          <strong>Blind count active:</strong> Expected stock quantities are intentionally hidden
          until you submit your physical count.
        </p>
      </div>

      <ErrorSummary message={errorMessage} focusKey={focusKey} />

      <div className="card-elevated overflow-hidden rounded-xl border border-line bg-surface">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-line bg-surface-subtle">
              <th className="px-5 py-3.5 text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                SKU
              </th>
              <th className="px-5 py-3.5 text-right text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                Counted quantity
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {count.lines.map((line) => (
              <tr key={line.sku}>
                <td className="px-5 py-3.5">
                  <CodeBadge value={line.sku} />
                </td>
                <td className="px-5 py-3.5 text-right">
                  <label htmlFor={`qty-${line.sku}`} className="sr-only">
                    Counted quantity for {line.sku}
                  </label>
                  <input
                    id={`qty-${line.sku}`}
                    type="number"
                    min="0"
                    step="1"
                    disabled={!canAdjust}
                    value={quantities[line.sku] ?? ''}
                    onChange={(e) =>
                      setQuantities((prev) => ({ ...prev, [line.sku]: e.target.value }))
                    }
                    className={`${INPUT_CLASSES} ml-auto max-w-[160px] text-right font-mono tabular-nums`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canAdjust ? (
        <div className="flex justify-end">
          <Button type="submit" loading={submitMutation.isPending}>
            Submit count
          </Button>
        </div>
      ) : null}
    </form>
  )
}

export function CycleCountDetailPage() {
  const { countId = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canAdjust = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INVENTORY_ADJUST, activeWarehouseId)
    : false

  const [approveOpen, setApproveOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)

  const countQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'cycle-count', countId],
    queryFn: ({ signal }) => getCycleCount(activeWarehouseId!, countId, signal),
    enabled: Boolean(activeWarehouseId && countId),
    retry: false,
  })

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'cycle-counts'] })
    void countQuery.refetch()
  }

  const approveMutation = useMutation({
    mutationFn: (c: CycleCountView) => approveCycleCount(c.warehouseId, c.id, c.version),
    onSuccess: () => {
      setApproveOpen(false)
      setActionError(null)
      push('Variances approved and adjustments posted atomically.')
      refresh()
    },
    onError: (err) => {
      setApproveOpen(false)
      setActionError(err instanceof ApiError ? err.message : 'Could not approve count.')
      if (err instanceof ApiError && err.isConflict) refresh()
    },
  })

  const rejectMutation = useMutation({
    mutationFn: (c: CycleCountView) =>
      rejectCycleCount(c.warehouseId, c.id, { version: c.version, reason: rejectReason.trim() }),
    onSuccess: () => {
      setRejectOpen(false)
      setRejectReason('')
      setActionError(null)
      push('Cycle count variance rejected.')
      refresh()
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Could not reject count.')
      if (err instanceof ApiError && err.isConflict) {
        setRejectOpen(false)
        refresh()
      }
    },
  })

  const recountMutation = useMutation({
    mutationFn: (c: CycleCountView) =>
      startCycleCount(c.warehouseId, {
        locationId: c.locationId,
        skus: c.lines.map((line) => line.sku),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'cycle-counts'] })
      push('Started a fresh recount session.')
      navigate(`/app/inventory/cycle-counts/${created.id}`)
    },
    onError: (err) =>
      setActionError(err instanceof ApiError ? err.message : 'Could not start recount.'),
  })

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  if (countQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-line bg-surface" />
  }

  if (countQuery.isError || !countQuery.data) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Cycle count not found</h1>
        <Link
          to="/app/inventory/cycle-counts"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline"
        >
          Back to Cycle counts
        </Link>
      </section>
    )
  }

  const count = countQuery.data
  const isSelfSubmitted = Boolean(count.submittedBy && me?.user.id && count.submittedBy === me.user.id)

  return (
    <div className="flex flex-col gap-5">
      <Link
        to="/app/inventory/cycle-counts"
        className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Cycle counts
      </Link>

      <PageHeader
        eyebrow="Inventory · Cycle count"
        title={`Location ${count.locationId}`}
        actions={
          <div className="flex items-center gap-2">
            <CodeBadge value={count.locationId} copyable />
            <Badge tone={statusTone(count.status)} dot>{count.status}</Badge>
            <span className="font-mono text-xs text-muted tabular-nums">v{count.version}</span>
          </div>
        }
      />

      {actionError ? <ErrorSummary message={actionError} /> : null}

      {count.status === 'COUNTING' ? (
        <BlindCountForm
          key={`${count.id}-${count.version}`}
          count={count}
          canAdjust={canAdjust}
          onChanged={refresh}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {count.status === 'STALE' ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-warn-fg/25 bg-warn-bg p-4 text-warn-fg"
            >
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
                <div className="text-sm">
                  <p className="font-semibold">Count snapshot is stale</p>
                  <p className="text-xs">
                    Stock moved at {count.locationId} after this count started. Start a fresh
                    recount instead of applying outdated variances.
                  </p>
                </div>
              </div>
              {canAdjust ? (
                <Button
                  variant="accent"
                  size="sm"
                  loading={recountMutation.isPending}
                  onClick={() => recountMutation.mutate(count)}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Start recount
                </Button>
              ) : null}
            </div>
          ) : null}

          {count.status === 'PENDING_APPROVAL' && isSelfSubmitted ? (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-warn-fg/25 bg-warn-bg p-4 text-sm text-warn-fg"
            >
              <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <p>
                You submitted this count. Per dual-control policy, a different authorized user must
                approve or reject the nonzero variance.
              </p>
            </div>
          ) : null}

          {count.status === 'REJECTED' && count.rejectionReason ? (
            <div className="rounded-xl border border-danger-fg/25 bg-danger-bg p-4 text-sm text-danger-fg">
              <strong className="font-semibold">Rejection reason:</strong> {count.rejectionReason}
            </div>
          ) : null}

          <div className="card-elevated overflow-hidden rounded-xl border border-line bg-surface">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-subtle">
                  <th className="px-5 py-3.5 text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                    SKU
                  </th>
                  <th className="px-5 py-3.5 text-right text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                    Expected
                  </th>
                  <th className="px-5 py-3.5 text-right text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                    Counted
                  </th>
                  <th className="px-5 py-3.5 text-right text-[11px] font-bold tracking-[0.07em] text-muted uppercase">
                    Variance
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {count.lines.map((line) => {
                  const variance = line.variance ?? null
                  return (
                    <tr key={line.sku}>
                      <td className="px-5 py-3.5">
                        <CodeBadge value={line.sku} />
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-sm text-muted tabular-nums">
                        {line.expectedQuantity !== undefined ? line.expectedQuantity : '—'}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-sm font-medium text-ink tabular-nums">
                        {line.countedQuantity !== null ? line.countedQuantity : '—'}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-sm font-bold tabular-nums">
                        {variance === null ? (
                          <span className="text-muted">—</span>
                        ) : variance > 0 ? (
                          <span className="text-success-fg">+{variance}</span>
                        ) : variance < 0 ? (
                          <span className="text-danger-fg">{variance}</span>
                        ) : (
                          <span className="text-muted">0</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {count.status === 'PENDING_APPROVAL' && canAdjust ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="danger" disabled={isSelfSubmitted} onClick={() => setRejectOpen(true)}>
                <XCircle className="size-4" aria-hidden="true" />
                Reject variances
              </Button>
              <Button disabled={isSelfSubmitted} onClick={() => setApproveOpen(true)}>
                <CheckCircle2 className="size-4" aria-hidden="true" />
                Approve variances
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={approveOpen}
        onClose={() => setApproveOpen(false)}
        title="Approve cycle count variances?"
        description="All nonzero variances will be posted atomically as ADJUSTMENT movements on the ledger."
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setApproveOpen(false)}>
            Cancel
          </Button>
          <Button loading={approveMutation.isPending} onClick={() => approveMutation.mutate(count)}>
            Approve & post
          </Button>
        </div>
      </Modal>

      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title="Reject cycle count variances"
        size="sm"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!rejectReason.trim()) {
              setActionError('Enter a rejection reason.')
              return
            }
            rejectMutation.mutate(count)
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <FormField id="rej-reason" label="Reason" required>
            <textarea
              id="rej-reason"
              rows={3}
              maxLength={200}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Recount required after pallet misplacement"
              className={`${INPUT_CLASSES} min-h-20 resize-y`}
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={rejectMutation.isPending}>
              Reject count
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
