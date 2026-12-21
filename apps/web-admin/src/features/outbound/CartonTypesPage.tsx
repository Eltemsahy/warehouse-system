import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import {
  createCartonType,
  listCartonTypes,
  updateCartonType,
  type OutboundCartonType,
} from '../../api/endpoints/outbound'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

export function CartonTypesPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canManage = can(me?.access, PERMISSIONS.OUTBOUND_MANAGE)

  const listQuery = useQuery({
    queryKey: ['outbound', 'carton-types'],
    queryFn: ({ signal }) => listCartonTypes(signal),
  })

  const [createOpen, setCreateOpen] = useState(false)
  const [newCode, setNewCode] = useState('')
  const [newName, setNewName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)

  const [editing, setEditing] = useState<OutboundCartonType | null>(null)
  const [editName, setEditName] = useState('')
  const [editActive, setEditActive] = useState(true)
  const [editConflict, setEditConflict] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const createMutation = useMutation({
    mutationFn: () => createCartonType({ code: newCode.trim().toUpperCase(), name: newName.trim() }),
    onSuccess: (created) => {
      setCreateOpen(false)
      setNewCode('')
      setNewName('')
      setCreateError(null)
      queryClient.invalidateQueries({ queryKey: ['outbound', 'carton-types'] })
      push(`Carton type ${created.code} created.`)
    },
    onError: (err) => {
      setCreateError(err instanceof ApiError ? err.message : 'Failed to create carton type.')
    },
  })

  const updateMutation = useMutation({
    mutationFn: () =>
      updateCartonType(editing!.code, {
        version: editing!.version,
        name: editName.trim(),
        isActive: editActive,
      }),
    onSuccess: (updated) => {
      setEditing(null)
      setEditConflict(false)
      setEditError(null)
      queryClient.invalidateQueries({ queryKey: ['outbound', 'carton-types'] })
      push(`Carton type ${updated.code} updated.`)
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict) {
        setEditConflict(true)
        setEditError(null)
      } else {
        setEditError(err instanceof ApiError ? err.message : 'Failed to update carton type.')
      }
    },
  })

  function openEdit(ct: OutboundCartonType) {
    setEditing(ct)
    setEditName(ct.name)
    setEditActive(ct.isActive)
    setEditConflict(false)
    setEditError(null)
  }

  function reloadAndSyncEdit() {
    setEditConflict(false)
    void listQuery.refetch().then((res) => {
      if (editing && res.data) {
        const fresh = res.data.items.find((c) => c.code === editing.code)
        if (fresh) openEdit(fresh)
      }
    })
  }

  const columns: ColumnDef<OutboundCartonType>[] = [
    {
      key: 'code',
      header: 'Code',
      render: (ct) => <CodeBadge value={ct.code} />,
    },
    {
      key: 'name',
      header: 'Name',
      render: (ct) => <span className="font-medium text-ink">{ct.name}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (ct) => (
        <Badge tone={ct.isActive ? 'success' : 'neutral'} dot>
          {ct.isActive ? 'ACTIVE' : 'INACTIVE'}
        </Badge>
      ),
    },
    {
      key: 'version',
      header: 'Version',
      align: 'right',
      render: (ct) => <span className="font-mono text-xs text-muted tabular-nums">v{ct.version}</span>,
    },
    {
      key: 'actions',
      header: 'Action',
      align: 'right',
      render: (ct) =>
        canManage ? (
          <Button size="sm" variant="ghost" onClick={() => openEdit(ct)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Edit
          </Button>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Outbound · Reference data"
        title="Carton types"
        description="Organisation-wide shipping carton catalog used at packing stations."
        actions={
          canManage ? (
            <Button
              onClick={() => {
                setNewCode('')
                setNewName('')
                setCreateError(null)
                setCreateOpen(true)
              }}
            >
              <Plus className="size-4" aria-hidden="true" />
              New carton type
            </Button>
          ) : null
        }
      />

      {listQuery.isError ? (
        <ErrorSummary
          message={
            listQuery.error instanceof ApiError
              ? listQuery.error.message
              : 'Failed to load carton types.'
          }
        />
      ) : null}

      <DataTable
        caption="Carton types"
        columns={columns}
        rows={listQuery.data?.items ?? []}
        rowKey={(ct) => ct.code}
        loading={listQuery.isLoading}
        emptyTitle="No carton types yet"
        emptyDescription="Add a carton type (e.g. BOX-M) so operators can pack outbound orders."
      />

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create carton type" size="sm">
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (newCode.trim() && newName.trim()) createMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          {createError ? <ErrorSummary message={createError} /> : null}
          <FormField id="ct-code" label="Code" required>
            <input
              id="ct-code"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="BOX-M"
              maxLength={32}
              className={`${INPUT_CLASSES} font-mono uppercase`}
            />
          </FormField>
          <FormField id="ct-name" label="Name" required>
            <input
              id="ct-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Medium Shipping Box"
              maxLength={100}
              className={INPUT_CLASSES}
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={createMutation.isPending}>
              Create
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing ? `Edit ${editing.code}` : 'Edit carton type'}
        size="sm"
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (editing && editName.trim()) updateMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          {editConflict ? <ConflictBanner onReload={reloadAndSyncEdit} /> : null}
          {editError ? <ErrorSummary message={editError} /> : null}
          <FormField id="ct-edit-name" label="Name" required>
            <input
              id="ct-edit-name"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              maxLength={100}
              className={INPUT_CLASSES}
            />
          </FormField>
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
            <input
              type="checkbox"
              checked={editActive}
              onChange={(e) => setEditActive(e.target.checked)}
              className="size-4 accent-green"
            />
            Active (available at packing stations)
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={updateMutation.isPending}>
              Save changes
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
