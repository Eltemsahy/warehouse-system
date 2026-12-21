import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, encodeSeg } from '../../api/client'
import {
  createCustomer,
  CUSTOMER_STATUSES,
  listCustomers,
  type Customer,
  type CustomerStatus,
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
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'

export function CustomersPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const canManage = can(me?.access, PERMISSIONS.CATALOG_MANAGE)

  const [statusFilter, setStatusFilter] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [carrier, setCarrier] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const query = useInfiniteQuery({
    queryKey: ['catalog', 'customers', { statusFilter }],
    queryFn: ({ pageParam, signal }) =>
      listCustomers(
        {
          status: (statusFilter || undefined) as CustomerStatus | undefined,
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

  const createMutation = useMutation({
    mutationFn: () =>
      createCustomer({
        code: code.trim(),
        name: name.trim(),
        defaultCarrierService: carrier.trim() || null,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['catalog', 'customers'] })
      push(`Created customer ${created.code}.`)
      setDrawerOpen(false)
      setCode('')
      setName('')
      setCarrier('')
    },
    onError: (err) => setErrorMessage(err instanceof ApiError ? err.message : 'Could not create customer.'),
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!code.trim() || !name.trim()) {
      setErrorMessage('Code and name are required.')
      return
    }
    setErrorMessage(null)
    createMutation.mutate()
  }

  const columns: ColumnDef<Customer>[] = [
    {
      key: 'code',
      header: 'Code',
      render: (c) => (
        <Link to={`/app/catalog/customers/${encodeSeg(c.code)}`} className="no-underline hover:opacity-80">
          <CodeBadge value={c.code} />
        </Link>
      ),
    },
    {
      key: 'name',
      header: 'Name',
      render: (c) => (
        <Link to={`/app/catalog/customers/${encodeSeg(c.code)}`} className="font-medium text-ink no-underline hover:text-green">
          {c.name}
        </Link>
      ),
    },
    {
      key: 'carrier',
      header: 'Default carrier service',
      render: (c) =>
        c.defaultCarrierService ? (
          <span className="font-mono text-xs text-muted">{c.defaultCarrierService}</span>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
    { key: 'status', header: 'Status', render: (c) => <Badge tone={statusTone(c.status)}>{c.status}</Badge> },
    {
      key: 'actions',
      header: 'Details',
      align: 'right',
      render: (c) => (
        <Link
          to={`/app/catalog/customers/${encodeSeg(c.code)}`}
          className="inline-flex min-h-9 items-center rounded-md border border-line-strong px-3 text-xs font-semibold text-ink no-underline hover:border-green hover:text-green"
        >
          Manage
        </Link>
      ),
    },
  ]

  return (
    <div>
      <PageHeader
        eyebrow="Catalog"
        title="Customers"
        description="Outbound customer accounts with ship-to and bill-to addresses."
        actions={
          canManage ? (
            <Button onClick={() => { setErrorMessage(null); setDrawerOpen(true) }}>
              <Plus className="size-4" aria-hidden="true" />
              New customer
            </Button>
          ) : null
        }
      />

      <div className="mb-4 max-w-xs rounded-lg border border-line bg-surface p-4">
        <FormField id="cust-filter-status" label="Status">
          <select id="cust-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={INPUT_CLASSES}>
            <option value="">All statuses</option>
            {CUSTOMER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </FormField>
      </div>

      <DataTable
        caption="Customers"
        columns={columns}
        rows={rows}
        rowKey={(c) => c.code}
        loading={query.isLoading}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => query.fetchNextPage()}
        emptyTitle="No customers found"
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Create customer"
        description="Customer codes are immutable after creation."
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <ErrorSummary message={errorMessage} />
          <FormField id="cust-code" label="Code" required>
            <input id="cust-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="CUST-100" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <FormField id="cust-name" label="Name" required>
            <input id="cust-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Alexandria Trading Co." className={INPUT_CLASSES} />
          </FormField>
          <FormField id="cust-carrier" label="Default carrier service (optional)">
            <input id="cust-carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="GROUND" className={`${INPUT_CLASSES} font-mono`} />
          </FormField>
          <div className="mt-4 flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>Cancel</Button>
            <Button type="submit" loading={createMutation.isPending}>Create customer</Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
