import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  addItemBarcode,
  addItemUnit,
  BARCODE_TYPES,
  deleteItemBarcode,
  getItem,
  ITEM_STATUSES,
  linkItemSupplier,
  listCategories,
  listItemBarcodes,
  listItemSuppliers,
  listSuppliers,
  listUoms,
  unlinkItemSupplier,
  updateItem,
  updateItemUnit,
  type BarcodeType,
  type ItemBarcode,
  type ItemDetail,
  type ItemStatus,
  type ItemSupplierLink,
  type ItemUnit,
} from '../../api/endpoints/catalog'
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

type TabKey = 'overview' | 'units' | 'barcodes' | 'suppliers'

function parseNullableNum(raw: string): number | null {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

function OverviewTab({
  item,
  canManage,
  onReload,
}: {
  item: ItemDetail
  canManage: boolean
  onReload: () => void
}) {
  const { push } = useToast()
  const queryClient = useQueryClient()
  const [description, setDescription] = useState(item.description)
  const [category, setCategory] = useState(item.category ?? '')
  const [status, setStatus] = useState<ItemStatus>(item.status)
  const [shelfLifeDays, setShelfLifeDays] = useState(
    item.shelfLifeDays !== null ? String(item.shelfLifeDays) : '',
  )
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)

  const categoriesQuery = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: ({ signal }) => listCategories(signal),
    staleTime: 60_000,
  })

  const mutation = useMutation({
    mutationFn: () => {
      const patch: Parameters<typeof updateItem>[1] = { version: item.version }
      if (description.trim() !== item.description) patch.description = description.trim()
      const nextCategory = category || null
      if (nextCategory !== item.category) patch.category = nextCategory
      if (status !== item.status) patch.status = status
      if (item.hasExpiry) {
        const nextShelf = shelfLifeDays.trim() ? Number.parseInt(shelfLifeDays, 10) : null
        if (nextShelf !== item.shelfLifeDays) patch.shelfLifeDays = nextShelf
      }
      return updateItem(item.sku, patch)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'items'] })
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku] })
      setConflict(false)
      setErrorMessage(null)
      push(`Updated ${item.sku}.`)
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict) {
        setConflict(true)
        setErrorMessage(null)
      } else {
        setErrorMessage(err instanceof ApiError ? err.message : 'Could not update item.')
      }
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!description.trim()) {
      setErrorMessage('Description is required.')
      return
    }
    setErrorMessage(null)
    mutation.mutate()
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.3fr_0.7fr]">
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6"
        noValidate
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-ink">Item properties</h2>
          <span className="font-mono text-xs text-muted tabular-nums">v{item.version}</span>
        </div>

        {conflict ? <ConflictBanner onReload={onReload} /> : null}
        <ErrorSummary message={errorMessage} />

        <FormField id="edit-item-desc" label="Description" required>
          <input
            id="edit-item-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={!canManage}
            className={INPUT_CLASSES}
          />
        </FormField>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField id="edit-item-cat" label="Category">
            <select
              id="edit-item-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={!canManage}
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

          <FormField id="edit-item-status" label="Status">
            <select
              id="edit-item-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ItemStatus)}
              disabled={!canManage}
              className={INPUT_CLASSES}
            >
              {ITEM_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </FormField>
        </div>

        {item.hasExpiry ? (
          <FormField id="edit-item-shelf" label="Shelf life (days)">
            <input
              id="edit-item-shelf"
              type="number"
              min="1"
              step="1"
              value={shelfLifeDays}
              onChange={(e) => setShelfLifeDays(e.target.value)}
              disabled={!canManage}
              className={`${INPUT_CLASSES} font-mono tabular-nums`}
            />
          </FormField>
        ) : null}

        {canManage ? (
          <div className="mt-2 flex justify-end border-t border-line pt-4">
            <Button type="submit" loading={mutation.isPending}>
              Save changes
            </Button>
          </div>
        ) : null}
      </form>

      <aside className="rounded-lg border border-line bg-surface p-6">
        <h2 className="font-display text-base font-bold text-ink">Immutable attributes</h2>
        <p className="mt-1 text-xs text-muted">Fixed when the item was created.</p>
        <dl className="mt-4 divide-y divide-line text-sm">
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-muted">SKU</dt>
            <dd><CodeBadge value={item.sku} copyable /></dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-muted">Base UoM</dt>
            <dd className="font-mono text-xs font-semibold text-ink">{item.baseUom}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-muted">Lot tracked</dt>
            <dd><Badge tone={item.isLotTracked ? 'info' : 'neutral'}>{item.isLotTracked ? 'Yes' : 'No'}</Badge></dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-muted">Serial tracked</dt>
            <dd><Badge tone={item.isSerialTracked ? 'info' : 'neutral'}>{item.isSerialTracked ? 'Yes' : 'No'}</Badge></dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-muted">Has expiry</dt>
            <dd><Badge tone={item.hasExpiry ? 'warn' : 'neutral'}>{item.hasExpiry ? 'Yes' : 'No'}</Badge></dd>
          </div>
        </dl>
      </aside>
    </div>
  )
}

function UnitsTab({ item, canManage }: { item: ItemDetail; canManage: boolean }) {
  const { push } = useToast()
  const queryClient = useQueryClient()
  const uomsQuery = useQuery({ queryKey: ['catalog', 'uoms'], queryFn: ({ signal }) => listUoms(signal) })

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<ItemUnit | null>(null)
  const [uom, setUom] = useState('')
  const [qtyInBase, setQtyInBase] = useState('12')
  const [length, setLength] = useState('')
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')
  const [weight, setWeight] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const existingUoms = new Set(item.units.map((u) => u.uom))
  const availableUoms = (uomsQuery.data?.items ?? []).filter((u) => !existingUoms.has(u.code))

  function openAdd() {
    setEditing(null)
    setUom(availableUoms[0]?.code ?? '')
    setQtyInBase('12')
    setLength('')
    setWidth('')
    setHeight('')
    setWeight('')
    setErrorMessage(null)
    setModalOpen(true)
  }

  function openEdit(u: ItemUnit) {
    setEditing(u)
    setUom(u.uom)
    setQtyInBase(String(u.qtyInBase))
    setLength(u.length !== null ? String(u.length) : '')
    setWidth(u.width !== null ? String(u.width) : '')
    setHeight(u.height !== null ? String(u.height) : '')
    setWeight(u.weight !== null ? String(u.weight) : '')
    setErrorMessage(null)
    setModalOpen(true)
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const dims = {
        length: parseNullableNum(length),
        width: parseNullableNum(width),
        height: parseNullableNum(height),
        weight: parseNullableNum(weight),
      }
      if (!editing) {
        return addItemUnit(item.sku, { uom, qtyInBase: Number.parseInt(qtyInBase, 10), ...dims })
      }
      const isBase = editing.uom === item.baseUom
      return updateItemUnit(item.sku, editing.uom, {
        version: editing.version,
        ...(isBase ? {} : { qtyInBase: Number.parseInt(qtyInBase, 10) }),
        ...dims,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku] })
      push(editing ? `Updated unit ${editing.uom}.` : `Added unit ${uom}.`)
      setModalOpen(false)
    },
    onError: (err) => setErrorMessage(err instanceof ApiError ? err.message : 'Could not save unit.'),
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!uom) {
      setErrorMessage('Select a unit of measure.')
      return
    }
    const qty = Number.parseInt(qtyInBase, 10)
    if (!Number.isInteger(qty) || qty < 1) {
      setErrorMessage('Quantity in base unit must be a whole number >= 1.')
      return
    }
    setErrorMessage(null)
    saveMutation.mutate()
  }

  const columns: ColumnDef<ItemUnit>[] = [
    {
      key: 'uom',
      header: 'Unit',
      render: (u) => (
        <div className="flex items-center gap-2">
          <CodeBadge value={u.uom} />
          {u.uom === item.baseUom ? <Badge tone="success">Base</Badge> : null}
        </div>
      ),
    },
    {
      key: 'qtyInBase',
      header: `Qty in ${item.baseUom}`,
      align: 'right',
      render: (u) => <span className="font-mono text-sm font-semibold text-ink tabular-nums">{u.qtyInBase}</span>,
    },
    {
      key: 'dims',
      header: 'Dimensions (L×W×H)',
      render: (u) => (
        <span className="font-mono text-xs text-muted tabular-nums">
          {u.length !== null || u.width !== null || u.height !== null
            ? `${u.length ?? '—'} × ${u.width ?? '—'} × ${u.height ?? '—'}`
            : '—'}
        </span>
      ),
    },
    {
      key: 'weight',
      header: 'Weight',
      align: 'right',
      render: (u) => (
        <span className="font-mono text-xs text-muted tabular-nums">
          {u.weight !== null ? u.weight : '—'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (u) =>
        canManage ? (
          <Button variant="secondary" size="sm" onClick={() => openEdit(u)}>
            Edit
          </Button>
        ) : null,
    },
  ]

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm text-muted">Pack sizes and physical measurements for this item.</p>
        {canManage && availableUoms.length > 0 ? (
          <Button size="sm" onClick={openAdd}>
            <Plus className="size-3.5" aria-hidden="true" />
            Add unit
          </Button>
        ) : null}
      </div>
      <DataTable caption="Item units" columns={columns} rows={item.units} rowKey={(u) => u.uom} />

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? `Edit unit ${editing.uom}` : 'Add unit'} size="sm">
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} />
          {!editing ? (
            <FormField id="iu-uom" label="Unit" required>
              <select id="iu-uom" value={uom} onChange={(e) => setUom(e.target.value)} className={INPUT_CLASSES}>
                {availableUoms.map((u) => (
                  <option key={u.code} value={u.code}>{u.code} — {u.name}</option>
                ))}
              </select>
            </FormField>
          ) : null}
          <FormField id="iu-qty" label={`Quantity in ${item.baseUom}`} required>
            <input
              id="iu-qty"
              type="number"
              min="1"
              step="1"
              disabled={editing?.uom === item.baseUom}
              value={qtyInBase}
              onChange={(e) => setQtyInBase(e.target.value)}
              className={`${INPUT_CLASSES} font-mono tabular-nums`}
            />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="iu-len" label="Length"><input id="iu-len" type="number" min="0" step="0.01" value={length} onChange={(e) => setLength(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} /></FormField>
            <FormField id="iu-wid" label="Width"><input id="iu-wid" type="number" min="0" step="0.01" value={width} onChange={(e) => setWidth(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} /></FormField>
            <FormField id="iu-hei" label="Height"><input id="iu-hei" type="number" min="0" step="0.01" value={height} onChange={(e) => setHeight(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} /></FormField>
            <FormField id="iu-wgt" label="Weight"><input id="iu-wgt" type="number" min="0" step="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} /></FormField>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>{editing ? 'Save unit' : 'Add unit'}</Button>
          </div>
        </form>
      </Modal>
    </section>
  )
}

function BarcodesTab({ item, canManage }: { item: ItemDetail; canManage: boolean }) {
  const { push } = useToast()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['catalog', 'item', item.sku, 'barcodes'],
    queryFn: ({ signal }) => listItemBarcodes(item.sku, signal),
  })

  const [addOpen, setAddOpen] = useState(false)
  const [barcode, setBarcode] = useState('')
  const [uom, setUom] = useState(item.baseUom)
  const [type, setType] = useState<BarcodeType>('EAN13')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ItemBarcode | null>(null)

  const addMutation = useMutation({
    mutationFn: () => addItemBarcode(item.sku, { barcode: barcode.trim(), uom, type }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku, 'barcodes'] })
      push(`Added barcode ${created.barcode}.`)
      setAddOpen(false)
      setBarcode('')
    },
    onError: (err) => setErrorMessage(err instanceof ApiError ? err.message : 'Could not add barcode.'),
  })

  const deleteMutation = useMutation({
    mutationFn: (bc: string) => deleteItemBarcode(item.sku, bc),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku, 'barcodes'] })
      push('Barcode removed.')
      setDeleting(null)
    },
    onError: (err) => push(err instanceof ApiError ? err.message : 'Could not remove barcode.', 'error'),
  })

  const columns: ColumnDef<ItemBarcode>[] = [
    { key: 'barcode', header: 'Barcode', render: (b) => <CodeBadge value={b.barcode} copyable /> },
    { key: 'type', header: 'Symbology', render: (b) => <Badge tone="neutral">{b.type}</Badge> },
    { key: 'uom', header: 'Unit', render: (b) => <span className="font-mono text-xs font-medium text-ink">{b.uom}</span> },
    {
      key: 'qtyInBase',
      header: `Qty in ${item.baseUom}`,
      align: 'right',
      render: (b) => <span className="font-mono text-xs font-semibold tabular-nums">{b.qtyInBase}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (b) =>
        canManage ? (
          <Button variant="danger" size="sm" onClick={() => setDeleting(b)} aria-label={`Remove barcode ${b.barcode}`}>
            <Trash2 className="size-3.5" aria-hidden="true" />
            Remove
          </Button>
        ) : null,
    },
  ]

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm text-muted">Barcodes are exact-match and immutable. Remove and re-add to change one.</p>
        {canManage ? (
          <Button size="sm" onClick={() => { setErrorMessage(null); setUom(item.baseUom); setAddOpen(true) }}>
            <Plus className="size-3.5" aria-hidden="true" />
            Add barcode
          </Button>
        ) : null}
      </div>
      <DataTable
        caption="Item barcodes"
        columns={columns}
        rows={query.data?.items ?? []}
        rowKey={(b) => b.barcode}
        loading={query.isLoading}
        emptyTitle="No barcodes registered"
        emptyDescription="Add an EAN, UPC, ITF-14, or Code128 barcode for any unit of this item."
      />

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add barcode" size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!barcode.trim()) {
              setErrorMessage('Barcode value is required.')
              return
            }
            setErrorMessage(null)
            addMutation.mutate()
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <ErrorSummary message={errorMessage} />
          <FormField id="bc-val" label="Barcode" hint="Printable ASCII without spaces" required>
            <input id="bc-val" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="2000000000015" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="bc-uom" label="Unit" required>
            <select id="bc-uom" value={uom} onChange={(e) => setUom(e.target.value)} className={INPUT_CLASSES}>
              {item.units.map((u) => (
                <option key={u.uom} value={u.uom}>{u.uom} (×{u.qtyInBase} {item.baseUom})</option>
              ))}
            </select>
          </FormField>
          <FormField id="bc-type" label="Type">
            <select id="bc-type" value={type} onChange={(e) => setType(e.target.value as BarcodeType)} className={INPUT_CLASSES}>
              {BARCODE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button type="submit" loading={addMutation.isPending}>Add barcode</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Remove barcode?"
        description={deleting ? `This permanently removes ${deleting.barcode} from ${item.sku}.` : undefined}
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button
            variant="danger"
            loading={deleteMutation.isPending}
            onClick={() => deleting && deleteMutation.mutate(deleting.barcode)}
          >
            Remove barcode
          </Button>
        </div>
      </Modal>
    </section>
  )
}

function SuppliersTab({ item, canManage }: { item: ItemDetail; canManage: boolean }) {
  const { push } = useToast()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['catalog', 'item', item.sku, 'suppliers'],
    queryFn: ({ signal }) => listItemSuppliers(item.sku, signal),
  })
  const allSuppliersQuery = useQuery({
    queryKey: ['catalog', 'suppliers', 'all-active'],
    queryFn: ({ signal }) => listSuppliers({ status: 'ACTIVE', limit: 200 }, signal),
    enabled: canManage,
  })

  const [modalOpen, setModalOpen] = useState(false)
  const [supplierCode, setSupplierCode] = useState('')
  const [supplierSku, setSupplierSku] = useState('')
  const [isPrimary, setIsPrimary] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [unlinking, setUnlinking] = useState<ItemSupplierLink | null>(null)

  const linkMutation = useMutation({
    mutationFn: () =>
      linkItemSupplier(item.sku, supplierCode, {
        supplierSku: supplierSku.trim() || null,
        isPrimary,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku, 'suppliers'] })
      push('Supplier link saved.')
      setModalOpen(false)
    },
    onError: (err) => setErrorMessage(err instanceof ApiError ? err.message : 'Could not link supplier.'),
  })

  const unlinkMutation = useMutation({
    mutationFn: (code: string) => unlinkItemSupplier(item.sku, code),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'item', item.sku, 'suppliers'] })
      push('Supplier unlinked.')
      setUnlinking(null)
    },
    onError: (err) => push(err instanceof ApiError ? err.message : 'Could not unlink supplier.', 'error'),
  })

  function openLink(existing?: ItemSupplierLink) {
    setSupplierCode(existing?.supplier.code ?? allSuppliersQuery.data?.items[0]?.code ?? '')
    setSupplierSku(existing?.supplierSku ?? '')
    setIsPrimary(existing?.isPrimary ?? false)
    setErrorMessage(null)
    setModalOpen(true)
  }

  const columns: ColumnDef<ItemSupplierLink>[] = [
    {
      key: 'supplier',
      header: 'Supplier',
      render: (l) => (
        <div className="flex items-center gap-2">
          <CodeBadge value={l.supplier.code} />
          <span className="font-medium text-ink">{l.supplier.name}</span>
          {l.isPrimary ? <Badge tone="success">Primary</Badge> : null}
        </div>
      ),
    },
    {
      key: 'supplierSku',
      header: 'Supplier SKU',
      render: (l) =>
        l.supplierSku ? <CodeBadge value={l.supplierSku} /> : <span className="text-xs text-muted">—</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (l) => <Badge tone={statusTone(l.supplier.status)}>{l.supplier.status}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (l) =>
        canManage ? (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => openLink(l)}>Edit</Button>
            <Button variant="danger" size="sm" onClick={() => setUnlinking(l)}>Unlink</Button>
          </div>
        ) : null,
    },
  ]

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm text-muted">Primary supplier appears first. At most one supplier may be marked primary.</p>
        {canManage ? (
          <Button size="sm" onClick={() => openLink()} disabled={(allSuppliersQuery.data?.items.length ?? 0) === 0}>
            <Plus className="size-3.5" aria-hidden="true" />
            Link supplier
          </Button>
        ) : null}
      </div>
      <DataTable
        caption="Linked suppliers"
        columns={columns}
        rows={query.data?.items ?? []}
        rowKey={(l) => l.supplier.code}
        loading={query.isLoading}
        emptyTitle="No linked suppliers"
        emptyDescription="Link an active supplier to track vendor SKU references and lead times."
      />

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Link supplier" size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!supplierCode) {
              setErrorMessage('Select a supplier.')
              return
            }
            setErrorMessage(null)
            linkMutation.mutate()
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <ErrorSummary message={errorMessage} />
          <FormField id="ls-code" label="Supplier" required>
            <select id="ls-code" value={supplierCode} onChange={(e) => setSupplierCode(e.target.value)} className={INPUT_CLASSES}>
              {(allSuppliersQuery.data?.items ?? []).map((s) => (
                <option key={s.code} value={s.code}>{s.code} — {s.name}</option>
              ))}
            </select>
          </FormField>
          <FormField id="ls-sku" label="Supplier SKU (optional)">
            <input id="ls-sku" value={supplierSku} onChange={(e) => setSupplierSku(e.target.value)} placeholder="VEND-991" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
            <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} className="size-4 accent-green" />
            Mark as primary supplier
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" loading={linkMutation.isPending}>Save link</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(unlinking)}
        onClose={() => setUnlinking(null)}
        title="Unlink supplier?"
        description={unlinking ? `Remove ${unlinking.supplier.name} from ${item.sku}.` : undefined}
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setUnlinking(null)}>Cancel</Button>
          <Button
            variant="danger"
            loading={unlinkMutation.isPending}
            onClick={() => unlinking && unlinkMutation.mutate(unlinking.supplier.code)}
          >
            Unlink
          </Button>
        </div>
      </Modal>
    </section>
  )
}

export function ItemDetailPage() {
  const params = useParams()
  const sku = params.sku ? decodeURIComponent(params.sku) : ''
  const { me } = useAuth()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)
  const [tab, setTab] = useState<TabKey>('overview')

  const itemQuery = useQuery({
    queryKey: ['catalog', 'item', sku],
    queryFn: ({ signal }) => getItem(sku, signal),
    enabled: Boolean(sku),
  })

  if (itemQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-lg border border-line bg-surface" />
  }

  if (itemQuery.isError || !itemQuery.data) {
    return (
      <section className="rounded-lg border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Item not found</h1>
        <p className="mt-1 text-sm text-muted">No catalog item exists with SKU {sku}.</p>
        <Link
          to="/app/catalog/items"
          className="mt-4 inline-flex min-h-11 items-center rounded-md border border-line-strong px-4 text-sm font-semibold text-ink no-underline hover:border-green hover:text-green"
        >
          Back to Items
        </Link>
      </section>
    )
  }

  const item = itemQuery.data
  const tabs: { key: TabKey; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'units', label: `Units (${item.units.length})` },
    { key: 'barcodes', label: 'Barcodes' },
    { key: 'suppliers', label: 'Suppliers' },
  ]

  return (
    <div>
      <Link
        to="/app/catalog/items"
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Items
      </Link>

      <PageHeader
        eyebrow="Catalog · Item"
        title={item.description}
        actions={
          <div className="flex items-center gap-2">
            <CodeBadge value={item.sku} copyable />
            <Badge tone={statusTone(item.status)}>{item.status}</Badge>
          </div>
        }
      />

      <div
        role="tablist"
        aria-label="Item sections"
        className="mb-6 flex gap-1 overflow-x-auto border-b border-line"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-11 cursor-pointer border-b-2 px-4 text-sm font-semibold whitespace-nowrap transition-colors ${
              tab === t.key
                ? 'border-green text-green'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <OverviewTab
          key={`${item.sku}-${item.version}`}
          item={item}
          canManage={canManage}
          onReload={() => itemQuery.refetch()}
        />
      ) : tab === 'units' ? (
        <UnitsTab item={item} canManage={canManage} />
      ) : tab === 'barcodes' ? (
        <BarcodesTab item={item} canManage={canManage} />
      ) : (
        <SuppliersTab item={item} canManage={canManage} />
      )}
    </div>
  )
}
