import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Pencil, Plus, Trash2, Truck, XCircle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  addInboundOrderLine,
  cancelInboundOrder,
  createAsn,
  getInboundOrder,
  listAsns,
  removeInboundOrderLine,
  updateInboundOrder,
  updateInboundOrderLine,
  type InboundOrderLine,
} from '../../api/endpoints/inbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { Drawer } from '../../components/ui/Drawer'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

export function InboundOrderDetailPage() {
  const { number = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INBOUND_MANAGE, activeWarehouseId)
    : false

  const orderQuery = useQuery({
    queryKey: ['inbound', activeWarehouseId, 'order', number],
    queryFn: ({ signal }) => getInboundOrder(activeWarehouseId!, number, signal),
    enabled: Boolean(activeWarehouseId && number),
  })
  const asnsQuery = useQuery({
    queryKey: ['inbound', activeWarehouseId, 'asns', { orderNumber: number }],
    queryFn: ({ signal }) => listAsns(activeWarehouseId!, { orderNumber: number, limit: 50 }, signal),
    enabled: Boolean(activeWarehouseId && number),
  })

  const [conflict, setConflict] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Header edit modal
  const [headerOpen, setHeaderOpen] = useState(false)
  const [expectedDate, setExpectedDate] = useState('')
  const [externalRef, setExternalRef] = useState('')

  // Line modal
  const [lineModalOpen, setLineModalOpen] = useState(false)
  const [editingLine, setEditingLine] = useState<InboundOrderLine | null>(null)
  const [lineSku, setLineSku] = useState('')
  const [lineUom, setLineUom] = useState('')
  const [lineQty, setLineQty] = useState('1')
  const [removingLine, setRemovingLine] = useState<InboundOrderLine | null>(null)

  // Cancel modal
  const [cancelOpen, setCancelOpen] = useState(false)

  // ASN drawer
  const [asnOpen, setAsnOpen] = useState(false)
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [etaLocal, setEtaLocal] = useState('')
  const [asnLines, setAsnLines] = useState<Record<number, { checked: boolean; qty: string; lotCode: string; expiryDate: string }>>({})
  const [asnError, setAsnError] = useState<string | null>(null)

  function refresh() {
    setConflict(false)
    queryClient.invalidateQueries({ queryKey: ['inbound', activeWarehouseId] })
    void orderQuery.refetch()
    void asnsQuery.refetch()
  }

  function handleMutationError(err: unknown) {
    if (err instanceof ApiError && err.isConflict) {
      setConflict(true)
      setActionError(null)
    } else {
      setActionError(err instanceof ApiError ? err.message : 'Operation failed.')
    }
  }

  const updateHeaderMutation = useMutation({
    mutationFn: () =>
      updateInboundOrder(activeWarehouseId!, number, {
        version: orderQuery.data!.version,
        expectedDate: expectedDate || null,
        externalRef: externalRef.trim() || null,
      }),
    onSuccess: () => {
      push('Order header updated.')
      setHeaderOpen(false)
      refresh()
    },
    onError: (err) => {
      setHeaderOpen(false)
      handleMutationError(err)
    },
  })

  const cancelMutation = useMutation({
    mutationFn: () => cancelInboundOrder(activeWarehouseId!, number, orderQuery.data!.version),
    onSuccess: () => {
      push('Inbound order cancelled.')
      setCancelOpen(false)
      refresh()
    },
    onError: (err) => {
      setCancelOpen(false)
      handleMutationError(err)
    },
  })

  const saveLineMutation = useMutation({
    mutationFn: () => {
      const order = orderQuery.data!
      if (!editingLine) {
        return addInboundOrderLine(activeWarehouseId!, number, {
          version: order.version,
          sku: lineSku.trim(),
          ...(lineUom.trim() ? { uom: lineUom.trim() } : {}),
          expectedQty: Number.parseInt(lineQty, 10),
        })
      }
      return updateInboundOrderLine(activeWarehouseId!, number, editingLine.lineNo, {
        version: order.version,
        ...(lineUom.trim() ? { uom: lineUom.trim() } : {}),
        expectedQty: Number.parseInt(lineQty, 10),
      })
    },
    onSuccess: () => {
      push(editingLine ? 'Line updated.' : 'Line added.')
      setLineModalOpen(false)
      refresh()
    },
    onError: (err) => {
      setLineModalOpen(false)
      handleMutationError(err)
    },
  })

  const removeLineMutation = useMutation({
    mutationFn: (lineNo: number) =>
      removeInboundOrderLine(activeWarehouseId!, number, lineNo, orderQuery.data!.version),
    onSuccess: () => {
      push('Line removed.')
      setRemovingLine(null)
      refresh()
    },
    onError: (err) => {
      setRemovingLine(null)
      handleMutationError(err)
    },
  })

  const announceAsnMutation = useMutation({
    mutationFn: () => {
      const lines = Object.entries(asnLines)
        .filter(([, v]) => v.checked)
        .map(([lineNo, v]) => ({
          orderLineNo: Number(lineNo),
          qty: Number.parseInt(v.qty, 10),
          lotCode: v.lotCode.trim() || null,
          expiryDate: v.expiryDate || null,
        }))
      return createAsn(activeWarehouseId!, number, {
        carrier: carrier.trim() || null,
        tracking: tracking.trim() || null,
        eta: etaLocal ? new Date(etaLocal).toISOString() : null,
        lines,
      })
    },
    onSuccess: (created) => {
      push(`Announced ASN ${created.number}.`)
      setAsnOpen(false)
      refresh()
      navigate(`/app/inbound/asns/${created.number}`)
    },
    onError: (err) => setAsnError(err instanceof ApiError ? err.message : 'Could not announce ASN.'),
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
        <h1 className="font-display text-lg font-bold text-ink">Inbound order not found</h1>
        <Link to="/app/inbound/orders" className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline">
          Back to Inbound orders
        </Link>
      </section>
    )
  }

  const order = orderQuery.data
  const linesEditable = canManage && order.status === 'EXPECTED'
  const headerEditable =
    canManage && (order.status === 'EXPECTED' || order.status === 'ARRIVING' || order.status === 'RECEIVING')
  const cancellable = canManage && (order.status === 'EXPECTED' || order.status === 'ARRIVING')

  function openAsnDrawer() {
    const initial: typeof asnLines = {}
    for (const line of order.lines) {
      initial[line.lineNo] = {
        checked: true,
        qty: String(line.expectedQty),
        lotCode: '',
        expiryDate: '',
      }
    }
    setCarrier('')
    setTracking('')
    setEtaLocal('')
    setAsnLines(initial)
    setAsnError(null)
    setAsnOpen(true)
  }

  const lineColumns: ColumnDef<InboundOrderLine>[] = [
    { key: 'lineNo', header: '#', render: (l) => <span className="font-mono text-xs text-muted tabular-nums">{l.lineNo}</span> },
    { key: 'sku', header: 'SKU', render: (l) => <CodeBadge value={l.sku} /> },
    { key: 'uom', header: 'UoM', render: (l) => <span className="font-mono text-xs font-medium">{l.uom}</span> },
    { key: 'expectedQty', header: 'Expected qty', align: 'right', render: (l) => <span className="font-mono text-sm tabular-nums">{l.expectedQty}</span> },
    { key: 'expectedBaseQty', header: 'Base qty', align: 'right', render: (l) => <span className="font-mono text-sm font-semibold tabular-nums">{l.expectedBaseQty}</span> },
    { key: 'status', header: 'Status', render: (l) => <Badge tone={statusTone(l.status)}>{l.status}</Badge> },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (l) =>
        linesEditable ? (
          <div className="flex justify-end gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditingLine(l)
                setLineSku(l.sku)
                setLineUom(l.uom)
                setLineQty(String(l.expectedQty))
                setLineModalOpen(true)
              }}
              aria-label={`Edit line ${l.lineNo}`}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => setRemovingLine(l)}
              aria-label={`Remove line ${l.lineNo}`}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <Link to="/app/inbound/orders" className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Inbound orders
      </Link>

      <PageHeader
        eyebrow={`Inbound · ${order.type}`}
        title={order.number}
        description={`Supplier: ${order.supplierCode ?? 'Internal transfer'} · Expected: ${order.expectedDate ?? 'Unscheduled'}${order.externalRef ? ` · Ref: ${order.externalRef}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(order.status)} dot>{order.status}</Badge>
            <span className="font-mono text-xs text-muted tabular-nums">v{order.version}</span>
            {headerEditable ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setExpectedDate(order.expectedDate ?? '')
                  setExternalRef(order.externalRef ?? '')
                  setHeaderOpen(true)
                }}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
                Edit header
              </Button>
            ) : null}
            {headerEditable ? (
              <Button variant="accent" size="sm" onClick={openAsnDrawer}>
                <Truck className="size-3.5" aria-hidden="true" />
                Announce ASN
              </Button>
            ) : null}
            {cancellable ? (
              <Button variant="danger" size="sm" onClick={() => setCancelOpen(true)}>
                <XCircle className="size-3.5" aria-hidden="true" />
                Cancel
              </Button>
            ) : null}
          </div>
        }
      />

      {conflict ? <ConflictBanner onReload={refresh} /> : null}
      {actionError ? <ErrorSummary message={actionError} /> : null}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-base font-bold text-ink">Order lines ({order.lines.length})</h2>
          {linesEditable ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditingLine(null)
                setLineSku('')
                setLineUom('')
                setLineQty('10')
                setLineModalOpen(true)
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add line
            </Button>
          ) : null}
        </div>
        <DataTable caption="Inbound order lines" columns={lineColumns} rows={order.lines} rowKey={(l) => String(l.lineNo)} />
      </section>

      <section>
        <h2 className="mb-3 font-display text-base font-bold text-ink">Advance Ship Notices (ASNs)</h2>
        {(asnsQuery.data?.items ?? []).length === 0 ? (
          <div className="card-elevated rounded-xl border border-line bg-surface p-6 text-sm text-muted">
            No ASNs announced against this order yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(asnsQuery.data?.items ?? []).map((asn) => (
              <Link
                key={asn.number}
                to={`/app/inbound/asns/${asn.number}`}
                className="card-elevated flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 no-underline transition-colors hover:border-green"
              >
                <div className="flex items-center justify-between gap-2">
                  <CodeBadge value={asn.number} />
                  <Badge tone={statusTone(asn.status)} dot>{asn.status}</Badge>
                </div>
                <p className="text-xs text-muted">
                  {asn.carrier ?? 'No carrier'} {asn.tracking ? `· ${asn.tracking}` : ''}
                </p>
              </Link>
            ))}
          </div>
        )}
      </section>

      <Modal open={headerOpen} onClose={() => setHeaderOpen(false)} title="Edit inbound order header" size="sm">
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            updateHeaderMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          <FormField id="ibh-date" label="Expected date">
            <input id="ibh-date" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} className={INPUT_CLASSES} />
          </FormField>
          <FormField id="ibh-ref" label="External reference">
            <input id="ibh-ref" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setHeaderOpen(false)}>Cancel</Button>
            <Button type="submit" loading={updateHeaderMutation.isPending}>Save header</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={lineModalOpen}
        onClose={() => setLineModalOpen(false)}
        title={editingLine ? `Edit line #${editingLine.lineNo}` : 'Add order line'}
        size="sm"
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            saveLineMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          <FormField id="iblm-sku" label="SKU" required>
            <input id="iblm-sku" value={lineSku} disabled={Boolean(editingLine)} onChange={(e) => setLineSku(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="iblm-uom" label="UoM">
              <input id="iblm-uom" value={lineUom} onChange={(e) => setLineUom(e.target.value)} placeholder="base" className={`${INPUT_CLASSES} font-mono`} />
            </FormField>
            <FormField id="iblm-qty" label="Expected qty" required>
              <input id="iblm-qty" type="number" min="1" step="1" value={lineQty} onChange={(e) => setLineQty(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
            </FormField>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setLineModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saveLineMutation.isPending}>Save line</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(removingLine)} onClose={() => setRemovingLine(null)} title={`Remove line #${removingLine?.lineNo}?`} size="sm">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRemovingLine(null)}>Cancel</Button>
          <Button variant="danger" loading={removeLineMutation.isPending} onClick={() => removingLine && removeLineMutation.mutate(removingLine.lineNo)}>
            Remove line
          </Button>
        </div>
      </Modal>

      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel inbound order?" description="Cancelling this order also cancels all open lines." size="sm">
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep order</Button>
          <Button variant="danger" loading={cancelMutation.isPending} onClick={() => cancelMutation.mutate()}>
            Cancel order
          </Button>
        </div>
      </Modal>

      <Drawer open={asnOpen} onClose={() => setAsnOpen(false)} title="Announce ASN" description={`Announcing a shipment moves ${order.number} to ARRIVING.`}>
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            const chosen = Object.values(asnLines).filter((v) => v.checked)
            if (chosen.length === 0) {
              setAsnError('Select at least one order line.')
              return
            }
            setAsnError(null)
            announceAsnMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          <ErrorSummary message={asnError} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField id="asn-carrier" label="Carrier">
              <input id="asn-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="DHL Freight" className={INPUT_CLASSES} />
            </FormField>
            <FormField id="asn-tracking" label="Tracking number">
              <input id="asn-tracking" value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="TRK-1001" className={`${INPUT_CLASSES} font-mono`} />
            </FormField>
          </div>
          <FormField id="asn-eta" label="Estimated arrival (ETA)">
            <input id="asn-eta" type="datetime-local" value={etaLocal} onChange={(e) => setEtaLocal(e.target.value)} className={INPUT_CLASSES} />
          </FormField>

          <fieldset className="space-y-2 rounded-xl border border-line p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Shipped lines</legend>
            {order.lines.map((line) => {
              const draft = asnLines[line.lineNo] ?? { checked: false, qty: String(line.expectedQty), lotCode: '', expiryDate: '' }
              return (
                <div key={line.lineNo} className="rounded-lg border border-line bg-paper p-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={draft.checked}
                      onChange={(e) =>
                        setAsnLines((prev) => ({
                          ...prev,
                          [line.lineNo]: { ...draft, checked: e.target.checked },
                        }))
                      }
                      className="size-4 accent-green"
                    />
                    #{line.lineNo} · <span className="font-mono">{line.sku}</span> ({line.uom})
                  </label>
                  {draft.checked ? (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      <FormField id={`asnl-q-${line.lineNo}`} label="Qty">
                        <input
                          id={`asnl-q-${line.lineNo}`}
                          type="number"
                          min="1"
                          step="1"
                          value={draft.qty}
                          onChange={(e) =>
                            setAsnLines((prev) => ({ ...prev, [line.lineNo]: { ...draft, qty: e.target.value } }))
                          }
                          className={`${INPUT_CLASSES} font-mono tabular-nums`}
                        />
                      </FormField>
                      <FormField id={`asnl-lot-${line.lineNo}`} label="Lot">
                        <input
                          id={`asnl-lot-${line.lineNo}`}
                          value={draft.lotCode}
                          onChange={(e) =>
                            setAsnLines((prev) => ({ ...prev, [line.lineNo]: { ...draft, lotCode: e.target.value } }))
                          }
                          className={`${INPUT_CLASSES} font-mono`}
                        />
                      </FormField>
                      <FormField id={`asnl-exp-${line.lineNo}`} label="Expiry">
                        <input
                          id={`asnl-exp-${line.lineNo}`}
                          type="date"
                          value={draft.expiryDate}
                          onChange={(e) =>
                            setAsnLines((prev) => ({ ...prev, [line.lineNo]: { ...draft, expiryDate: e.target.value } }))
                          }
                          className={INPUT_CLASSES}
                        />
                      </FormField>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </fieldset>

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setAsnOpen(false)}>Cancel</Button>
            <Button type="submit" variant="accent" loading={announceAsnMutation.isPending}>
              Announce ASN
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
