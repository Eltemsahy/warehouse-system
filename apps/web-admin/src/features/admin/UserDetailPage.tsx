import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Building2,
  KeyRound,
  LogOut,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  assignUserRole,
  getUser,
  getUserAccess,
  getUserRoles,
  getUserWarehouses,
  grantUserWarehouse,
  listRoles,
  removeUserRole,
  revokeUserSessions,
  revokeUserWarehouse,
  setUserPassword,
  updateUser,
  USER_STATUSES,
  type UserStatus,
} from '../../api/endpoints/identity'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ConflictBanner } from '../../components/ui/ConflictBanner'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { Modal } from '../../components/ui/Modal'
import { PageHeader } from '../../components/ui/PageHeader'
import { useToast } from '../../components/ui/toast-context'
import { useWarehouse } from '../../warehouse/warehouse-context'

interface ProfileDraft {
  displayName: string
  email: string
  locale: string
  status: UserStatus
}

export function UserDetailPage() {
  const { id = '' } = useParams()
  const { me, refreshMe } = useAuth()
  const { warehouses } = useWarehouse()
  const { push } = useToast()
  const queryClient = useQueryClient()

  const canManageUsers = can(me?.access, PERMISSIONS.IDENTITY_USERS_MANAGE)
  const canManageAccess = can(me?.access, PERMISSIONS.IDENTITY_ACCESS_MANAGE)
  const isSelf = me?.user.id === id

  const [draft, setDraft] = useState<ProfileDraft | null>(null)
  const [conflict, setConflict] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({})

  const [passwordOpen, setPasswordOpen] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)

  const [revokeOpen, setRevokeOpen] = useState(false)
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('')
  const [pendingRole, setPendingRole] = useState<string | null>(null)
  const [pendingWarehouse, setPendingWarehouse] = useState<string | null>(null)

  const userQuery = useQuery({
    queryKey: ['identity', 'user', id],
    queryFn: ({ signal }) => getUser(id, signal),
    enabled: Boolean(id),
  })

  const rolesCatalogQuery = useQuery({
    queryKey: ['identity', 'roles'],
    queryFn: ({ signal }) => listRoles(signal),
  })

  const userRolesQuery = useQuery({
    queryKey: ['identity', 'user', id, 'roles'],
    queryFn: ({ signal }) => getUserRoles(id, signal),
    enabled: Boolean(id),
  })

  const userWarehousesQuery = useQuery({
    queryKey: ['identity', 'user', id, 'warehouses'],
    queryFn: ({ signal }) => getUserWarehouses(id, signal),
    enabled: Boolean(id),
  })

  const userAccessQuery = useQuery({
    queryKey: ['identity', 'user', id, 'access'],
    queryFn: ({ signal }) => getUserAccess(id, signal),
    enabled: Boolean(id),
  })

  function invalidateAll() {
    setConflict(false)
    queryClient.invalidateQueries({ queryKey: ['identity', 'users'] })
    queryClient.invalidateQueries({ queryKey: ['identity', 'user', id] })
    if (isSelf) void refreshMe()
  }

  const updateMutation = useMutation({
    mutationFn: (payload: {
      version: number
      displayName?: string
      email?: string | null
      locale?: string
      status?: UserStatus
    }) => updateUser(id, payload),
    onSuccess: () => {
      setDraft(null)
      setActionError(null)
      setFieldErrors({})
      push('User profile updated.')
      invalidateAll()
    },
    onError: (err) => {
      if (err instanceof ApiError && err.isConflict) {
        setConflict(true)
        setActionError(null)
      } else if (err instanceof ApiError) {
        setActionError(err.message)
        setFieldErrors(err.fieldErrors)
      } else {
        setActionError('Failed to update user.')
      }
    },
  })

  const passwordMutation = useMutation({
    mutationFn: () => setUserPassword(id, newPassword),
    onSuccess: () => {
      setPasswordOpen(false)
      setNewPassword('')
      setPasswordError(null)
      push('Password reset. Existing sessions were signed out.')
      invalidateAll()
    },
    onError: (err) => {
      setPasswordError(err instanceof ApiError ? err.message : 'Failed to reset password.')
    },
  })

  const revokeSessionsMutation = useMutation({
    mutationFn: () => revokeUserSessions(id),
    onSuccess: () => {
      setRevokeOpen(false)
      setActionError(null)
      push('All active sessions revoked.')
      if (isSelf) void refreshMe()
    },
    onError: (err) => {
      setRevokeOpen(false)
      setActionError(err instanceof ApiError ? err.message : 'Failed to revoke sessions.')
    },
  })

  const assignRoleMutation = useMutation({
    mutationFn: (roleCode: string) => assignUserRole(id, roleCode),
    onMutate: (roleCode) => {
      setPendingRole(roleCode)
      setActionError(null)
    },
    onSuccess: (_data, roleCode) => {
      push(`Assigned role ${roleCode}.`)
      invalidateAll()
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Failed to assign role.')
    },
    onSettled: () => setPendingRole(null),
  })

  const removeRoleMutation = useMutation({
    mutationFn: (roleCode: string) => removeUserRole(id, roleCode),
    onMutate: (roleCode) => {
      setPendingRole(roleCode)
      setActionError(null)
    },
    onSuccess: (_data, roleCode) => {
      push(`Removed role ${roleCode}.`)
      invalidateAll()
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Failed to remove role.')
    },
    onSettled: () => setPendingRole(null),
  })

  const grantWarehouseMutation = useMutation({
    mutationFn: (warehouseId: string) => grantUserWarehouse(id, warehouseId),
    onMutate: (warehouseId) => {
      setPendingWarehouse(warehouseId)
      setActionError(null)
    },
    onSuccess: () => {
      setSelectedWarehouseId('')
      push('Warehouse access granted.')
      invalidateAll()
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Failed to grant warehouse access.')
    },
    onSettled: () => setPendingWarehouse(null),
  })

  const revokeWarehouseMutation = useMutation({
    mutationFn: (warehouseId: string) => revokeUserWarehouse(id, warehouseId),
    onMutate: (warehouseId) => {
      setPendingWarehouse(warehouseId)
      setActionError(null)
    },
    onSuccess: () => {
      push('Warehouse access revoked.')
      invalidateAll()
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Failed to revoke warehouse access.')
    },
    onSettled: () => setPendingWarehouse(null),
  })

  if (userQuery.isLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-line bg-surface" />
  }

  if (userQuery.isError || !userQuery.data) {
    return (
      <section className="card-elevated rounded-xl border border-line bg-surface p-8 text-center">
        <h1 className="font-display text-lg font-bold text-ink">User not found</h1>
        <Link
          to="/app/admin/users"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-line-strong px-4 text-sm font-semibold text-ink no-underline"
        >
          Back to Users
        </Link>
      </section>
    )
  }

  const user = userQuery.data
  const currentDraft: ProfileDraft = draft ?? {
    displayName: user.displayName,
    email: user.email ?? '',
    locale: user.locale,
    status: user.status,
  }

  const normalizedEmail = currentDraft.email.trim() ? currentDraft.email.trim() : null
  const hasProfileChanges =
    currentDraft.displayName.trim() !== user.displayName ||
    normalizedEmail !== user.email ||
    currentDraft.locale.trim() !== user.locale ||
    currentDraft.status !== user.status

  function patchDraft(patch: Partial<ProfileDraft>) {
    setDraft({ ...currentDraft, ...patch })
  }

  function handleSaveProfile(e: FormEvent) {
    e.preventDefault()
    if (!hasProfileChanges) return
    const body: {
      version: number
      displayName?: string
      email?: string | null
      locale?: string
      status?: UserStatus
    } = { version: user.version }
    if (currentDraft.displayName.trim() !== user.displayName) {
      body.displayName = currentDraft.displayName.trim()
    }
    if (normalizedEmail !== user.email) {
      body.email = normalizedEmail
    }
    if (currentDraft.locale.trim() !== user.locale) {
      body.locale = currentDraft.locale.trim()
    }
    if (currentDraft.status !== user.status) {
      body.status = currentDraft.status
    }
    updateMutation.mutate(body)
  }

  const allRoles = rolesCatalogQuery.data?.items ?? []
  const assignedRoleCodes = new Set((userRolesQuery.data?.items ?? []).map((r) => r.code))
  const grantedWarehouseIds = userWarehousesQuery.data?.items ?? []
  const grantedSet = new Set(grantedWarehouseIds.map((w) => w.toLowerCase()))
  const grantableWarehouses = warehouses.filter((w) => !grantedSet.has(w.id.toLowerCase()))
  const warehouseById = new Map(warehouses.map((w) => [w.id.toLowerCase(), w]))
  const effectiveWarehouseSelect =
    selectedWarehouseId && grantableWarehouses.some((w) => w.id === selectedWarehouseId)
      ? selectedWarehouseId
      : (grantableWarehouses[0]?.id ?? '')

  const effectiveAccess = userAccessQuery.data
  const groupedPermissions = new Map<string, string[]>()
  for (const perm of effectiveAccess?.permissions ?? []) {
    const cut = perm.lastIndexOf('.')
    const resource = cut > 0 ? perm.slice(0, cut) : 'general'
    const list = groupedPermissions.get(resource) ?? []
    list.push(perm)
    groupedPermissions.set(resource, list)
  }

  return (
    <div className="flex flex-col gap-6">
      <Link
        to="/app/admin/users"
        className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold text-muted no-underline hover:text-green"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Users
      </Link>

      <PageHeader
        eyebrow={`User · ${user.username}`}
        title={user.displayName}
        description={`Created ${new Date(user.createdAt).toLocaleString()} · Updated ${new Date(user.updatedAt).toLocaleString()}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(user.status)} dot>
              {user.status}
            </Badge>
            <span className="font-mono text-xs text-muted tabular-nums">v{user.version}</span>
            {canManageUsers ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setNewPassword('')
                  setPasswordError(null)
                  setPasswordOpen(true)
                }}
              >
                <KeyRound className="size-3.5" aria-hidden="true" />
                Reset password
              </Button>
            ) : null}
            {canManageAccess ? (
              <Button size="sm" variant="danger" onClick={() => setRevokeOpen(true)}>
                <LogOut className="size-3.5" aria-hidden="true" />
                Force sign-out
              </Button>
            ) : null}
          </div>
        }
      />

      {conflict ? (
        <ConflictBanner
          onReload={() => {
            setDraft(null)
            invalidateAll()
          }}
        />
      ) : null}
      {actionError ? <ErrorSummary message={actionError} /> : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.25fr_0.75fr]">
        <div className="flex flex-col gap-6">
          {/* Profile & Status */}
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <h2 className="mb-4 font-display text-base font-bold text-ink">Profile & status</h2>
            <form onSubmit={handleSaveProfile} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField id="edit-display-name" label="Display name" required error={fieldErrors.displayName?.[0]}>
                <input
                  id="edit-display-name"
                  required
                  disabled={!canManageUsers}
                  value={currentDraft.displayName}
                  onChange={(e) => patchDraft({ displayName: e.target.value })}
                  className={INPUT_CLASSES}
                />
              </FormField>

              <FormField id="edit-email" label="Email" error={fieldErrors.email?.[0]}>
                <input
                  id="edit-email"
                  type="email"
                  disabled={!canManageUsers}
                  value={currentDraft.email}
                  onChange={(e) => patchDraft({ email: e.target.value })}
                  placeholder="none"
                  className={INPUT_CLASSES}
                />
              </FormField>

              <FormField id="edit-locale" label="Locale" error={fieldErrors.locale?.[0]}>
                <input
                  id="edit-locale"
                  disabled={!canManageUsers}
                  value={currentDraft.locale}
                  onChange={(e) => patchDraft({ locale: e.target.value })}
                  className={`${INPUT_CLASSES} font-mono`}
                />
              </FormField>

              <FormField id="edit-status" label="Account status" error={fieldErrors.status?.[0]}>
                <select
                  id="edit-status"
                  disabled={!canManageUsers}
                  value={currentDraft.status}
                  onChange={(e) => patchDraft({ status: e.target.value as UserStatus })}
                  className={INPUT_CLASSES}
                >
                  {USER_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </FormField>

              {canManageUsers ? (
                <div className="flex items-center justify-end gap-2 sm:col-span-2">
                  {draft ? (
                    <Button variant="secondary" size="sm" onClick={() => setDraft(null)}>
                      Discard
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!hasProfileChanges}
                    loading={updateMutation.isPending}
                  >
                    Save profile
                  </Button>
                </div>
              ) : null}
            </form>
          </section>

          {/* Role Assignments */}
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="size-4 text-green" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-ink">
                  Roles ({assignedRoleCodes.size})
                </h2>
              </div>
              <Link
                to="/app/admin/roles"
                className="text-xs font-semibold text-green no-underline hover:underline"
              >
                View permission matrix
              </Link>
            </div>
            <ul className="divide-y divide-line">
              {allRoles.map((role) => {
                const assigned = assignedRoleCodes.has(role.code)
                const busy =
                  pendingRole === role.code &&
                  (assignRoleMutation.isPending || removeRoleMutation.isPending)
                return (
                  <li
                    key={role.code}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{role.name}</span>
                        <CodeBadge value={role.code} />
                        {role.allWarehouses ? <Badge tone="info">ALL SITES</Badge> : null}
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{role.description}</p>
                    </div>
                    {canManageAccess ? (
                      assigned ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          onClick={() => removeRoleMutation.mutate(role.code)}
                        >
                          Remove
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          loading={busy}
                          onClick={() => assignRoleMutation.mutate(role.code)}
                        >
                          Assign
                        </Button>
                      )
                    ) : (
                      <Badge tone={assigned ? 'success' : 'neutral'}>
                        {assigned ? 'ASSIGNED' : 'NOT ASSIGNED'}
                      </Badge>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>

          {/* Warehouse Access Grants */}
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <div className="mb-3 flex items-center gap-2">
              <Building2 className="size-4 text-terracotta" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">
                Warehouse access ({grantedWarehouseIds.length})
              </h2>
            </div>

            {effectiveAccess?.allWarehouses ? (
              <p className="mb-4 rounded-lg border border-line bg-forest-tint px-3 py-2 text-xs font-medium text-green-dark">
                This user holds a role with all-warehouse access and can operate in every site
                automatically. Explicit grants below still apply if that role is removed later.
              </p>
            ) : null}

            {canManageAccess && grantableWarehouses.length > 0 ? (
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault()
                  if (effectiveWarehouseSelect) {
                    grantWarehouseMutation.mutate(effectiveWarehouseSelect)
                  }
                }}
                className="mb-4 flex flex-col gap-2 sm:flex-row"
              >
                <label htmlFor="grant-warehouse-select" className="sr-only">
                  Warehouse to grant
                </label>
                <select
                  id="grant-warehouse-select"
                  value={effectiveWarehouseSelect}
                  onChange={(e) => setSelectedWarehouseId(e.target.value)}
                  className={`${INPUT_CLASSES} flex-1`}
                >
                  {grantableWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="submit"
                  size="sm"
                  loading={grantWarehouseMutation.isPending}
                  disabled={!effectiveWarehouseSelect}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  Grant warehouse
                </Button>
              </form>
            ) : null}

            {grantedWarehouseIds.length === 0 ? (
              <p className="text-sm text-muted">No explicit per-warehouse grants.</p>
            ) : (
              <ul className="divide-y divide-line">
                {grantedWarehouseIds.map((whId) => {
                  const wh = warehouseById.get(whId.toLowerCase())
                  const busy = pendingWarehouse === whId && revokeWarehouseMutation.isPending
                  return (
                    <li key={whId} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <CodeBadge value={wh ? wh.code : whId} />
                        <span className="truncate text-sm text-ink">
                          {wh ? wh.name : 'Unknown / stale warehouse grant'}
                        </span>
                      </div>
                      {canManageAccess ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busy}
                          onClick={() => revokeWarehouseMutation.mutate(whId)}
                        >
                          <Trash2 className="size-3.5 text-danger-fg" aria-hidden="true" />
                          Revoke
                        </Button>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Right: Effective Access Summary */}
        <aside className="flex flex-col gap-5">
          <section className="card-elevated rounded-xl border border-line bg-surface p-5">
            <div className="mb-3 flex items-center gap-2">
              <ShieldCheck className="size-4 text-green" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">Effective access</h2>
            </div>

            {user.status === 'DISABLED' ? (
              <p className="rounded-lg border border-danger-fg/20 bg-danger-bg px-3 py-2.5 text-xs font-medium text-danger-fg">
                Account is DISABLED. Effective permissions and warehouse access are empty until
                reactivated.
              </p>
            ) : effectiveAccess ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap gap-2">
                  <Badge tone={effectiveAccess.allWarehouses ? 'info' : 'neutral'}>
                    {effectiveAccess.allWarehouses
                      ? 'ALL WAREHOUSES'
                      : `${effectiveAccess.warehouseIds.length} WAREHOUSE(S)`}
                  </Badge>
                  <Badge tone="success">{effectiveAccess.permissions.length} PERMISSIONS</Badge>
                </div>

                {effectiveAccess.permissions.length === 0 ? (
                  <p className="text-xs text-muted">
                    No permissions granted yet. Assign at least one role.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {Array.from(groupedPermissions.entries()).map(([resource, perms]) => (
                      <div key={resource}>
                        <p className="mb-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.06em] text-muted">
                          {resource}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {perms.map((p) => (
                            <span
                              key={p}
                              className="rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-[11px] text-ink"
                            >
                              {p}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </section>
        </aside>
      </div>

      {/* Reset Password Modal */}
      <Modal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        title={`Reset password for ${user.username}`}
        description={
          isSelf
            ? 'This is your own account. Resetting your password immediately revokes your current session.'
            : 'All active sessions for this user will be signed out immediately.'
        }
        size="sm"
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (newPassword) passwordMutation.mutate()
          }}
          className="flex flex-col gap-4"
        >
          {passwordError ? <ErrorSummary message={passwordError} /> : null}
          <FormField
            id="reset-new-password"
            label="New password"
            required
            hint="At least 10 characters and must not match the username."
          >
            <input
              id="reset-new-password"
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              className={INPUT_CLASSES}
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setPasswordOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="accent" loading={passwordMutation.isPending}>
              Reset password
            </Button>
          </div>
        </form>
      </Modal>

      {/* Force Sign-Out Modal */}
      <Modal
        open={revokeOpen}
        onClose={() => setRevokeOpen(false)}
        title={`Force sign-out ${user.username}?`}
        description={
          isSelf
            ? 'Warning: this is your own account. You will be signed out immediately and redirected to Sign In.'
            : 'Every active bearer session for this user will be revoked immediately.'
        }
        size="sm"
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRevokeOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={revokeSessionsMutation.isPending}
            onClick={() => revokeSessionsMutation.mutate()}
          >
            Revoke all sessions
          </Button>
        </div>
      </Modal>
    </div>
  )
}
