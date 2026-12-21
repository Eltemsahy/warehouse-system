import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Pencil, XCircle } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { cancelAsn, getAsn, updateAsn, type AsnLine } from '../../api/endpoints/inbound'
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

export function AsnDetailPage() {
  const { asnNumber = '' } = useParams()
  const { me } = useAuth()
  const { activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INBOUND_MANAGE, activeWarehouseId)
    : false

  const asnQuery = useQuery({
    queryKey: ['inbound', activeWarehouseId, 'asn', asnNumber],
    queryFn: ({ signal }) => getAsn(activeWarehouseId!, asnNumber, signal),
    enabled: Boolean(activeWarehouseId && asnNumber),
  })

  const [editOpen, setEditOpen] = useState(false)
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [etaLocal, setEtaLocal] = useState('')
  const [cancelOpen, setCancelOpen] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  function refresh() {
    setConflict(false)
    queryClient.invalidateQueries({ queryKey: ['inbound', activeWarehouseId] })
    void asnQuery.refetch()
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateAsn(activeWarehouseId!, asnNumber, {
        version: asnQuery.data!.version,
        carrier: carrier.trim() || null,
        tracking: tracking.trim() || null,
        eta: etaLocal ? new Date(etaLocal).toISOString() : null,
      }),
    onSuccess: () => {
      push('ASN updated.')
      setEditOpen(false)
      refresh()
    },
    onError: (err) => {
      setEditOpen(false)
      if (err instanceof ApiError && err.isConflict) setConflict(true)
      else setErrorMessage(err instanceof ApiError ? err.message : 'Could not update ASN.')
    },
  })

  const cancelMutation = useMutation({
    mutationFn: () => cancelAsn(activeWarehouseId!, asnNumber, asnQuery.data!.version),
    onSuccess: () => {
      push('ASN cancelled.')
      setCancelOpen(false)
      refresh()
    },
    onError: (err) => {
      setCancelOpen(false)
      if (err instanceof ApiError && err.isConflict) setConflict(true)
      else setErrorMessage(err instanceof ApiError ? err.message : 'Could not cancel ASN.')
    },
  })

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  if (asnQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-line bg-surface" />
  }

  if (asnQuery.isError || !asnQuery.data) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">ASN not found</h1>
        <Link to="/app/inbound/asns" className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline">
          Back to ASNs
        </Link>
      </section>
    )
  }

  const asn = asnQuery.data
  const editable = canManage && asn.status === 'ANNOUNCED'

  const columns: ColumnDef<AsnLine>[] = [
    { key: 'lineNo', header: '#', render: (l) => <span className="font-mono text-xs text-muted">{l.lineNo}</span> },
    { key: 'orderLineNo', header: 'Order line', render: (l) => <span className="font-mono text-xs text-muted">#{l.orderLineNo}</span> },
    { key: 'sku', header: 'SKU', render: (l) => <CodeBadge value={l.sku} /> },
    { key: 'uom', header: 'UoM', render: (l) => <span className="font-mono text-xs">{l.uom}</span> },
    { key: 'qty', header: 'Qty', align: 'right', render: (l) => <span className="font-mono text-sm tabular-nums">{l.qty}</span> },
    { key: 'qtyBase', header: 'Base qty', align: 'right', render: (l) => <span className="font-mono text-sm font-semibold tabular-nums">{l.qtyBase}</span> },
    { key: 'lot', header: 'Lot', render: (l) => l.lotCode ? <CodeBadge value={l.lotCode} /> : <span className="text-xs text-muted">—</span> },
    { key: 'expiry', header: 'Expiry', render: (l) => <span className="font-mono text-xs text-muted">{l.expiryDate ?? '—'}</span> },
  ]

  return (
    <div className="flex flex-col gap-6">
      <Link to="/app/inbound/asns" className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to ASNs
      </Link>

      <PageHeader
        eyebrow="Inbound · Advance Ship Notice"
        title={asn.number}
        description={`Order ${asn.orderNumber} · ${asn.carrier ?? 'No carrier'}${asn.tracking ? ` · ${asn.tracking}` : ''}${asn.eta ? ` · ETA ${new Date(asn.eta).toLocaleString()}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/app/inbound/orders/${asn.orderNumber}`}
              className="inline-flex min-h-9 items-center rounded-lg border border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink no-underline hover:border-green hover:text-green"
            >
              {asn.orderNumber}
            </Link>
            <Badge tone={statusTone(asn.status)} dot>{asn.status}</Badge>
            <span className="font-mono text-xs text-muted tabular-nums">v{asn.version}</span>
            {editable ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setCarrier(asn.carrier ?? '')
                    setTracking(asn.tracking ?? '')
                    setEtaLocal(asn.eta ? new Date(asn.eta).toISOString().slice(0, 16) : '')
                    setEditOpen(true)
                  }}
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                  Edit
                </Button>
                <Button size="sm" variant="danger" onClick={() => setCancelOpen(true)}>
                  <XCircle className="size-3.5" aria-hidden="true" />
                  Cancel ASN
                </Button>
              </>
            ) : null}
          </div>
        }
      />

      {conflict ? <ConflictBanner onReload={refresh} /> : null}
      {errorMessage ? <ErrorSummary message={errorMessage} /> : null}

      <DataTable caption="ASN lines" columns={columns} rows={asn.lines} rowKey={(l) => String(l.lineNo)} />

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit ASN details" size="sm">
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            updateMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          <FormField id="asne-carrier" label="Carrier">
            <input id="asne-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} className={INPUT_CLASSES} />
          </FormField>
          <FormField id="asne-tracking" label="Tracking">
            <input id="asne-tracking" value={tracking} onChange={(e) => setTracking(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="asne-eta" label="ETA">
            <input id="asne-eta" type="datetime-local" value={etaLocal} onChange={(e) => setEtaLocal(e.target.value)} className={INPUT_CLASSES} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button type="submit" loading={updateMutation.isPending}>Save changes</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel ASN?"
        description="If this is the last live ASN on the order, the order returns to EXPECTED status."
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep ASN</Button>
          <Button variant="danger" loading={cancelMutation.isPending} onClick={() => cancelMutation.mutate()}>
            Cancel ASN
          </Button>
        </div>
      </Modal>
    </div>
  )
}
