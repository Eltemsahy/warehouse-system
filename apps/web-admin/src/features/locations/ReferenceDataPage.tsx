import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import {
  createLocationType,
  createStorageClass,
  listLocationTypes,
  listStorageClasses,
  type LocationType,
  type StorageClass,
} from '../../api/endpoints/locations'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

export function ReferenceDataPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.LOCATIONS_MANAGE)

  const typesQuery = useQuery({
    queryKey: ['locations', 'types'],
    queryFn: ({ signal }) => listLocationTypes(signal),
  })
  const classesQuery = useQuery({
    queryKey: ['locations', 'storage-classes'],
    queryFn: ({ signal }) => listStorageClasses(signal),
  })

  // Location Type modal
  const [typeModal, setTypeModal] = useState(false)
  const [tCode, setTCode] = useState('')
  const [tName, setTName] = useState('')
  const [isPickable, setIsPickable] = useState(true)
  const [isStorable, setIsStorable] = useState(true)
  const [isStaging, setIsStaging] = useState(false)
  const [tError, setTError] = useState<string | null>(null)

  // Storage Class modal
  const [classModal, setClassModal] = useState(false)
  const [cCode, setCCode] = useState('')
  const [cName, setCName] = useState('')
  const [cError, setCError] = useState<string | null>(null)

  const createTypeMutation = useMutation({
    mutationFn: () =>
      createLocationType({
        code: tCode.trim(),
        name: tName.trim(),
        isPickable,
        isStorable,
        isStaging,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['locations', 'types'] })
      push(`Created location type ${created.code}.`)
      setTypeModal(false)
      setTCode('')
      setTName('')
    },
    onError: (err) => setTError(err instanceof ApiError ? err.message : 'Failed to create type.'),
  })

  const createClassMutation = useMutation({
    mutationFn: () => createStorageClass({ code: cCode.trim(), name: cName.trim() }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['locations', 'storage-classes'] })
      push(`Created storage class ${created.code}.`)
      setClassModal(false)
      setCCode('')
      setCName('')
    },
    onError: (err) => setCError(err instanceof ApiError ? err.message : 'Failed to create class.'),
  })

  function submitType(e: FormEvent) {
    e.preventDefault()
    if (!tCode.trim() || !tName.trim()) {
      setTError('Code and name are required.')
      return
    }
    setTError(null)
    createTypeMutation.mutate()
  }

  function submitClass(e: FormEvent) {
    e.preventDefault()
    if (!cCode.trim() || !cName.trim()) {
      setCError('Code and name are required.')
      return
    }
    setCError(null)
    createClassMutation.mutate()
  }

  const typeColumns: ColumnDef<LocationType>[] = [
    { key: 'code', header: 'Code', render: (t) => <CodeBadge value={t.code} /> },
    { key: 'name', header: 'Name', render: (t) => <span className="font-medium text-ink">{t.name}</span> },
    {
      key: 'flags',
      header: 'Capabilities',
      render: (t) => (
        <div className="flex flex-wrap gap-1">
          {t.isPickable ? <Badge tone="success">Pickable</Badge> : null}
          {t.isStorable ? <Badge tone="info">Storable</Badge> : null}
          {t.isStaging ? <Badge tone="warn">Staging</Badge> : null}
        </div>
      ),
    },
  ]

  const classColumns: ColumnDef<StorageClass>[] = [
    { key: 'code', header: 'Code', render: (c) => <CodeBadge value={c.code} /> },
    { key: 'name', header: 'Name', render: (c) => <span className="font-medium text-ink">{c.name}</span> },
  ]

  return (
    <div>
      <PageHeader
        eyebrow="Locations · Organisation-wide"
        title="Types & storage classes"
        description="Shared classification tables applied to locations across every warehouse."
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Location types</h2>
            {canManage ? (
              <Button size="sm" variant="secondary" onClick={() => { setTError(null); setTypeModal(true) }}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add type
              </Button>
            ) : null}
          </div>
          <DataTable
            caption="Location types"
            columns={typeColumns}
            rows={typesQuery.data?.items ?? []}
            rowKey={(t) => t.code}
            loading={typesQuery.isLoading}
          />
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Storage classes</h2>
            {canManage ? (
              <Button size="sm" variant="secondary" onClick={() => { setCError(null); setClassModal(true) }}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add class
              </Button>
            ) : null}
          </div>
          <DataTable
            caption="Storage classes"
            columns={classColumns}
            rows={classesQuery.data?.items ?? []}
            rowKey={(c) => c.code}
            loading={classesQuery.isLoading}
          />
        </section>
      </div>

      <Modal open={typeModal} onClose={() => setTypeModal(false)} title="Add location type" size="sm">
        <form onSubmit={submitType} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={tError} />
          <FormField id="lt-code" label="Code" required>
            <input id="lt-code" value={tCode} onChange={(e) => setTCode(e.target.value)} placeholder="FLOWRACK" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="lt-name" label="Name" required>
            <input id="lt-name" value={tName} onChange={(e) => setTName(e.target.value)} placeholder="Flow rack" className={INPUT_CLASSES} />
          </FormField>
          <div className="space-y-2 rounded-md border border-line bg-paper p-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
              <input type="checkbox" checked={isPickable} onChange={(e) => setIsPickable(e.target.checked)} className="size-4 accent-green" />
              Pickable
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
              <input type="checkbox" checked={isStorable} onChange={(e) => setIsStorable(e.target.checked)} className="size-4 accent-green" />
              Storable
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
              <input type="checkbox" checked={isStaging} onChange={(e) => setIsStaging(e.target.checked)} className="size-4 accent-green" />
              Staging area
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTypeModal(false)}>Cancel</Button>
            <Button type="submit" loading={createTypeMutation.isPending}>Create type</Button>
          </div>
        </form>
      </Modal>

      <Modal open={classModal} onClose={() => setClassModal(false)} title="Add storage class" size="sm">
        <form onSubmit={submitClass} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={cError} />
          <FormField id="sc-code" label="Code" required>
            <input id="sc-code" value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="CHILLED" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="sc-name" label="Name" required>
            <input id="sc-name" value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Chilled (2–8 °C)" className={INPUT_CLASSES} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setClassModal(false)}>Cancel</Button>
            <Button type="submit" loading={createClassMutation.isPending}>Create class</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
