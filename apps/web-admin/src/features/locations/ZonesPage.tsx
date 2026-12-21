import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  createZone,
  listZones,
  updateZone,
  ZONE_TYPES,
  type Zone,
  type ZoneType,
} from '../../api/endpoints/locations'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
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

export function ZonesPage() {
  const { me } = useAuth()
  const { activeWarehouse, activeWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = activeWarehouseId
    ? can(me?.access, PERMISSIONS.LOCATIONS_MANAGE, activeWarehouseId)
    : false

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Zone | null>(null)
  const [code, setCode] = useState('')
  const [type, setType] = useState<ZoneType>('STORAGE')
  const [isActive, setIsActive] = useState(true)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [conflict, setConflict] = useState(false)
  const [focusKey, setFocusKey] = useState(0)

  const query = useQuery({
    queryKey: ['locations', activeWarehouseId, 'zones'],
    queryFn: ({ signal }) => listZones(activeWarehouseId!, signal),
    enabled: Boolean(activeWarehouseId),
  })

  function openCreate() {
    setEditing(null)
    setCode('')
    setType('STORAGE')
    setIsActive(true)
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  function openEdit(z: Zone) {
    setEditing(z)
    setCode(z.code)
    setType(z.type)
    setIsActive(z.isActive)
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  async function reloadEditing() {
    if (!editing || !activeWarehouseId) return
    const fresh = await queryClient.fetchQuery({
      queryKey: ['locations', activeWarehouseId, 'zones'],
      queryFn: ({ signal }) => listZones(activeWarehouseId, signal),
      staleTime: 0,
    })
    const latest = fresh.items.find((z) => z.id === editing.id)
    if (latest) {
      openEdit(latest)
      push('Reloaded latest zone record.', 'info')
    }
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!activeWarehouseId) throw new Error('No active warehouse selected')
      if (!editing) {
        return createZone(activeWarehouseId, { code: code.trim(), type })
      }
      const patch: { version: number; type?: ZoneType; isActive?: boolean } = {
        version: editing.version,
      }
      if (type !== editing.type) patch.type = type
      if (isActive !== editing.isActive) patch.isActive = isActive
      return updateZone(activeWarehouseId, editing.id, patch)
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['locations', activeWarehouseId, 'zones'] })
      push(editing ? `Updated zone ${saved.code}.` : `Created zone ${saved.code}.`)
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
        setErrorMessage('Could not save zone. Please try again.')
      }
      setFocusKey((k) => k + 1)
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!editing && !code.trim()) {
      setFieldErrors({ code: 'Zone code is required.' })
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
          Zones belong to a specific warehouse. Choose or create one to continue.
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

  const columns: ColumnDef<Zone>[] = [
    { key: 'code', header: 'Code', render: (z) => <CodeBadge value={z.code} copyable /> },
    { key: 'type', header: 'Type', render: (z) => <Badge tone="info">{z.type}</Badge> },
    {
      key: 'active',
      header: 'Status',
      render: (z) => (
        <Badge tone={z.isActive ? 'success' : 'danger'}>{z.isActive ? 'ACTIVE' : 'RETIRED'}</Badge>
      ),
    },
    {
      key: 'version',
      header: 'Version',
      render: (z) => <span className="font-mono text-xs text-muted tabular-nums">v{z.version}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (z) =>
        canManage ? (
          <Button variant="secondary" size="sm" onClick={() => openEdit(z)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Edit
          </Button>
        ) : null,
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow={activeWarehouse ? `${activeWarehouse.code} · Zones` : 'Zones'}
        title="Warehouse zones"
        description="Logical areas such as receiving, bulk storage, picking, packing, and shipping."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New zone
            </Button>
          ) : null
        }
      />

      <DataTable
        caption="Warehouse zones"
        columns={columns}
        rows={query.data?.items ?? []}
        rowKey={(z) => z.id}
        loading={query.isLoading}
        emptyTitle="No zones defined"
        emptyDescription={`Create zones for ${activeWarehouse?.name ?? 'this warehouse'} to group your storage locations.`}
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? `Edit zone ${editing.code}` : 'Create zone'}
        description={editing ? `Version ${editing.version}` : `In warehouse ${activeWarehouse?.code}`}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {conflict ? <ConflictBanner onReload={reloadEditing} /> : null}
          <ErrorSummary message={errorMessage} focusKey={focusKey} />

          <FormField id="zone-code" label="Zone code" error={fieldErrors.code} required>
            <input
              id="zone-code"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={Boolean(editing)}
              placeholder="PICK"
              className={`${INPUT_CLASSES} font-mono ${fieldErrors.code ? INPUT_ERROR_CLASSES : ''}`}
            />
          </FormField>

          <FormField id="zone-type" label="Zone type" required>
            <select
              id="zone-type"
              value={type}
              onChange={(e) => setType(e.target.value as ZoneType)}
              className={INPUT_CLASSES}
            >
              {ZONE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </FormField>

          {editing ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-line bg-paper px-3">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="size-4 accent-green"
              />
              <span className="text-sm font-medium text-ink">Active (uncheck to retire zone)</span>
            </label>
          ) : null}

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={saveMutation.isPending}>
              {editing ? 'Save changes' : 'Create zone'}
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
