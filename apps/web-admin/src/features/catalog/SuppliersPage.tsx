import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import {
  createSupplier,
  getSupplier,
  listSuppliers,
  SUPPLIER_STATUSES,
  updateSupplier,
  type Supplier,
  type SupplierStatus,
} from '../../api/endpoints/catalog'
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
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

export function SuppliersPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)

  const [statusFilter, setStatusFilter] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [leadTimeDays, setLeadTimeDays] = useState('')
  const [status, setStatus] = useState<SupplierStatus>('ACTIVE')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)

  const query = useInfiniteQuery({
    queryKey: ['catalog', 'suppliers', { statusFilter }],
    queryFn: ({ pageParam, signal }) =>
      listSuppliers(
        {
          status: (statusFilter || undefined) as SupplierStatus | undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
  })

  const rows = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  )

  function openCreate() {
    setEditing(null)
    setCode('')
    setName('')
    setLeadTimeDays('')
    setStatus('ACTIVE')
    setErrorMessage(null)
    setConflict(false)
    setDrawerOpen(true)
  }

  function openEdit(s: Supplier) {
    setEditing(s)
    setCode(s.code)
    setName(s.name)
    setLeadTimeDays(s.leadTimeDays !== null ? String(s.leadTimeDays) : '')
    setStatus(s.status)
    setErrorMessage(null)
    setConflict(false)
    setDrawerOpen(true)
  }

  async function reloadEditing() {
    if (!editing) return
    const latest = await getSupplier(editing.code)
    openEdit(latest)
    push('Reloaded latest supplier.', 'info')
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const lead = leadTimeDays.trim() ? Number.parseInt(leadTimeDays, 10) : null
      if (!editing) {
        return createSupplier({ code: code.trim(), name: name.trim(), leadTimeDays: lead })
      }
      const patch: Parameters<typeof updateSupplier>[1] = { version: editing.version }
      if (name.trim() !== editing.name) patch.name = name.trim()
      if (lead !== editing.leadTimeDays) patch.leadTimeDays = lead
      if (status !== editing.status) patch.status = status
      return updateSupplier(editing.code, patch)
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'suppliers'] })
      push(editing ? `Updated supplier ${saved.code}.` : `Created supplier ${saved.code}.`)
      setDrawerOpen(false)
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict && editing) {
        setConflict(true)
        setErrorMessage(null)
      } else {
        setErrorMessage(err instanceof ApiError ? err.message : 'Could not save supplier.')
      }
    },
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if ((!editing && !code.trim()) || !name.trim()) {
      setErrorMessage('Code and name are required.')
      return
    }
    setErrorMessage(null)
    setConflict(false)
    saveMutation.mutate()
  }

  const columns: ColumnDef<Supplier>[] = [
    { key: 'code', header: 'Code', render: (s) => <CodeBadge value={s.code} copyable /> },
    { key: 'name', header: 'Name', render: (s) => <span className="font-medium text-ink">{s.name}</span> },
    {
      key: 'lead',
      header: 'Lead time',
      align: 'right',
      render: (s) => (
        <span className="font-mono text-xs text-muted tabular-nums">
          {s.leadTimeDays !== null ? `${s.leadTimeDays}d` : '—'}
        </span>
      ),
    },
    { key: 'status', header: 'Status', render: (s) => <Badge tone={statusTone(s.status)}>{s.status}</Badge> },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (s) =>
        canManage ? (
          <Button variant="secondary" size="sm" onClick={() => openEdit(s)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Edit
          </Button>
        ) : null,
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow="Catalog"
        title="Suppliers"
        description="Vendors supplying catalog items and inbound purchase orders."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              New supplier
            </Button>
          ) : null
        }
      />

      <div className="mb-4 max-w-xs rounded-lg border border-line bg-surface p-4">
        <FormField id="sup-filter-status" label="Status">
          <select id="sup-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All statuses</option>
            {SUPPLIER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </FormField>
      </div>

      <DataTable
        caption="Suppliers"
        columns={columns}
        rows={rows}
        rowKey={(s) => s.code}
        loading={query.isLoading}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => query.fetchNextPage()}
        emptyTitle="No suppliers found"
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? `Edit supplier ${editing.code}` : 'Create supplier'}
        description={editing ? `Version ${editing.version}` : 'Codes are immutable after creation.'}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {conflict ? <ConflictBanner onReload={reloadEditing} /> : null}
          <ErrorSummary message={errorMessage} />
          <FormField id="sup-code" label="Code" required>
            <input id="sup-code" value={code} onChange={(e) => setCode(e.target.value)} disabled={Boolean(editing)} placeholder="SUP-ACME" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="sup-name" label="Name" required>
            <input id="sup-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Supply Co." className={INPUT_CLASSES} />
          </FormField>
          <FormField id="sup-lead" label="Lead time (days)" hint="0 to 365 days">
            <input id="sup-lead" type="number" min="0" max="365" step="1" value={leadTimeDays} onChange={(e) => setLeadTimeDays(e.target.value)} className={`${INPUT_CLASSES} font-mono tabular-nums`} />
          </FormField>
          {editing ? (
            <FormField id="sup-status" label="Status">
              <select id="sup-status" value={status} onChange={(e) => setStatus(e.target.value as SupplierStatus)} className={INPUT_CLASSES}>
                {SUPPLIER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </FormField>
          ) : null}
          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>{editing ? 'Save changes' : 'Create supplier'}</Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
