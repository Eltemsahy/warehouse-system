import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import {
  createWarehouse,
  listWarehouses,
  updateWarehouse,
  WAREHOUSE_STATUSES,
  type Warehouse,
  type WarehouseStatus,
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

export function WarehousesPage() {
  const { me } = useAuth()
  const { activeWarehouseId, setActiveWarehouseId } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.LOCATIONS_MANAGE)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Warehouse | null>(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [timezone, setTimezone] = useState('UTC')
  const [status, setStatus] = useState<WarehouseStatus>('ACTIVE')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [conflict, setConflict] = useState(false)
  const [focusKey, setFocusKey] = useState(0)

  const query = useQuery({
    queryKey: ['locations', 'warehouses'],
    queryFn: ({ signal }) => listWarehouses(signal),
  })

  function openCreate() {
    setEditing(null)
    setCode('')
    setName('')
    setAddress('')
    setTimezone('UTC')
    setStatus('ACTIVE')
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  function openEdit(w: Warehouse) {
    setEditing(w)
    setCode(w.code)
    setName(w.name)
    setAddress(w.address ?? '')
    setTimezone(w.timezone)
    setStatus(w.status)
    setErrorMessage(null)
    setFieldErrors({})
    setConflict(false)
    setDrawerOpen(true)
  }

  function closeDrawer() {
    setDrawerOpen(false)
    setEditing(null)
  }

  async function reloadEditing() {
    if (!editing) return
    const fresh = await queryClient.fetchQuery({
      queryKey: ['locations', 'warehouses'],
      queryFn: ({ signal }) => listWarehouses(signal),
      staleTime: 0,
    })
    const latest = fresh.items.find((item) => item.id === editing.id)
    if (latest) {
      openEdit(latest)
      push('Reloaded latest warehouse record.', 'info')
    }
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!editing) {
        return createWarehouse({
          code: code.trim(),
          name: name.trim(),
          address: address.trim() ? address.trim() : null,
          timezone: timezone.trim() || undefined,
        })
      }
      const patch: Parameters<typeof updateWarehouse>[1] = { version: editing.version }
      if (name.trim() !== editing.name) patch.name = name.trim()
      const nextAddress = address.trim() ? address.trim() : null
      if (nextAddress !== editing.address) patch.address = nextAddress
      if (timezone.trim() !== editing.timezone) patch.timezone = timezone.trim()
      if (status !== editing.status) patch.status = status
      return updateWarehouse(editing.id, patch)
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['locations', 'warehouses'] })
      if (!editing && !activeWarehouseId) {
        setActiveWarehouseId(saved.id)
      }
      push(editing ? `Updated warehouse ${saved.code}.` : `Created warehouse ${saved.code}.`)
      closeDrawer()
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
        setErrorMessage('Could not save warehouse. Please try again.')
      }
      setFocusKey((k) => k + 1)
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const errs: Record<string, string> = {}
    if (!editing && !code.trim()) errs.code = 'Warehouse code is required.'
    if (!name.trim()) errs.name = 'Warehouse name is required.'
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs)
      setErrorMessage(null)
      setFocusKey((k) => k + 1)
      return
    }
    setFieldErrors({})
    setErrorMessage(null)
    setConflict(false)
    saveMutation.mutate()
  }

  const columns: ColumnDef<Warehouse>[] = [
    {
      key: 'code',
      header: 'Code',
      render: (w) => <CodeBadge value={w.code} copyable />,
    },
    {
      key: 'name',
      header: 'Name',
      render: (w) => (
        <div>
          <p className="font-medium text-ink">{w.name}</p>
          {w.address ? <p className="text-xs text-muted">{w.address}</p> : null}
        </div>
      ),
    },
    {
      key: 'timezone',
      header: 'Timezone',
      render: (w) => <span className="font-mono text-xs text-muted">{w.timezone}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (w) => <Badge tone={statusTone(w.status)} dot>{w.status}</Badge>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (w) => (
        <div className="flex items-center justify-end gap-2">
          {activeWarehouseId === w.id ? (
            <Badge tone="info">Active workspace</Badge>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setActiveWarehouseId(w.id)}>
              Use
            </Button>
          )}
          {canManage ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => openEdit(w)}
              aria-label={`Edit warehouse ${w.code}`}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              Edit
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const allWarehouses = query.data?.items ?? []
  const accessibleRows = me?.access.allWarehouses
    ? allWarehouses
    : allWarehouses.filter((w) =>
        me?.access.warehouseIds.some((id) => id.toLowerCase() === w.id.toLowerCase()),
      )

  return (
    <div>
      <PageHeader
        eyebrow="Locations"
        title="Warehouses"
        description="Manage physical sites and select your active warehouse workspace."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New warehouse
            </Button>
          ) : null
        }
      />

      <DataTable
        caption="Warehouses"
        columns={columns}
        rows={accessibleRows}
        rowKey={(w) => w.id}
        loading={query.isLoading}
        emptyTitle="No warehouses available"
        emptyDescription="Create your first warehouse to begin defining zones and storage locations."
        emptyAction={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New warehouse
            </Button>
          ) : null
        }
      />

      <Drawer
        open={drawerOpen}
        onClose={closeDrawer}
        title={editing ? `Edit warehouse ${editing.code}` : 'Create warehouse'}
        description={
          editing
            ? `Version ${editing.version} · Warehouse codes are immutable.`
            : 'Codes are unique organisation-wide and cannot be changed after creation.'
        }
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {conflict ? <ConflictBanner onReload={reloadEditing} /> : null}
          <ErrorSummary
            message={errorMessage}
            items={Object.entries(fieldErrors).map(([k, v]) => ({
              fieldId: `wh-${k}`,
              label: k,
              message: v,
            }))}
            focusKey={focusKey}
          />

          <FormField
            id="wh-code"
            label="Code"
            hint="1–64 chars: letters, digits, ., _, /, -"
            error={fieldErrors.code}
            required
          >
            <input
              id="wh-code"
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={Boolean(editing)}
              placeholder="ALX-1"
              className={`${INPUT_CLASSES} font-mono ${fieldErrors.code ? INPUT_ERROR_CLASSES : ''}`}
            />
          </FormField>

          <FormField id="wh-name" label="Name" error={fieldErrors.name} required>
            <input
              id="wh-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alexandria Distribution Center"
              className={`${INPUT_CLASSES} ${fieldErrors.name ? INPUT_ERROR_CLASSES : ''}`}
            />
          </FormField>

          <FormField id="wh-address" label="Address" error={fieldErrors.address}>
            <textarea
              id="wh-address"
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Optional street address"
              className={`${INPUT_CLASSES} min-h-20 resize-y`}
            />
          </FormField>

          <FormField
            id="wh-timezone"
            label="Timezone"
            hint="IANA timezone name, e.g. Africa/Cairo or UTC"
            error={fieldErrors.timezone}
          >
            <input
              id="wh-timezone"
              type="text"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="UTC"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>

          {editing ? (
            <FormField id="wh-status" label="Status" error={fieldErrors.status}>
              <select
                id="wh-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as WarehouseStatus)}
                className={INPUT_CLASSES}
              >
                {WAREHOUSE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}

          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={closeDrawer}>
              Cancel
            </Button>
            <Button type="submit" loading={saveMutation.isPending}>
              {editing ? 'Save changes' : 'Create warehouse'}
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
