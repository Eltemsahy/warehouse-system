import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, encodeSeg } from '../../api/client'
import {
  createItem,
  ITEM_STATUSES,
  listCategories,
  listItems,
  listUoms,
  type CreateItemUnitInput,
  type ItemStatus,
  type ItemSummary,
} from '../../api/endpoints/catalog'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { Drawer } from '../../components/ui/Drawer'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES, INPUT_ERROR_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

interface UnitDraft {
  key: number
  uom: string
  qtyInBase: string
}

export function ItemsPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)

  const [statusFilter, setStatusFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [sku, setSku] = useState('')
  const [description, setDescription] = useState('')
  const [baseUom, setBaseUom] = useState('EA')
  const [category, setCategory] = useState('')
  const [isLotTracked, setIsLotTracked] = useState(false)
  const [isSerialTracked, setIsSerialTracked] = useState(false)
  const [hasExpiry, setHasExpiry] = useState(false)
  const [shelfLifeDays, setShelfLifeDays] = useState('')
  const [extraUnits, setExtraUnits] = useState<UnitDraft[]>([])
  const [nextUnitKey, setNextUnitKey] = useState(1)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [focusKey, setFocusKey] = useState(0)

  const uomsQuery = useQuery({
    queryKey: ['catalog', 'uoms'],
    queryFn: ({ signal }) => listUoms(signal),
    staleTime: 60_000,
  })
  const categoriesQuery = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: ({ signal }) => listCategories(signal),
    staleTime: 60_000,
  })

  const itemsQuery = useInfiniteQuery({
    queryKey: ['catalog', 'items', { statusFilter, categoryFilter }],
    queryFn: ({ pageParam, signal }) =>
      listItems(
        {
          status: (statusFilter || undefined) as ItemStatus | undefined,
          category: categoryFilter || undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
  })

  const rows = useMemo(
    () => itemsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [itemsQuery.data],
  )

  const categoryMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of categoriesQuery.data?.items ?? []) {
      map.set(c.code, c.name)
    }
    return map
  }, [categoriesQuery.data])

  function openCreate() {
    setSku('')
    setDescription('')
    setBaseUom(uomsQuery.data?.items[0]?.code ?? 'EA')
    setCategory('')
    setIsLotTracked(false)
    setIsSerialTracked(false)
    setHasExpiry(false)
    setShelfLifeDays('')
    setExtraUnits([])
    setErrorMessage(null)
    setFieldErrors({})
    setDrawerOpen(true)
  }

  function addExtraUnit() {
    const fallbackUom =
      uomsQuery.data?.items.find((u) => u.code !== baseUom)?.code ?? baseUom
    setExtraUnits((prev) => [...prev, { key: nextUnitKey, uom: fallbackUom, qtyInBase: '12' }])
    setNextUnitKey((k) => k + 1)
  }

  const createMutation = useMutation({
    mutationFn: () => {
      const units: CreateItemUnitInput[] = extraUnits
        .filter((u) => u.uom && u.uom !== baseUom && Number(u.qtyInBase) > 0)
        .map((u) => ({ uom: u.uom, qtyInBase: Number.parseInt(u.qtyInBase, 10) }))

      return createItem({
        sku: sku.trim(),
        description: description.trim(),
        baseUom,
        category: category || null,
        isLotTracked,
        isSerialTracked,
        hasExpiry,
        shelfLifeDays: hasExpiry && shelfLifeDays.trim() ? Number.parseInt(shelfLifeDays, 10) : null,
        units: units.length > 0 ? units : undefined,
      })
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'items'] })
      push(`Created item ${created.sku}.`)
      setDrawerOpen(false)
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrorMessage(err.message)
        const mapped: Record<string, string> = {}
        for (const [k, v] of Object.entries(err.fieldErrors)) {
          if (v[0]) mapped[k] = v[0]
        }
        setFieldErrors(mapped)
      } else {
        setErrorMessage('Could not create item. Please try again.')
      }
      setFocusKey((k) => k + 1)
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const errs: Record<string, string> = {}
    if (!sku.trim()) errs.sku = 'SKU is required.'
    if (!description.trim()) errs.description = 'Description is required.'
    if (!baseUom) errs.baseUom = 'Base unit is required.'
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs)
      setFocusKey((k) => k + 1)
      return
    }
    setFieldErrors({})
    setErrorMessage(null)
    createMutation.mutate()
  }

  const columns: ColumnDef<ItemSummary>[] = [
    {
      key: 'sku',
      header: 'SKU',
      render: (item) => (
        <Link
          to={`/app/catalog/items/${encodeSeg(item.sku)}`}
          className="no-underline hover:opacity-80"
        >
          <CodeBadge value={item.sku} />
        </Link>
      ),
    },
    {
      key: 'description',
      header: 'Description',
      render: (item) => (
        <Link
          to={`/app/catalog/items/${encodeSeg(item.sku)}`}
          className="font-medium text-ink no-underline hover:text-green"
        >
          {item.description}
        </Link>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      render: (item) =>
        item.category ? (
          <span className="text-xs text-muted">{categoryMap.get(item.category) ?? item.category}</span>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
    {
      key: 'baseUom',
      header: 'Base UoM',
      render: (item) => <span className="font-mono text-xs font-medium text-ink">{item.baseUom}</span>,
    },
    {
      key: 'tracking',
      header: 'Tracking',
      render: (item) => (
        <div className="flex flex-wrap gap-1">
          {item.isLotTracked ? <Badge tone="info">Lot</Badge> : null}
          {item.isSerialTracked ? <Badge tone="info">Serial</Badge> : null}
          {item.hasExpiry ? <Badge tone="warn">Expiry</Badge> : null}
          {!item.isLotTracked && !item.isSerialTracked && !item.hasExpiry ? (
            <span className="text-xs text-muted">Standard</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (item) => <Badge tone={statusTone(item.status)} dot>{item.status}</Badge>,
    },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (item) => (
        <Link
          to={`/app/catalog/items/${encodeSeg(item.sku)}`}
          className="inline-flex min-h-9 items-center rounded-md border border-line-strong px-3 text-xs font-semibold text-ink no-underline transition-colors hover:border-green hover:text-green"
        >
          Open
        </Link>
      ),
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow="Catalog"
        title="Items"
        description="Organisation-wide product master with pack units, barcodes, and linked suppliers."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New item
            </Button>
          ) : null
        }
      />

      <div className="card-elevated mb-5 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:max-w-xl">
        <FormField id="items-filter-status" label="Status">
          <select
            id="items-filter-status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">All statuses</option>
            {ITEM_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="items-filter-category" label="Category">
          <select
            id="items-filter-category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">All categories</option>
            {(categoriesQuery.data?.items ?? []).map((c) => (
              <option key={c.code} value={c.code}>
                {c.code} — {c.name}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      <DataTable
        caption="Catalog items"
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        loading={itemsQuery.isLoading}
        hasNextPage={itemsQuery.hasNextPage}
        isFetchingNextPage={itemsQuery.isFetchingNextPage}
        onLoadMore={() => itemsQuery.fetchNextPage()}
        emptyTitle="No items found"
        emptyDescription="Adjust filters or create your first catalog SKU."
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Create item"
        description="SKU, base unit, and tracking flags are fixed once created."
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} focusKey={focusKey} />

          <FormField
            id="item-sku"
            label="SKU"
            hint="Immutable business code (case-sensitive; / is supported)"
            error={fieldErrors.sku}
            required
          >
            <input
              id="item-sku"
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="WIDGET-100"
              className={`${INPUT_CLASSES} font-mono ${fieldErrors.sku ? INPUT_ERROR_CLASSES : ''}`}
            />
          </FormField>

          <FormField id="item-desc" label="Description" error={fieldErrors.description} required>
            <input
              id="item-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Widget, small"
              className={`${INPUT_CLASSES} ${fieldErrors.description ? INPUT_ERROR_CLASSES : ''}`}
            />
          </FormField>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="item-baseUom" label="Base unit" error={fieldErrors.baseUom} required>
              <select
                id="item-baseUom"
                value={baseUom}
                onChange={(e) => setBaseUom(e.target.value)}
                className={INPUT_CLASSES}
              >
                {(uomsQuery.data?.items ?? []).map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.code} — {u.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="item-category" label="Category">
              <select
                id="item-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={INPUT_CLASSES}
              >
                <option value="">Uncategorized</option>
                {(categoriesQuery.data?.items ?? []).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>

          <fieldset className="rounded-md border border-line bg-paper p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">
              Tracking rules (immutable after creation)
            </legend>
            <div className="mt-1 space-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                <input type="checkbox" checked={isLotTracked} onChange={(e) => setIsLotTracked(e.target.checked)} className="size-4 accent-green" />
                Lot tracked
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                <input type="checkbox" checked={isSerialTracked} onChange={(e) => setIsSerialTracked(e.target.checked)} className="size-4 accent-green" />
                Serial tracked
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={hasExpiry}
                  onChange={(e) => {
                    setHasExpiry(e.target.checked)
                    if (!e.target.checked) setShelfLifeDays('')
                  }}
                  className="size-4 accent-green"
                />
                Has expiry date
              </label>
            </div>
            {hasExpiry ? (
              <div className="mt-3">
                <FormField id="item-shelfLife" label="Shelf life (days)">
                  <input
                    id="item-shelfLife"
                    type="number"
                    min="1"
                    step="1"
                    value={shelfLifeDays}
                    onChange={(e) => setShelfLifeDays(e.target.value)}
                    placeholder="365"
                    className={`${INPUT_CLASSES} font-mono tabular-nums`}
                  />
                </FormField>
              </div>
            ) : null}
          </fieldset>

          <fieldset className="rounded-md border border-line p-3.5">
            <div className="flex items-center justify-between gap-2">
              <legend className="px-1 text-xs font-semibold text-ink">
                Secondary units (optional)
              </legend>
              <Button variant="ghost" size="sm" onClick={addExtraUnit}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add pack unit
              </Button>
            </div>
            {extraUnits.length === 0 ? (
              <p className="mt-1 text-xs text-muted">
                Base unit ({baseUom} = 1) is created automatically.
              </p>
            ) : (
              <div className="mt-2 space-y-2">
                {extraUnits.map((unit) => (
                  <div key={unit.key} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                    <FormField id={`u-code-${unit.key}`} label="Unit">
                      <select
                        id={`u-code-${unit.key}`}
                        value={unit.uom}
                        onChange={(e) =>
                          setExtraUnits((prev) =>
                            prev.map((u) => (u.key === unit.key ? { ...u, uom: e.target.value } : u)),
                          )
                        }
                        className={INPUT_CLASSES}
                      >
                        {(uomsQuery.data?.items ?? [])
                          .filter((u) => u.code !== baseUom)
                          .map((u) => (
                            <option key={u.code} value={u.code}>
                              {u.code}
                            </option>
                          ))}
                      </select>
                    </FormField>
                    <FormField id={`u-qty-${unit.key}`} label={`Qty in ${baseUom}`}>
                      <input
                        id={`u-qty-${unit.key}`}
                        type="number"
                        min="1"
                        step="1"
                        value={unit.qtyInBase}
                        onChange={(e) =>
                          setExtraUnits((prev) =>
                            prev.map((u) =>
                              u.key === unit.key ? { ...u, qtyInBase: e.target.value } : u,
                            ),
                          )
                        }
                        className={`${INPUT_CLASSES} font-mono tabular-nums`}
                      />
                    </FormField>
                    <button
                      type="button"
                      onClick={() => setExtraUnits((prev) => prev.filter((u) => u.key !== unit.key))}
                      aria-label="Remove pack unit"
                      className="grid size-11 cursor-pointer place-items-center rounded-md border border-line text-muted hover:border-danger-fg hover:text-danger-fg"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </fieldset>

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={createMutation.isPending}>
              Create item
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
