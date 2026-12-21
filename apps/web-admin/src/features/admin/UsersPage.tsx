import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { UserPlus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  createUser,
  listUsers,
  USER_STATUSES,
  type UserAccount,
  type UserStatus,
} from '../../api/endpoints/identity'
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

export function UsersPage() {
  const { me } = useAuth()
  const { push } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const canManage = can(me?.access, PERMISSIONS.IDENTITY_USERS_MANAGE)

  const [statusFilter, setStatusFilter] = useState<UserStatus | ''>('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [locale, setLocale] = useState('en')
  const [password, setPassword] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({})

  const usersQuery = useInfiniteQuery({
    queryKey: ['identity', 'users', statusFilter || 'ALL'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listUsers(
        {
          status: statusFilter || undefined,
          after: pageParam,
          limit: 50,
        },
        signal,
      ),
    getNextPageParam: (lastPage) => lastPage.nextAfter ?? undefined,
  })

  const createMutation = useMutation({
    mutationFn: () =>
      createUser({
        username: username.trim(),
        displayName: displayName.trim(),
        email: email.trim() ? email.trim() : null,
        locale: locale.trim() || 'en',
        password,
      }),
    onSuccess: (created) => {
      setDrawerOpen(false)
      resetForm()
      queryClient.invalidateQueries({ queryKey: ['identity', 'users'] })
      push(`User ${created.username} created.`)
      navigate(`/app/admin/users/${encodeURIComponent(created.id)}`)
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setFormError(err.message)
        setFieldErrors(err.fieldErrors)
      } else {
        setFormError('Failed to create user.')
      }
    },
  })

  function resetForm() {
    setUsername('')
    setDisplayName('')
    setEmail('')
    setLocale('en')
    setPassword('')
    setFormError(null)
    setFieldErrors({})
  }

  function handleCreate(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    setFieldErrors({})
    createMutation.mutate()
  }

  const rows = usersQuery.data?.pages.flatMap((p) => p.items) ?? []

  const columns: ColumnDef<UserAccount>[] = [
    {
      key: 'username',
      header: 'Username',
      render: (u) => (
        <Link
          to={`/app/admin/users/${encodeURIComponent(u.id)}`}
          className="inline-flex items-center gap-2 no-underline hover:opacity-80"
        >
          <CodeBadge value={u.username} />
          {me?.user.id === u.id ? (
            <span className="rounded bg-forest-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold text-green">
              YOU
            </span>
          ) : null}
        </Link>
      ),
    },
    {
      key: 'displayName',
      header: 'Display name',
      render: (u) => <span className="font-medium text-ink">{u.displayName}</span>,
    },
    {
      key: 'email',
      header: 'Email',
      render: (u) => <span className="text-xs text-muted">{u.email ?? '—'}</span>,
    },
    {
      key: 'locale',
      header: 'Locale',
      render: (u) => <span className="font-mono text-xs text-muted">{u.locale}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (u) => (
        <Badge tone={statusTone(u.status)} dot>
          {u.status}
        </Badge>
      ),
    },
    {
      key: 'version',
      header: 'Ver',
      align: 'right',
      render: (u) => <span className="font-mono text-xs text-muted tabular-nums">v{u.version}</span>,
    },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      render: (u) => (
        <Link
          to={`/app/admin/users/${encodeURIComponent(u.id)}`}
          className="text-xs font-semibold text-green no-underline hover:underline"
        >
          Manage
        </Link>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Administration · Identity"
        title="Users"
        description="Manage operator accounts, status, role assignments, warehouse scopes, and active sessions."
        actions={
          canManage ? (
            <Button
              onClick={() => {
                resetForm()
                setDrawerOpen(true)
              }}
            >
              <UserPlus className="size-4" aria-hidden="true" />
              New user
            </Button>
          ) : null
        }
      />

      <div className="card-elevated flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3">
        <span className="px-2 text-xs font-semibold uppercase tracking-[0.06em] text-muted">
          Status
        </span>
        {(['', ...USER_STATUSES] as const).map((status) => {
          const active = statusFilter === status
          return (
            <button
              key={status || 'ALL'}
              type="button"
              onClick={() => setStatusFilter(status)}
              aria-pressed={active}
              className={`min-h-9 cursor-pointer rounded-lg px-3 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-green text-white'
                  : 'bg-paper text-muted hover:bg-surface-subtle hover:text-ink'
              }`}
            >
              {status || 'All'}
            </button>
          )
        })}
      </div>

      {usersQuery.isError ? (
        <ErrorSummary
          message={
            usersQuery.error instanceof ApiError
              ? usersQuery.error.message
              : 'Failed to load users.'
          }
        />
      ) : null}

      <DataTable
        caption="User accounts"
        columns={columns}
        rows={rows}
        rowKey={(u) => u.id}
        loading={usersQuery.isLoading}
        emptyTitle="No users found"
        emptyDescription="No accounts match the selected status filter."
        hasNextPage={usersQuery.hasNextPage}
        isFetchingNextPage={usersQuery.isFetchingNextPage}
        onLoadMore={() => void usersQuery.fetchNextPage()}
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="New user account"
        description="Usernames are permanent once created. Assign roles and warehouse grants after creation."
      >
        <form onSubmit={handleCreate} className="flex flex-col gap-4">
          {formError ? <ErrorSummary message={formError} /> : null}

          <FormField
            id="user-username"
            label="Username"
            required
            hint="3–64 characters: letters, digits, dot, underscore, or hyphen."
            error={fieldErrors.username?.[0]}
          >
            <input
              id="user-username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ops.jane"
              autoComplete="off"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>

          <FormField
            id="user-display-name"
            label="Display name"
            required
            error={fieldErrors.displayName?.[0]}
          >
            <input
              id="user-display-name"
              required
              maxLength={120}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Jane Doe"
              className={INPUT_CLASSES}
            />
          </FormField>

          <FormField
            id="user-email"
            label="Email (optional)"
            error={fieldErrors.email?.[0]}
          >
            <input
              id="user-email"
              type="email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jane@example.com"
              className={INPUT_CLASSES}
            />
          </FormField>

          <FormField
            id="user-locale"
            label="Locale"
            hint="Format like en or ar-EG."
            error={fieldErrors.locale?.[0]}
          >
            <input
              id="user-locale"
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              placeholder="en"
              className={`${INPUT_CLASSES} font-mono`}
            />
          </FormField>

          <FormField
            id="user-password"
            label="Initial password"
            required
            hint="At least 10 characters and must not match the username."
            error={fieldErrors.password?.[0]}
          >
            <input
              id="user-password"
              type="password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className={INPUT_CLASSES}
            />
          </FormField>

          <div className="mt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDrawerOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={createMutation.isPending}>
              Create user
            </Button>
          </div>
        </form>
      </Drawer>
    </div>
  )
}
