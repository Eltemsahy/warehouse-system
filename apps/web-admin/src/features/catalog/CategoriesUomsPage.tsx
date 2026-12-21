import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CornerDownRight, Pencil, Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import {
  createCategory,
  createUom,
  listCategories,
  listUoms,
  renameCategory,
  type Category,
  type Uom,
} from '../../api/endpoints/catalog'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

interface CategoryRow extends Category {
  depth: number
}

function flattenTree(categories: readonly Category[]): CategoryRow[] {
  const byParent = new Map<string | null, Category[]>()
  for (const c of categories) {
    const key = c.parent ?? null
    const list = byParent.get(key) ?? []
    list.push(c)
    byParent.set(key, list)
  }
  const result: CategoryRow[] = []
  function visit(parent: string | null, depth: number) {
    const kids = (byParent.get(parent) ?? []).sort((a, b) => a.code.localeCompare(b.code))
    for (const k of kids) {
      result.push({ ...k, depth })
      visit(k.code, depth + 1)
    }
  }
  visit(null, 0)
  return result
}

export function CategoriesUomsPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)

  const categoriesQuery = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: ({ signal }) => listCategories(signal),
  })
  const uomsQuery = useQuery({
    queryKey: ['catalog', 'uoms'],
    queryFn: ({ signal }) => listUoms(signal),
  })

  const treeRows = useMemo(
    () => flattenTree(categoriesQuery.data?.items ?? []),
    [categoriesQuery.data],
  )

  const [catModal, setCatModal] = useState(false)
  const [editingCat, setEditingCat] = useState<Category | null>(null)
  const [catCode, setCatCode] = useState('')
  const [catName, setCatName] = useState('')
  const [catParent, setCatParent] = useState('')
  const [catError, setCatError] = useState<string | null>(null)

  const [uomModal, setUomModal] = useState(false)
  const [uomCode, setUomCode] = useState('')
  const [uomName, setUomName] = useState('')
  const [uomError, setUomError] = useState<string | null>(null)

  const saveCatMutation = useMutation({
    mutationFn: () =>
      editingCat
        ? renameCategory(editingCat.code, { version: editingCat.version, name: catName.trim() })
        : createCategory({
            code: catCode.trim(),
            name: catName.trim(),
            parent: catParent || null,
          }),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'categories'] })
      push(editingCat ? `Renamed category ${saved.code}.` : `Created category ${saved.code}.`)
      setCatModal(false)
    },
    onError: (err) => setCatError(err instanceof ApiError ? err.message : 'Could not save category.'),
  })

  const createUomMutation = useMutation({
    mutationFn: () => createUom({ code: uomCode.trim(), name: uomName.trim() }),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'uoms'] })
      push(`Created unit ${saved.code}.`)
      setUomModal(false)
      setUomCode('')
      setUomName('')
    },
    onError: (err) => setUomError(err instanceof ApiError ? err.message : 'Could not create UoM.'),
  })

  function openCreateCat() {
    setEditingCat(null)
    setCatCode('')
    setCatName('')
    setCatParent('')
    setCatError(null)
    setCatModal(true)
  }

  function openRenameCat(c: Category) {
    setEditingCat(c)
    setCatCode(c.code)
    setCatName(c.name)
    setCatParent(c.parent ?? '')
    setCatError(null)
    setCatModal(true)
  }

  const catColumns: ColumnDef<CategoryRow>[] = [
    {
      key: 'name',
      header: 'Category',
      render: (c) => (
        <div
          className="flex items-center gap-2"
          style={{ paddingLeft: `${c.depth * 20}px` }}
        >
          {c.depth > 0 ? <CornerDownRight className="size-3.5 text-muted" aria-hidden="true" /> : null}
          <span className="font-medium text-ink">{c.name}</span>
          <CodeBadge value={c.code} />
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (c) =>
        canManage ? (
          <Button variant="secondary" size="sm" onClick={() => openRenameCat(c)}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Rename
          </Button>
        ) : null,
    },
  ]

  const uomColumns: ColumnDef<Uom>[] = [
    { key: 'code', header: 'Code', render: (u) => <CodeBadge value={u.code} /> },
    { key: 'name', header: 'Name', render: (u) => <span className="font-medium text-ink">{u.name}</span> },
  ]

  return (
    <div>
      <PageHeader
        eyebrow="Catalog · Reference"
        title="Categories & units of measure"
        description="Hierarchical product categories and organisation-wide unit definitions."
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.25fr_0.75fr]">
        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Category tree</h2>
            {canManage ? (
              <Button size="sm" variant="secondary" onClick={openCreateCat}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add category
              </Button>
            ) : null}
          </div>
          <DataTable
            caption="Categories"
            columns={catColumns}
            rows={treeRows}
            rowKey={(c) => c.code}
            loading={categoriesQuery.isLoading}
            emptyTitle="No categories yet"
          />
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Units of measure</h2>
            {canManage ? (
              <Button size="sm" variant="secondary" onClick={() => { setUomError(null); setUomModal(true) }}>
                <Plus className="size-3.5" aria-hidden="true" />
                Add UoM
              </Button>
            ) : null}
          </div>
          <DataTable
            caption="Units of measure"
            columns={uomColumns}
            rows={uomsQuery.data?.items ?? []}
            rowKey={(u) => u.code}
            loading={uomsQuery.isLoading}
          />
        </section>
      </div>

      <Modal
        open={catModal}
        onClose={() => setCatModal(false)}
        title={editingCat ? `Rename ${editingCat.code}` : 'Create category'}
        size="sm"
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if ((!editingCat && !catCode.trim()) || !catName.trim()) {
              setCatError('Code and name are required.')
              return
            }
            setCatError(null)
            saveCatMutation.mutate()
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <ErrorSummary message={catError} />
          <FormField id="cat-code" label="Code" required>
            <input id="cat-code" value={catCode} onChange={(e) => setCatCode(e.target.value)} disabled={Boolean(editingCat)} placeholder="ELECTRONICS" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="cat-name" label="Name" required>
            <input id="cat-name" value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Electronics" className={INPUT_CLASSES} />
          </FormField>
          {!editingCat ? (
            <FormField id="cat-parent" label="Parent category (optional)">
              <select id="cat-parent" value={catParent} onChange={(e) => setCatParent(e.target.value)} className={INPUT_CLASSES}>
                <option value="">None (top-level)</option>
                {(categoriesQuery.data?.items ?? []).map((c) => (
                  <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
                ))}
              </select>
            </FormField>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCatModal(false)}>Cancel</Button>
            <Button type="submit" loading={saveCatMutation.isPending}>
              {editingCat ? 'Save name' : 'Create category'}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={uomModal} onClose={() => setUomModal(false)} title="Add unit of measure" size="sm">
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (!uomCode.trim() || !uomName.trim()) {
              setUomError('Code and name are required.')
              return
            }
            setUomError(null)
            createUomMutation.mutate()
          }}
          className="flex flex-col gap-4"
          noValidate
        >
          <ErrorSummary message={uomError} />
          <FormField id="uom-code" label="Code" required>
            <input id="uom-code" value={uomCode} onChange={(e) => setUomCode(e.target.value)} placeholder="BX" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="uom-name" label="Name" required>
            <input id="uom-name" value={uomName} onChange={(e) => setUomName(e.target.value)} placeholder="Box" className={INPUT_CLASSES} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setUomModal(false)}>Cancel</Button>
            <Button type="submit" loading={createUomMutation.isPending}>Create UoM</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
