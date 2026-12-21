import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CheckCircle2, Pencil, Play, Plus, XCircle } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { listItems } from '../../api/endpoints/catalog'
import {
  cancelReplenishmentTask,
  completeReplenishmentTask,
  createReplenishmentRule,
  evaluateReplenishmentRules,
  listReplenishmentRules,
  listReplenishmentTasks,
  REPLENISHMENT_TASK_STATUSES,
  updateReplenishmentRule,
  type EvaluateReplenishmentResult,
  type ReplenishmentRule,
  type ReplenishmentTask,
  type ReplenishmentTaskStatus,
} from '../../api/endpoints/inventory'
import { listLocations } from '../../api/endpoints/locations'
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

export function ReplenishmentPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canAdjust = activeWarehouseId
    ? can(me?.access, PERMISSIONS.INVENTORY_ADJUST, activeWarehouseId)
    : false
  const canReadCatalog = can(me?.access, PERMISSIONS.CATALOG_READ)
  const canReadLocations = can(me?.access, PERMISSIONS.LOCATIONS_READ)

  const [tab, setTab] = useState<'rules' | 'tasks'>('rules')
  const [taskStatusFilter, setTaskStatusFilter] = useState<'ALL' | ReplenishmentTaskStatus>('ALL')
  const [evalResult, setEvalResult] = useState<EvaluateReplenishmentResult | null>(null)
  const [taskError, setTaskError] = useState<string | null>(null)

  // Rule drawer state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<ReplenishmentRule | null>(null)
  const [sku, setSku] = useState('')
  const [destLoc, setDestLoc] = useState('')
  const [minQty, setMinQty] = useState('10')
  const [maxQty, setMaxQty] = useState('50')
  const [isActive, setIsActive] = useState(true)
  const [ruleError, setRuleError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)

  // Task confirm modals
  const [completing, setCompleting] = useState<ReplenishmentTask | null>(null)
  const [cancelling, setCancelling] = useState<ReplenishmentTask | null>(null)

  const rulesQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'replenishment-rules'],
    queryFn: ({ signal }) => listReplenishmentRules(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })
  const tasksQuery = useQuery({
    queryKey: ['inventory', activeWarehouseId, 'replenishment-tasks'],
    queryFn: ({ signal }) => listReplenishmentTasks(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })
  const itemsQuery = useQuery({
    queryKey: ['catalog', 'items', 'suggestions'],
    queryFn: ({ signal }) => listItems({ limit: 200 }, signal),
    enabled: canReadCatalog,
    staleTime: 60_000,
  })
  const locationsQuery = useQuery({
    queryKey: ['locations', activeWarehouseId, 'suggestions'],
    queryFn: ({ signal }) => listLocations(activeWarehouseId!, { limit: 200 }, signal),
    enabled: canReadLocations && Boolean(activeWarehouseId),
    staleTime: 60_000,
  })

  const pickableLocations = useMemo(
    () =>
      (locationsQuery.data?.items ?? []).filter(
        (l) => l.isActive && l.status === 'AVAILABLE' && l.isPickable && l.isStorable,
      ),
    [locationsQuery.data],
  )

  const ruleMap = useMemo(() => {
    const map = new Map<string, ReplenishmentRule>()
    for (const r of rulesQuery.data ?? []) map.set(r.id, r)
    return map
  }, [rulesQuery.data])

  const filteredTasks = useMemo(() => {
    const all = tasksQuery.data ?? []
    return taskStatusFilter === 'ALL' ? all : all.filter((t) => t.status === taskStatusFilter)
  }, [tasksQuery.data, taskStatusFilter])

  function openCreateRule() {
    setEditing(null)
    setSku('')
    setDestLoc('')
    setMinQty('10')
    setMaxQty('50')
    setIsActive(true)
    setRuleError(null)
    setConflict(false)
    setDrawerOpen(true)
  }

  function openEditRule(r: ReplenishmentRule) {
    setEditing(r)
    setSku(r.sku)
    setDestLoc(r.destinationLocationId)
    setMinQty(String(r.minimumQuantity))
    setMaxQty(String(r.maximumQuantity))
    setIsActive(r.isActive)
    setRuleError(null)
    setConflict(false)
    setDrawerOpen(true)
  }

  async function reloadRule() {
    if (!editing || !activeWarehouseId) return
    const fresh = await queryClient.fetchQuery({
      queryKey: ['inventory', activeWarehouseId, 'replenishment-rules'],
      queryFn: ({ signal }) => listReplenishmentRules(activeWarehouseId, signal),
      staleTime: 0,
    })
    const latest = fresh.find((r) => r.id === editing.id)
    if (latest) {
      openEditRule(latest)
      push('Reloaded latest replenishment rule.', 'info')
    }
  }

  const saveRuleMutation = useMutation({
    mutationFn: () => {
      const minimumQuantity = Number.parseInt(minQty, 10)
      const maximumQuantity = Number.parseInt(maxQty, 10)
      if (!editing) {
        return createReplenishmentRule(activeWarehouseId!, {
          sku: sku.trim(),
          destinationLocationId: destLoc.trim(),
          minimumQuantity,
          maximumQuantity,
        })
      }
      // Strict PATCH requires all 4 fields.
      return updateReplenishmentRule(activeWarehouseId!, editing.id, {
        version: editing.version,
        minimumQuantity,
        maximumQuantity,
        isActive,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'replenishment-rules'] })
      push(editing ? 'Replenishment rule updated.' : 'Replenishment rule created.')
      setDrawerOpen(false)
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict && editing) {
        setConflict(true)
        setRuleError(null)
      } else {
        setRuleError(err instanceof ApiError ? err.message : 'Could not save rule.')
      }
    },
  })

  const evaluateMutation = useMutation({
    mutationFn: () => evaluateReplenishmentRules(activeWarehouseId!),
    onSuccess: (res) => {
      setEvalResult(res)
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'replenishment-tasks'] })
      push(
        `Evaluation complete: ${res.created.length} task${res.created.length === 1 ? '' : 's'} created.`,
      )
      if (res.created.length > 0) setTab('tasks')
    },
    onError: (err) =>
      push(err instanceof ApiError ? err.message : 'Could not evaluate rules.', 'error'),
  })

  const completeMutation = useMutation({
    mutationFn: (t: ReplenishmentTask) => completeReplenishmentTask(t.warehouseId, t.id, t.version),
    onSuccess: () => {
      setCompleting(null)
      setTaskError(null)
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId] })
      push('Replenishment task completed and stock transferred.')
    },
    onError: (err) => {
      setCompleting(null)
      setTaskError(
        err instanceof ApiError
          ? err.message
          : 'Could not complete task. Cancel and re-evaluate if destination stock changed.',
      )
    },
  })

  const cancelMutation = useMutation({
    mutationFn: (t: ReplenishmentTask) => cancelReplenishmentTask(t.warehouseId, t.id, t.version),
    onSuccess: () => {
      setCancelling(null)
      setTaskError(null)
      queryClient.invalidateQueries({ queryKey: ['inventory', activeWarehouseId, 'replenishment-tasks'] })
      push('Task cancelled and source reservation released.')
    },
    onError: (err) => {
      setCancelling(null)
      setTaskError(err instanceof ApiError ? err.message : 'Could not cancel task.')
    },
  })

  function submitRule(e: FormEvent) {
    e.preventDefault()
    const min = Number(minQty)
    const max = Number(maxQty)
    if (!editing && (!sku.trim() || !destLoc.trim())) {
      setRuleError('SKU and destination location are required.')
      return
    }
    if (!Number.isInteger(min) || min < 0 || !Number.isInteger(max) || max <= min) {
      setRuleError('Minimum must be >= 0 and strictly lower than maximum.')
      return
    }
    setRuleError(null)
    setConflict(false)
    saveRuleMutation.mutate()
  }

  if (!activeWarehouseId) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
        <Link
          to="/app/locations/warehouses"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
        >
          Go to Warehouses
        </Link>
      </section>
    )
  }

  const ruleColumns: ColumnDef<ReplenishmentRule>[] = [
    { key: 'sku', header: 'SKU', render: (r) => <CodeBadge value={r.sku} /> },
    {
      key: 'dest',
      header: 'Destination (pickable)',
      render: (r) => <CodeBadge value={r.destinationLocationId} />,
    },
    {
      key: 'min',
      header: 'Min qty',
      align: 'right',
      render: (r) => <span className="font-mono text-sm tabular-nums">{r.minimumQuantity}</span>,
    },
    {
      key: 'max',
      header: 'Max qty',
      align: 'right',
      render: (r) => <span className="font-mono text-sm font-semibold tabular-nums">{r.maximumQuantity}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Badge tone={r.isActive ? 'success' : 'danger'} dot>
          {r.isActive ? 'ACTIVE' : 'INACTIVE'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (r) =>
        canAdjust ? (
          <Button variant="secondary" size="sm" onClick={() => openEditRule(r)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Edit
          </Button>
        ) : null,
    },
  ]

  const taskColumns: ColumnDef<ReplenishmentTask>[] = [
    { key: 'sku', header: 'SKU', render: (t) => <CodeBadge value={t.sku} /> },
    {
      key: 'route',
      header: 'Transfer route',
      render: (t) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <CodeBadge value={t.sourceLocationId} />
          <ArrowRight className="size-3.5 text-muted" aria-hidden="true" />
          <CodeBadge value={t.destinationLocationId} />
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'Quantity',
      align: 'right',
      render: (t) => (
        <span className="font-mono text-sm font-bold text-ink tabular-nums">{t.quantity}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (t) => <Badge tone={statusTone(t.status)} dot>{t.status}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (t) =>
        t.status === 'OPEN' && canAdjust ? (
          <div className="flex justify-end gap-2">
            <Button variant="danger" size="sm" onClick={() => setCancelling(t)}>
              <XCircle className="size-3.5" aria-hidden="true" />
              Cancel
            </Button>
            <Button size="sm" onClick={() => setCompleting(t)}>
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Complete
            </Button>
          </div>
        ) : null,
    },
  ]

  const openTaskCount = (tasksQuery.data ?? []).filter((t) => t.status === 'OPEN').length

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Inventory` : 'Inventory'}
        title="Replenishment"
        description="Define min/max rules for pickable locations, evaluate on demand, and complete reserved storage transfers."
        actions={
          canAdjust ? (
            <>
              <Button
                variant="accent"
                loading={evaluateMutation.isPending}
                onClick={() => evaluateMutation.mutate()}
              >
                <Play className="size-4" aria-hidden="true" />
                Evaluate rules now
              </Button>
              <Button onClick={openCreateRule}>
                <Plus className="size-4" aria-hidden="true" />
                New rule
              </Button>
            </>
          ) : null
        }
      />

      {evalResult ? (
        <div
          role="status"
          className="rounded-xl border border-line-strong bg-forest-tint p-4 text-sm text-green-dark"
        >
          <p className="font-semibold">
            Evaluation finished: {evalResult.created.length} task
            {evalResult.created.length === 1 ? '' : 's'} created, {evalResult.skipped.length} rule
            {evalResult.skipped.length === 1 ? '' : 's'} skipped.
          </p>
          {evalResult.skipped.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-semibold underline underline-offset-2">
                View skipped reasons
              </summary>
              <ul className="mt-2 space-y-1 text-xs">
                {evalResult.skipped.map((s) => {
                  const rule = ruleMap.get(s.ruleId)
                  return (
                    <li key={s.ruleId}>
                      <span className="font-mono font-semibold">
                        {rule ? `${rule.sku} → ${rule.destinationLocationId}` : s.ruleId.slice(0, 8)}
                      </span>
                      : {s.reason}
                    </li>
                  )
                })}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      <div
        role="tablist"
        aria-label="Replenishment sections"
        className="flex gap-1 border-b border-line"
      >
        <button
          role="tab"
          type="button"
          aria-selected={tab === 'rules'}
          onClick={() => setTab('rules')}
          className={`min-h-11 cursor-pointer border-b-2 px-4 text-sm font-semibold transition-colors ${
            tab === 'rules'
              ? 'border-green text-green'
              : 'border-transparent text-muted hover:text-ink'
          }`}
        >
          Rules ({rulesQuery.data?.length ?? 0})
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={tab === 'tasks'}
          onClick={() => setTab('tasks')}
          className={`min-h-11 cursor-pointer border-b-2 px-4 text-sm font-semibold transition-colors ${
            tab === 'tasks'
              ? 'border-green text-green'
              : 'border-transparent text-muted hover:text-ink'
          }`}
        >
          Tasks ({openTaskCount} open)
        </button>
      </div>

      {tab === 'rules' ? (
        <DataTable
          caption="Replenishment rules"
          columns={ruleColumns}
          rows={rulesQuery.data ?? []}
          rowKey={(r) => r.id}
          loading={rulesQuery.isLoading}
          emptyTitle="No replenishment rules"
          emptyDescription="Add a min/max rule for a pickable, storable location to trigger restock transfers."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {taskError ? <ErrorSummary message={taskError} /> : null}
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter tasks by status">
            {(['ALL', ...REPLENISHMENT_TASK_STATUSES] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setTaskStatusFilter(status)}
                className={`min-h-9 cursor-pointer rounded-full border px-3 text-xs font-semibold transition-colors ${
                  taskStatusFilter === status
                    ? 'border-green bg-green text-white'
                    : 'border-line-strong bg-surface text-muted hover:border-green hover:text-green'
                }`}
              >
                {status === 'ALL' ? 'All' : status}
              </button>
            ))}
          </div>
          <DataTable
            caption="Replenishment tasks"
            columns={taskColumns}
            rows={filteredTasks}
            rowKey={(t) => t.id}
            loading={tasksQuery.isLoading}
            emptyTitle="No replenishment tasks"
            emptyDescription="Click Evaluate rules now to generate tasks for locations below minimum stock."
          />
        </div>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? `Edit rule (${editing.sku})` : 'Create replenishment rule'}
        description={
          editing
            ? `Version ${editing.version} · Destination ${editing.destinationLocationId}`
            : 'Target location must be active, available, pickable, and storable.'
        }
      >
        <form onSubmit={submitRule} className="flex flex-col gap-4" noValidate>
          {conflict ? <ConflictBanner onReload={reloadRule} /> : null}
          <ErrorSummary message={ruleError} />
          <FormField id="rr-sku" label="SKU" required>
            <input
              id="rr-sku"
              list="rr-sku-list"
              disabled={Boolean(editing)}
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="WIDGET-100"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>
          <FormField
            id="rr-dest"
            label="Destination location (pickable + storable)"
            required
          >
            <input
              id="rr-dest"
              list="rr-loc-list"
              disabled={Boolean(editing)}
              value={destLoc}
              onChange={(e) => setDestLoc(e.target.value)}
              placeholder="A-01"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="rr-min" label="Minimum quantity" required>
              <input
                id="rr-min"
                type="number"
                min="0"
                step="1"
                value={minQty}
                onChange={(e) => setMinQty(e.target.value)}
                className={`${INPUT_CLASSES} font-mono tabular-nums`}
              />
            </FormField>
            <FormField id="rr-max" label="Maximum quantity" required>
              <input
                id="rr-max"
                type="number"
                min="1"
                step="1"
                value={maxQty}
                onChange={(e) => setMaxQty(e.target.value)}
                className={`${INPUT_CLASSES} font-mono tabular-nums`}
              />
            </FormField>
          </div>
          {editing ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-paper px-3">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="size-4 accent-green"
              />
              <span className="text-sm font-medium text-ink">Rule active</span>
            </label>
          ) : null}
          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={saveRuleMutation.isPending}>
              {editing ? 'Save rule' : 'Create rule'}
            </Button>
          </div>
        </form>
      </Drawer>

      <Modal
        open={Boolean(completing)}
        onClose={() => setCompleting(null)}
        title="Complete replenishment task?"
        description={
          completing
            ? `Transfers ${completing.quantity} units of ${completing.sku} from ${completing.sourceLocationId} to ${completing.destinationLocationId} atomically.`
            : undefined
        }
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCompleting(null)}>
            Cancel
          </Button>
          <Button
            loading={completeMutation.isPending}
            onClick={() => completing && completeMutation.mutate(completing)}
          >
            Complete transfer
          </Button>
        </div>
      </Modal>

      <Modal
        open={Boolean(cancelling)}
        onClose={() => setCancelling(null)}
        title="Cancel replenishment task?"
        description="Cancelling releases the reserved source stock so it can be allocated elsewhere."
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCancelling(null)}>
            Keep task
          </Button>
          <Button
            variant="danger"
            loading={cancelMutation.isPending}
            onClick={() => cancelling && cancelMutation.mutate(cancelling)}
          >
            Cancel task
          </Button>
        </div>
      </Modal>

      <datalist id="rr-sku-list">
        {(itemsQuery.data?.items ?? []).map((item) => (
          <option key={item.id} value={item.sku}>
            {item.description}
          </option>
        ))}
      </datalist>
      <datalist id="rr-loc-list">
        {pickableLocations.map((loc) => (
          <option key={loc.id} value={loc.code}>
            {loc.type}
          </option>
        ))}
      </datalist>
    </div>
  )
}
