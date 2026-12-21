import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Box, CheckCircle2, Lock, PackageCheck, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  addPackCarton,
  closePackingSession,
  getOutboundOrder,
  listCartonTypes,
  removePackCarton,
  startPackingSession,
} from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

export function PackingStationPage() {
  const { number = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canPack = activeWarehouseId
    ? can(me?.access, PERMISSIONS.OUTBOUND_PACK, activeWarehouseId)
    : false

  const [conflict, setConflict] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectedCartonType, setSelectedCartonType] = useState('')
  const [lineQtyDrafts, setLineQtyDrafts] = useState<Record<number, string>>({})
  const [closeOpen, setCloseOpen] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)

  const orderQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'order', number],
    queryFn: ({ signal }) => getOutboundOrder(activeWarehouseId!, number, signal),
    enabled: Boolean(activeWarehouseId && number),
  })

  const cartonTypesQuery = useQuery({
    queryKey: ['outbound', 'carton-types'],
    queryFn: ({ signal }) => listCartonTypes(signal),
    enabled: Boolean(orderQuery.data?.packingSession),
  })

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
      setActionError(err instanceof ApiError ? err.message : 'Packing operation failed.')
    }
  }

  const startMutation = useMutation({
    mutationFn: () => startPackingSession(activeWarehouseId!, number, orderQuery.data!.version),
    onSuccess: () => {
      setActionError(null)
      push('Packing session started.')
      refresh()
    },
    onError: handleError,
  })

  const addCartonMutation = useMutation({
    mutationFn: (payload: {
      sessionId: string
      version: number
      cartonTypeCode: string
      lines: Array<{ lineNo: number; baseQuantity: number }>
    }) =>
      addPackCarton(activeWarehouseId!, number, payload.sessionId, {
        version: payload.version,
        cartonTypeCode: payload.cartonTypeCode,
        lines: payload.lines,
      }),
    onSuccess: () => {
      setActionError(null)
      setLineQtyDrafts({})
      push('Carton added to packing session.')
      refresh()
    },
    onError: handleError,
  })

  const removeCartonMutation = useMutation({
    mutationFn: ({
      sessionId,
      cartonId,
      version,
    }: {
      sessionId: string
      cartonId: string
      version: number
    }) => removePackCarton(activeWarehouseId!, number, sessionId, cartonId, version),
    onMutate: ({ cartonId }) => setRemovingId(cartonId),
    onSuccess: () => {
      setActionError(null)
      setLineQtyDrafts({})
      push('Carton removed.')
      refresh()
    },
    onError: handleError,
    onSettled: () => setRemovingId(null),
  })

  const closeMutation = useMutation({
    mutationFn: ({ sessionId, version }: { sessionId: string; version: number }) =>
      closePackingSession(activeWarehouseId!, number, sessionId, version),
    onSuccess: () => {
      setCloseOpen(false)
      setActionError(null)
      push('Order packed and ISSUE movements posted.')
      refresh()
    },
    onError: (err) => {
      setCloseOpen(false)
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
        <Link
          to="/app/outbound/orders"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline"
        >
          Back to Outbound orders
        </Link>
      </section>
    )
  }

  const order = orderQuery.data
  const session = order.packingSession
  const pickedLines = order.lines.filter((l) => l.pickedBaseQty > 0)

  const packedByLineNo = new Map<number, number>()
  for (const carton of session?.cartons ?? []) {
    for (const line of carton.lines) {
      packedByLineNo.set(line.lineNo, (packedByLineNo.get(line.lineNo) ?? 0) + line.baseQuantity)
    }
  }

  const allMatched =
    pickedLines.length > 0 &&
    pickedLines.every((l) => (packedByLineNo.get(l.lineNo) ?? 0) === l.pickedBaseQty)

  const activeCartonTypes = (cartonTypesQuery.data?.items ?? []).filter((ct) => ct.isActive)
  const effectiveCartonType =
    selectedCartonType && activeCartonTypes.some((ct) => ct.code === selectedCartonType)
      ? selectedCartonType
      : (activeCartonTypes[0]?.code ?? '')

  function getLineDraft(lineNo: number, remaining: number): string {
    return lineQtyDrafts[lineNo] ?? String(Math.max(0, remaining))
  }

  function handleAddCarton(e: FormEvent) {
    e.preventDefault()
    if (!session || !effectiveCartonType) return

    const lines: Array<{ lineNo: number; baseQuantity: number }> = []
    for (const line of pickedLines) {
      const remaining = line.pickedBaseQty - (packedByLineNo.get(line.lineNo) ?? 0)
      const raw = getLineDraft(line.lineNo, remaining).trim()
      if (raw === '' || raw === '0') continue
      if (!/^\d+$/.test(raw)) {
        setActionError(`Quantity for line #${line.lineNo} must be a whole number.`)
        return
      }
      const qty = Number(raw)
      if (qty > 0) {
        lines.push({ lineNo: line.lineNo, baseQuantity: qty })
      }
    }

    if (lines.length === 0) {
      setActionError('Enter a positive quantity for at least one line to pack in this carton.')
      return
    }

    addCartonMutation.mutate({
      sessionId: session.id,
      version: session.version,
      cartonTypeCode: effectiveCartonType,
      lines,
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <Link
        to={`/app/outbound/orders/${encodeURIComponent(order.number)}`}
        className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to {order.number}
      </Link>

      <PageHeader
        eyebrow={`Packing station · ${order.customerCode}`}
        title={order.number}
        description={
          session
            ? `Packing session ${session.status} · v${session.version} · ${session.cartons.length} carton(s)`
            : 'Verify picked quantities and seal cartons before dispatch.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(order.status)} dot>
              {order.status}
            </Badge>
            {session ? (
              <Button
                variant="accent"
                disabled={!canPack || session.status !== 'OPEN' || !allMatched}
                onClick={() => setCloseOpen(true)}
              >
                <Lock className="size-4" aria-hidden="true" />
                Close & pack order
              </Button>
            ) : null}
          </div>
        }
      />

      {conflict ? <ConflictBanner onReload={refresh} /> : null}
      {actionError ? <ErrorSummary message={actionError} /> : null}

      {session === null ? (
        order.status === 'PICKED' ? (
          <section className="card-elevated flex flex-col items-center gap-4 rounded-xl border border-line bg-surface p-10 text-center">
            <span className="grid size-12 place-items-center rounded-xl bg-terracotta-soft text-terracotta">
              <Box className="size-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-lg font-bold text-ink">Ready to pack</h2>
              <p className="mt-1 max-w-md text-sm text-muted">
                All pick tasks for <span className="font-mono font-semibold">{order.number}</span>{' '}
                are complete. Start a packing session to assign picked units into cartons.
              </p>
            </div>
            <Button
              loading={startMutation.isPending}
              disabled={!canPack}
              onClick={() => startMutation.mutate()}
            >
              Start packing session
            </Button>
          </section>
        ) : (
          <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
            <h2 className="font-display text-lg font-bold text-ink">Order is not ready to pack</h2>
            <p className="mt-1 text-sm text-muted">
              Packing can start once order status reaches{' '}
              <span className="font-mono font-semibold text-ink">PICKED</span> (currently{' '}
              <span className="font-mono font-semibold text-ink">{order.status}</span>).
            </p>
          </section>
        )
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.05fr_0.95fr]">
          {/* Left: Per-line reconciliation */}
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">Picked vs packed</h2>
              <Badge tone={allMatched ? 'success' : 'warn'} dot>
                {allMatched ? 'ALL MATCHED' : 'REMAINING'}
              </Badge>
            </div>
            <ul className="divide-y divide-line">
              {pickedLines.map((line) => {
                const packed = packedByLineNo.get(line.lineNo) ?? 0
                const matched = packed === line.pickedBaseQty
                const over = packed > line.pickedBaseQty
                return (
                  <li key={line.lineNo} className="flex items-center justify-between gap-3 py-3.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {matched ? (
                        <CheckCircle2
                          className="size-4 shrink-0 text-success-fg"
                          aria-label="Matched"
                        />
                      ) : (
                        <span
                          className={`size-2.5 shrink-0 rounded-full ${
                            over ? 'bg-danger-fg' : 'bg-warn-fg'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="font-mono text-xs text-muted">#{line.lineNo}</span>
                      <CodeBadge value={line.sku} />
                    </div>
                    <div className="text-right font-mono text-sm tabular-nums">
                      <span
                        className={
                          matched
                            ? 'font-bold text-success-fg'
                            : over
                              ? 'font-bold text-danger-fg'
                              : 'font-bold text-ink'
                        }
                      >
                        {packed}
                      </span>
                      <span className="text-muted"> / {line.pickedBaseQty}</span>
                    </div>
                  </li>
                )
              })}
            </ul>
            {!allMatched && session.status === 'OPEN' ? (
              <p className="mt-4 rounded-lg border border-terracotta-border bg-terracotta-soft px-3 py-2 text-xs text-terracotta">
                Every picked line&apos;s packed total must exactly match its picked quantity before
                closing.
              </p>
            ) : null}
          </section>

          {/* Right: Add Carton + Cartons List */}
          <div className="flex flex-col gap-5">
            {session.status === 'CLOSED' ? (
              <section className="rounded-xl border border-success-fg/25 bg-success-bg p-5 text-success-fg">
                <div className="flex items-center gap-2">
                  <PackageCheck className="size-5" aria-hidden="true" />
                  <h2 className="font-display text-base font-bold">Packing session closed</h2>
                </div>
                <p className="mt-1 text-sm opacity-90">
                  Stock issue movements were posted atomically. Return to the order to dispatch the
                  shipment.
                </p>
                <Link
                  to={`/app/outbound/orders/${encodeURIComponent(order.number)}`}
                  className="mt-3 inline-flex min-h-9 items-center rounded-lg bg-green px-3.5 text-xs font-semibold text-white no-underline hover:bg-green-dark"
                >
                  Open order to dispatch
                </Link>
              </section>
            ) : (
              <section className="card-elevated rounded-xl border border-line bg-surface p-5">
                <h2 className="mb-3 font-display text-base font-bold text-ink">Add carton</h2>
                {cartonTypesQuery.isLoading ? (
                  <div className="h-24 animate-pulse rounded-lg bg-surface-subtle" />
                ) : activeCartonTypes.length === 0 ? (
                  <p className="text-sm text-muted">
                    No active carton types found.{' '}
                    <Link to="/app/outbound/carton-types" className="font-semibold text-green">
                      Create a carton type
                    </Link>{' '}
                    first.
                  </p>
                ) : (
                  <form onSubmit={handleAddCarton} className="flex flex-col gap-4">
                    <FormField id="carton-type-select" label="Carton type" required>
                      <select
                        id="carton-type-select"
                        value={effectiveCartonType}
                        onChange={(e) => setSelectedCartonType(e.target.value)}
                        className={INPUT_CLASSES}
                      >
                        {activeCartonTypes.map((ct) => (
                          <option key={ct.code} value={ct.code}>
                            {ct.code} — {ct.name}
                          </option>
                        ))}
                      </select>
                    </FormField>

                    <div className="space-y-2.5">
                      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-muted">
                        Line base quantities
                      </p>
                      {pickedLines.map((line) => {
                        const remaining = line.pickedBaseQty - (packedByLineNo.get(line.lineNo) ?? 0)
                        return (
                          <div
                            key={line.lineNo}
                            className="flex items-center justify-between gap-3 rounded-lg border border-line bg-paper px-3 py-2"
                          >
                            <label
                              htmlFor={`pack-line-${line.lineNo}`}
                              className="flex min-w-0 items-center gap-2 text-xs"
                            >
                              <span className="font-mono text-muted">#{line.lineNo}</span>
                              <CodeBadge value={line.sku} />
                              <span className="text-muted">(rem {Math.max(0, remaining)})</span>
                            </label>
                            <input
                              id={`pack-line-${line.lineNo}`}
                              type="number"
                              min={0}
                              step={1}
                              value={getLineDraft(line.lineNo, remaining)}
                              onChange={(e) =>
                                setLineQtyDrafts((prev) => ({
                                  ...prev,
                                  [line.lineNo]: e.target.value,
                                }))
                              }
                              className={`${INPUT_CLASSES} min-h-9 w-24 py-1 font-mono tabular-nums`}
                            />
                          </div>
                        )
                      })}
                    </div>

                    <Button type="submit" loading={addCartonMutation.isPending} disabled={!canPack}>
                      <Plus className="size-4" aria-hidden="true" />
                      Add carton
                    </Button>
                  </form>
                )}
              </section>
            )}

            <section className="card-elevated rounded-xl border border-line bg-surface p-5">
              <h2 className="mb-3 font-display text-base font-bold text-ink">
                Cartons ({session.cartons.length})
              </h2>
              {session.cartons.length === 0 ? (
                <p className="text-sm text-muted">No cartons packed yet.</p>
              ) : (
                <ul className="space-y-2.5">
                  {session.cartons.map((carton, idx) => (
                    <li
                      key={carton.id}
                      className="rounded-lg border border-line bg-paper p-3.5 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-muted">#{idx + 1}</span>
                          <CodeBadge value={carton.cartonTypeCode} />
                          <span className="text-xs text-muted">{carton.cartonTypeName}</span>
                        </div>
                        {session.status === 'OPEN' && canPack ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={removingId === carton.id && removeCartonMutation.isPending}
                            onClick={() =>
                              removeCartonMutation.mutate({
                                sessionId: session.id,
                                cartonId: carton.id,
                                version: session.version,
                              })
                            }
                          >
                            <Trash2 className="size-3.5 text-danger-fg" aria-hidden="true" />
                            Remove
                          </Button>
                        ) : null}
                      </div>
                      <ul className="mt-2 space-y-1 text-xs text-muted">
                        {carton.lines.map((cl) => (
                          <li key={cl.orderLineId} className="flex items-center justify-between">
                            <span className="font-mono">
                              Line #{cl.lineNo} · {cl.sku}
                            </span>
                            <span className="font-mono font-semibold text-ink tabular-nums">
                              {cl.baseQuantity}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      <Modal
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
        title="Close packing session & pack order?"
        description="Closing this packing session posts ISSUE stock movements atomically and transitions the order to PACKED. This cannot be undone."
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCloseOpen(false)}>
            Keep editing
          </Button>
          <Button
            variant="accent"
            loading={closeMutation.isPending}
            onClick={() => {
              if (session) {
                closeMutation.mutate({ sessionId: session.id, version: session.version })
              }
            }}
          >
            Close & post ISSUE
          </Button>
        </div>
      </Modal>
    </div>
  )
}
