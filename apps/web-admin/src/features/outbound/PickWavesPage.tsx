import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Layers, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  createPickWave,
  listOutboundOrders,
  listPickWaves,
  type PickWave,
} from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

const PAGE_LIMIT = 25

export function PickWavesPage() {
  const { me } = useAuth()
  const { activeWarehouseId, activeWarehouse } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.OUTBOUND_MANAGE, activeWarehouseId)
    : false

  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([undefined])
  const after = cursorStack[cursorStack.length - 1]

  const [releaseOpen, setReleaseOpen] = useState(false)
  const [selectedOrders, setSelectedOrders] = useState<string[]>([])
  const [modalError, setModalError] = useState<string | null>(null)

  const wavesQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'waves', after ?? null],
    queryFn: ({ signal }) => listPickWaves(activeWarehouseId!, { after, limit: PAGE_LIMIT }, signal),
    enabled: Boolean(activeWarehouseId),
  })

  const allocatedOrdersQuery = useQuery({
    queryKey: ['outbound', activeWarehouseId, 'orders', 'ALLOCATED', 'wave-picker'],
    queryFn: ({ signal }) =>
      listOutboundOrders(activeWarehouseId!, { status: 'ALLOCATED', limit: 100 }, signal),
    enabled: Boolean(activeWarehouseId && releaseOpen),
  })

  const releaseMutation = useMutation({
    mutationFn: () => createPickWave(activeWarehouseId!, selectedOrders),
    onSuccess: (wave) => {
      setReleaseOpen(false)
      setSelectedOrders([])
      setModalError(null)
      queryClient.invalidateQueries({ queryKey: ['outbound', activeWarehouseId] })
      push(`Pick wave ${wave.number} released.`)
      navigate(`/app/outbound/waves/${encodeURIComponent(wave.number)}`)
    },
    onError: (err) => {
      setModalError(err instanceof ApiError ? err.message : 'Failed to release pick wave.')
    },
  })

  function openReleaseModal() {
    setSelectedOrders([])
    setModalError(null)
    setReleaseOpen(true)
  }

  function toggleOrder(orderNumber: string) {
    setSelectedOrders((prev) =>
      prev.includes(orderNumber) ? prev.filter((n) => n !== orderNumber) : [...prev, orderNumber],
    )
  }

  function handleReleaseSubmit(e: FormEvent) {
    e.preventDefault()
    if (selectedOrders.length === 0) return
    releaseMutation.mutate()
  }

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
      </section>
    )
  }

  const waves = wavesQuery.data?.items ?? []
  const nextAfter = wavesQuery.data?.nextAfter ?? null
  const allocatedOrders = allocatedOrdersQuery.data?.items ?? []
  const allSelected =
    allocatedOrders.length > 0 && allocatedOrders.every((o) => selectedOrders.includes(o.number))

  const columns: ColumnDef<PickWave>[] = [
    {
      key: 'number',
      header: 'Wave',
      render: (w) => (
        <Link
          to={`/app/outbound/waves/${encodeURIComponent(w.number)}`}
          className="no-underline hover:opacity-80"
        >
          <CodeBadge value={w.number} />
        </Link>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (w) => (
        <Badge tone={statusTone(w.status)} dot>
          {w.status}
        </Badge>
      ),
    },
    {
      key: 'createdAt',
      header: 'Released',
      render: (w) => (
        <span className="font-mono text-xs text-muted tabular-nums">
          {new Date(w.createdAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      align: 'right',
      render: (w) => (
        <Link
          to={`/app/outbound/waves/${encodeURIComponent(w.number)}`}
          className="text-xs font-semibold text-green no-underline hover:underline"
        >
          Open pick list
        </Link>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={`Outbound · ${activeWarehouse?.code ?? ''}`}
        title="Pick waves"
        description="Group allocated orders into location-sorted pick lists for warehouse floor execution."
        actions={
          canManage ? (
            <Button onClick={openReleaseModal}>
              <Plus className="size-4" aria-hidden="true" />
              Release wave
            </Button>
          ) : null
        }
      />

      {wavesQuery.isError ? (
        <ErrorSummary
          message={
            wavesQuery.error instanceof ApiError
              ? wavesQuery.error.message
              : 'Failed to load pick waves.'
          }
        />
      ) : null}

      <DataTable
        caption="Pick waves"
        columns={columns}
        rows={waves}
        rowKey={(w) => w.id}
        loading={wavesQuery.isLoading}
        emptyTitle="No pick waves yet"
        emptyDescription="Allocate one or more outbound orders, then release them as a pick wave."
        emptyAction={
          canManage ? (
            <Button variant="secondary" onClick={openReleaseModal}>
              <Layers className="size-4" aria-hidden="true" />
              Release first wave
            </Button>
          ) : undefined
        }
      />

      {(cursorStack.length > 1 || nextAfter) && (
        <div className="flex items-center justify-between">
          <Button
            variant="secondary"
            size="sm"
            disabled={cursorStack.length <= 1}
            onClick={() => setCursorStack((prev) => prev.slice(0, -1))}
          >
            Previous
          </Button>
          <span className="font-mono text-xs text-muted">Page {cursorStack.length}</span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!nextAfter}
            onClick={() => {
              if (nextAfter) setCursorStack((prev) => [...prev, nextAfter])
            }}
          >
            Next
          </Button>
        </div>
      )}

      <Modal
        open={releaseOpen}
        onClose={() => setReleaseOpen(false)}
        title="Release pick wave"
        description="Select one or more ALLOCATED orders to release together."
        size="lg"
      >
        <form onSubmit={handleReleaseSubmit} className="flex flex-col gap-4">
          {modalError ? <ErrorSummary message={modalError} /> : null}

          {allocatedOrdersQuery.isLoading ? (
            <div className="h-32 animate-pulse rounded-lg border border-line bg-surface-subtle" />
          ) : allocatedOrdersQuery.isError ? (
            <ErrorSummary
              message={
                allocatedOrdersQuery.error instanceof ApiError
                  ? allocatedOrdersQuery.error.message
                  : 'Failed to load allocated orders.'
              }
            />
          ) : allocatedOrders.length === 0 ? (
            <div className="rounded-lg border border-line bg-paper p-6 text-center text-sm text-muted">
              No <span className="font-mono font-semibold text-ink">ALLOCATED</span> orders are
              available to release. Allocate an outbound order first.
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-line">
              <div className="flex items-center justify-between border-b border-line bg-surface-subtle px-4 py-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() =>
                      setSelectedOrders(allSelected ? [] : allocatedOrders.map((o) => o.number))
                    }
                    className="size-4 accent-green"
                  />
                  Select all ({allocatedOrders.length})
                </label>
                <span className="font-mono text-xs text-muted tabular-nums">
                  {selectedOrders.length} selected
                </span>
              </div>
              <ul className="max-h-64 divide-y divide-line overflow-y-auto bg-surface">
                {allocatedOrders.map((order) => {
                  const checked = selectedOrders.includes(order.number)
                  return (
                    <li key={order.number}>
                      <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-paper">
                        <span className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOrder(order.number)}
                            className="size-4 accent-green"
                          />
                          <CodeBadge value={order.number} />
                          <span className="text-xs text-muted">{order.customerCode}</span>
                        </span>
                        <span className="font-mono text-xs text-muted tabular-nums">
                          {order.requiredShipDate ?? 'Unscheduled'}
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setReleaseOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={releaseMutation.isPending}
              disabled={selectedOrders.length === 0}
            >
              Release wave ({selectedOrders.length})
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
