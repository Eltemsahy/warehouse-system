import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  createLocation,
  getLocation,
  listLocations,
  listLocationTypes,
  listStorageClasses,
  listZones,
  LOCATION_STATUSES,
  updateLocation,
  type CreateLocationInput,
  type LocationItem,
  type LocationStatus,
  type UpdateLocationInput,
} from '../../api/endpoints/locations'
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
import { FormField, INPUT_CLASSES, INPUT_ERROR_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

function parseNullableNum(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : null
}

export function LocationsPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.LOCATIONS_MANAGE, activeWarehouseId)
    : false

  // Filters
  const [zoneFilter, setZoneFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [activeFilter, setActiveFilter] = useState('')

  // Drawer form state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<LocationItem | null>(null)
  const [code, setCode] = useState('')
  const [zoneId, setZoneId] = useState('')
  const [type, setType] = useState('')
  const [aisle, setAisle] = useState('')
  const [bay, setBay] = useState('')
  const [level, setLevel] = useState('')
  const [position, setPosition] = useState('')
  const [maxUnits, setMaxUnits] = useState('')
  const [maxWeight, setMaxWeight] = useState('')
  const [maxVolume, setMaxVolume] = useState('')
  const [maxLpns, setMaxLpns] = useState('')
  const [selectedClasses, setSelectedClasses] = useState<string[]>([])
  const [status, setStatus] = useState<LocationStatus>('AVAILABLE')
  const [isActive, setIsActive] = useState(true)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [conflict, setConflict] = useState(false)
  const [focusKey, setFocusKey] = useState(0)

  const zonesQuery = useQuery({
    queryKey: ['locations', activeWarehouseId, 'zones'],
    queryFn: ({ signal }) => listZones(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })
  const typesQuery = useQuery({
    queryKey: ['locations', 'types'],
    queryFn: ({ signal }) => listLocationTypes(signal),
    staleTime: 60_000,
  })
  const classesQuery = useQuery({
    queryKey: ['locations', 'storage-classes'],
    queryFn: ({ signal }) => listStorageClasses(signal),
    staleTime: 60_000,
  })

  const locationsQuery = useInfiniteQuery({
    queryKey: [
      'locations',
      activeWarehouseId,
      'list',
      { zoneFilter, typeFilter, statusFilter, activeFilter },
    ],
    queryFn: ({ pageParam, signal }) =>
      listLocations(
        activeWarehouseId!,
        {
          zoneId: zoneFilter || undefined,
          type: typeFilter || undefined,
          status: (statusFilter || undefined) as LocationStatus | undefined,
          active: (activeFilter || undefined) as 'true' | 'false' | undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
    enabled: Boolean(activeWarehouseId),
  })

  const zoneMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const z of zonesQuery.data?.items ?? []) {
      map.set(z.id, z.code)
    }
    return map
  }, [zonesQuery.data])

  const rows = useMemo(
    () => locationsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [locationsQuery.data],
  )

  function openCreate() {
    setEditing(null)
    setCode('')
    setZoneId('')
    setType(typesQuery.data?.items[0]?.code ?? 'BIN')
    setAisle('')
    setBay('')
    setLevel('')
    setPosition('')
    setMaxUnits('')
    setMaxWeight('')
    setMaxVolume('')
    setMaxLpns('')
    setSelectedClasses([])
    setStatus('AVAILABLE')
    setIsActive(true)
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  function openEdit(loc: LocationItem) {
    setEditing(loc)
    setCode(loc.code)
    setZoneId(loc.zoneId ?? '')
    setType(loc.type)
    setAisle(loc.aisle ?? '')
    setBay(loc.bay ?? '')
    setLevel(loc.level ?? '')
    setPosition(loc.position ?? '')
    setMaxUnits(loc.capacity?.maxUnits !== null && loc.capacity?.maxUnits !== undefined ? String(loc.capacity.maxUnits) : '')
    setMaxWeight(loc.capacity?.maxWeight !== null && loc.capacity?.maxWeight !== undefined ? String(loc.capacity.maxWeight) : '')
    setMaxVolume(loc.capacity?.maxVolume !== null && loc.capacity?.maxVolume !== undefined ? String(loc.capacity.maxVolume) : '')
    setMaxLpns(loc.capacity?.maxLpns !== null && loc.capacity?.maxLpns !== undefined ? String(loc.capacity.maxLpns) : '')
    setSelectedClasses(loc.storageClasses)
    setStatus(loc.status)
    setIsActive(loc.isActive)
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  async function reloadEditing() {
    if (!editing || !activeWarehouseId) return
    const latest = await getLocation(activeWarehouseId, editing.code)
    openEdit(latest)
    push('Reloaded latest location record.', 'info')
  }

  function toggleClass(clsCode: string) {
    setSelectedClasses((prev) =>
      prev.includes(clsCode) ? prev.filter((c) => c !== clsCode) : [...prev, clsCode],
    )
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!activeWarehouseId) throw new Error('No active warehouse selected')
      const capacityObj = {
        maxUnits: parseNullableNum(maxUnits),
        maxWeight: parseNullableNum(maxWeight),
        maxVolume: parseNullableNum(maxVolume),
        maxLpns: parseNullableNum(maxLpns),
      }
      const hasAnyCap = Object.values(capacityObj).some((v) => v !== null)

      if (!editing) {
        const input: CreateLocationInput = {
          code: code.trim(),
          zoneId: zoneId || null,
          type,
          aisle: aisle.trim() || null,
          bay: bay.trim() || null,
          level: level.trim() || null,
          position: position.trim() || null,
          capacity: hasAnyCap ? capacityObj : null,
          storageClasses: selectedClasses,
        }
        return createLocation(activeWarehouseId, input)
      }

      const patch: UpdateLocationInput = {
        version: editing.version,
        zoneId: zoneId || null,
        type,
        aisle: aisle.trim() || null,
        bay: bay.trim() || null,
        level: level.trim() || null,
        position: position.trim() || null,
        status,
        isActive,
        capacity: hasAnyCap ? capacityObj : null,
        storageClasses: selectedClasses,
      }
      return updateLocation(activeWarehouseId, editing.code, patch)
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['locations', activeWarehouseId] })
      push(editing ? `Updated location ${saved.code}.` : `Created location ${saved.code}.`)
      setDrawerOpen(false)
      setEditing(null)
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        if (err.isConflict && editing) {
          setConflict(true)
          setErrorMessage(null)
        } else {
          setErrorMessage(err.message)
          const mapped: Record<string, string> = {}
          for (const [k, v] of Object.entries(err.fieldErrors)) {
            if (v[0]) mapped[k] = v[0]
          }
          setFieldErrors(mapped)
        }
      } else {
        setErrorMessage('Could not save location. Please try again.')
      }
      setFocusKey((k) => k + 1)
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const errs: Record<string, string> = {}
    if (!editing && !code.trim()) errs.code = 'Location code is required.'
    if (!type) errs.type = 'Select a location type.'
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs)
      setFocusKey((k) => k + 1)
      return
    }
    setFieldErrors({})
    setErrorMessage(null)
    setConflict(false)
    saveMutation.mutate()
  }

  if (!activeWarehouseId) {
    return (
      <section className="rounded-lg border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">Select a warehouse first</h1>
        <p className="mt-1 text-sm text-muted">
          Storage locations belong to a specific warehouse.
        </p>
        <Link
          to="/app/locations/warehouses"
          className="mt-4 inline-flex min-h-11 items-center rounded-md bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
        >
          Go to Warehouses
        </Link>
      </section>
    )
  }

  const columns: ColumnDef<LocationItem>[] = [
    { key: 'code', header: 'Code', render: (l) => <CodeBadge value={l.code} copyable /> },
    {
      key: 'zone',
      header: 'Zone',
      render: (l) =>
        l.zoneId ? (
          <span className="font-mono text-xs text-ink">{zoneMap.get(l.zoneId) ?? '—'}</span>
        ) : (
          <span className="text-xs text-muted">Unassigned</span>
        ),
    },
    {
      key: 'type',
      header: 'Type',
      render: (l) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="info">{l.type}</Badge>
          {l.isPickable ? <Badge tone="neutral">Pick</Badge> : null}
          {l.isStaging ? <Badge tone="neutral">Stage</Badge> : null}
        </div>
      ),
    },
    {
      key: 'coords',
      header: 'Coordinates',
      render: (l) => {
        const parts = [l.aisle, l.bay, l.level, l.position].filter(Boolean)
        return (
          <span className="font-mono text-xs text-muted tabular-nums">
            {parts.length > 0 ? parts.join('-') : '—'}
          </span>
        )
      },
    },
    {
      key: 'classes',
      header: 'Classes',
      render: (l) =>
        l.storageClasses.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {l.storageClasses.map((cls) => (
              <span
                key={cls}
                className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted"
              >
                {cls}
              </span>
            ))}
          </div>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (l) => (
        <div className="flex items-center gap-1.5">
          <Badge tone={statusTone(l.status)} dot>{l.status}</Badge>
          {!l.isActive ? <Badge tone="danger" dot>RETIRED</Badge> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (l) =>
        canManage ? (
          <Button variant="secondary" size="sm" onClick={() => openEdit(l)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Edit
          </Button>
        ) : null,
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Storage Locations` : 'Storage Locations'}
        title="Storage locations"
        description="Bins, pallet positions, floor storage, and staging areas with capacity and storage classes."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New location
            </Button>
          ) : null
        }
      />

      {/* Filter bar */}
      <div className="card-elevated mb-5 grid grid-cols-2 gap-3 rounded-xl border border-line bg-surface p-4 lg:grid-cols-4">
        <FormField id="filter-zone" label="Zone">
          <select
            id="filter-zone"
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">All zones</option>
            {(zonesQuery.data?.items ?? []).map((z) => (
              <option key={z.id} value={z.id}>
                {z.code} ({z.type})
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="filter-type" label="Type">
          <select
            id="filter-type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">All types</option>
            {(typesQuery.data?.items ?? []).map((t) => (
              <option key={t.code} value={t.code}>
                {t.code}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="filter-status" label="Operational status">
          <select
            id="filter-status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">All statuses</option>
            {LOCATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="filter-active" label="Lifecycle">
          <select
            id="filter-active"
            value={activeFilter}
            onChange={(e) => setActiveFilter(e.target.value)}
            className={INPUT_CLASSES}
          >
            <option value="">Active & retired</option>
            <option value="true">Active only</option>
            <option value="false">Retired only</option>
          </select>
        </FormField>
      </div>

      <DataTable
        caption="Storage locations"
        columns={columns}
        rows={rows}
        rowKey={(l) => l.id}
        loading={locationsQuery.isLoading}
        hasNextPage={locationsQuery.hasNextPage}
        isFetchingNextPage={locationsQuery.isFetchingNextPage}
        onLoadMore={() => locationsQuery.fetchNextPage()}
        emptyTitle="No matching locations"
        emptyDescription="Adjust filters or create a new storage location in this warehouse."
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? `Edit location ${editing.code}` : 'Create storage location'}
        description={
          editing
            ? `Version ${editing.version} · Location codes are immutable.`
            : `In warehouse ${activeWarehouse?.code}`
        }
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {conflict ? <ConflictBanner onReload={reloadEditing} /> : null}
          <ErrorSummary message={errorMessage} focusKey={focusKey} />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="loc-code" label="Code" error={fieldErrors.code} required>
              <input
                id="loc-code"
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="A-01-01"
                className={`${INPUT_CLASSES} font-mono ${fieldErrors.code ? INPUT_ERROR_CLASSES : ''}`}
              />
            </FormField>
            <FormField id="loc-type" label="Location type" error={fieldErrors.type} required>
              <select
                id="loc-type"
                value={type}
                onChange={(e) => setType(e.target.value)}
                className={INPUT_CLASSES}
              >
                {(typesQuery.data?.items ?? []).map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.code} — {t.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>

          <FormField id="loc-zone" label="Zone">
            <select
              id="loc-zone"
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
              className={INPUT_CLASSES}
            >
              <option value="">No zone assigned</option>
              {(zonesQuery.data?.items ?? []).map((z) => (
                <option key={z.id} value={z.id}>
                  {z.code} ({z.type})
                </option>
              ))}
            </select>
          </FormField>

          <fieldset className="rounded-md border border-line p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Coordinates (optional)</legend>
            <div className="mt-1 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <FormField id="loc-aisle" label="Aisle">
                <input id="loc-aisle" type="text" value={aisle} onChange={(e) => setAisle(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
              </FormField>
              <FormField id="loc-bay" label="Bay">
                <input id="loc-bay" type="text" value={bay} onChange={(e) => setBay(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
              </FormField>
              <FormField id="loc-level" label="Level">
                <input id="loc-level" type="text" value={level} onChange={(e) => setLevel(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
              </FormField>
              <FormField id="loc-position" label="Position">
                <input id="loc-position" type="text" value={position} onChange={(e) => setPosition(e.target.value)} className={`${INPUT_CLASSES} font-mono`} />
              </FormField>
            </div>
          </fieldset>

          <fieldset className="rounded-md border border-line p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Capacity (optional)</legend>
            <div className="mt-1 grid grid-cols-2 gap-3">
              <FormField id="loc-maxUnits" label="Max units">
                <input id="loc-maxUnits" type="number" min="0" step="1" value={maxUnits} onChange={(e) => setMaxUnits(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
              </FormField>
              <FormField id="loc-maxLpns" label="Max LPNs">
                <input id="loc-maxLpns" type="number" min="0" step="1" value={maxLpns} onChange={(e) => setMaxLpns(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
              </FormField>
              <FormField id="loc-maxWeight" label="Max weight">
                <input id="loc-maxWeight" type="number" min="0" step="0.01" value={maxWeight} onChange={(e) => setMaxWeight(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
              </FormField>
              <FormField id="loc-maxVolume" label="Max volume">
                <input id="loc-maxVolume" type="number" min="0" step="0.01" value={maxVolume} onChange={(e) => setMaxVolume(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
              </FormField>
            </div>
          </fieldset>

          <fieldset className="rounded-md border border-line p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Storage classes</legend>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {(classesQuery.data?.items ?? []).map((cls) => (
                <label
                  key={cls.code}
                  className="flex min-h-10 cursor-pointer items-center gap-2 rounded border border-line bg-paper px-2.5 text-xs font-medium text-ink"
                >
                  <input
                    type="checkbox"
                    checked={selectedClasses.includes(cls.code)}
                    onChange={() => toggleClass(cls.code)}
                    className="size-4 accent-green"
                  />
                  <span>
                    <span className="font-mono font-semibold">{cls.code}</span> · {cls.name}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {editing ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField id="loc-status" label="Operational status">
                <select
                  id="loc-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as LocationStatus)}
                  className={INPUT_CLASSES}
                >
                  {LOCATION_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </FormField>
              <div className="flex items-end">
                <label className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-md border border-line bg-paper px-3">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="size-4 accent-green"
                  />
                  <span className="text-sm font-medium text-ink">Active</span>
                </label>
              </div>
            </div>
          ) : null}

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={saveMutation.isPending}>
              {editing ? 'Save changes' : 'Create location'}
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
