import { useQuery } from '@tanstack/react-query'
import { Check, Minus } from 'lucide-react'
import { ApiError } from '../../api/client'
import { listPermissions, listRoles, type PermissionItem } from '../../api/endpoints/identity'
import { Badge } from '../../components/ui/Badge'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { PageHeader } from '../../components/ui/PageHeader'

export function RolesPage() {
  const rolesQuery = useQuery({
    queryKey: ['identity', 'roles'],
    queryFn: ({ signal }) => listRoles(signal),
  })

  const permissionsQuery = useQuery({
    queryKey: ['identity', 'permissions'],
    queryFn: ({ signal }) => listPermissions(signal),
  })

  const roles = rolesQuery.data?.items ?? []
  const permissions = permissionsQuery.data?.items ?? []
  const loading = rolesQuery.isLoading || permissionsQuery.isLoading

  const grouped = new Map<string, PermissionItem[]>()
  for (const perm of permissions) {
    const list = grouped.get(perm.resource) ?? []
    list.push(perm)
    grouped.set(perm.resource, list)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Administration · Access Control"
        title="Roles & permissions"
        description="System roles and permission catalog defined by ADR 0005. Assign roles to individual accounts from the Users screen."
      />

      {rolesQuery.isError || permissionsQuery.isError ? (
        <ErrorSummary
          message={
            rolesQuery.error instanceof ApiError
              ? rolesQuery.error.message
              : permissionsQuery.error instanceof ApiError
                ? permissionsQuery.error.message
                : 'Failed to load roles and permissions.'
          }
        />
      ) : null}

      {/* Role Cards */}
      <section aria-label="System roles" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {loading
          ? Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-28 animate-pulse rounded-xl border border-line bg-surface" />
            ))
          : roles.map((role) => (
              <article
                key={role.code}
                className="card-elevated flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface p-5"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CodeBadge value={role.code} />
                    {role.allWarehouses ? (
                      <Badge tone="info">ALL SITES</Badge>
                    ) : (
                      <Badge tone="neutral">SCOPED</Badge>
                    )}
                  </div>
                  <h2 className="mt-2.5 font-display text-sm font-bold text-ink">{role.name}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{role.description}</p>
                </div>
                <p className="font-mono text-[11px] text-muted tabular-nums">
                  {role.permissions.length} permission(s)
                </p>
              </article>
            ))}
      </section>

      {/* Permission Matrix */}
      <section className="card-elevated overflow-hidden rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-4">
          <h2 className="font-display text-base font-bold text-ink">
            Permission matrix ({permissions.length} permissions × {roles.length} roles)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <caption className="sr-only">Roles and permissions matrix</caption>
            <thead>
              <tr className="border-b border-line bg-surface-subtle">
                <th
                  scope="col"
                  className="sticky left-0 z-10 bg-surface-subtle px-5 py-3 text-[11px] font-bold uppercase tracking-[0.07em] text-muted"
                >
                  Permission
                </th>
                {roles.map((role) => (
                  <th
                    key={role.code}
                    scope="col"
                    className="px-3 py-3 text-center font-mono text-[10px] font-bold uppercase tracking-[0.04em] text-muted whitespace-nowrap"
                    title={role.name}
                  >
                    {role.code}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {Array.from(grouped.entries()).map(([resource, perms]) =>
                perms.map((perm, idx) => (
                  <tr
                    key={perm.code}
                    className={
                      idx === 0
                        ? 'border-t-2 border-line bg-surface hover:bg-surface-subtle/50'
                        : 'hover:bg-surface-subtle/50'
                    }
                  >
                    <th
                      scope="row"
                      className="sticky left-0 z-10 bg-surface px-5 py-2.5 font-mono text-xs font-medium text-ink whitespace-nowrap"
                    >
                      <span className="text-muted">{resource}.</span>
                      <span className="font-semibold text-ink">{perm.action}</span>
                    </th>
                    {roles.map((role) => {
                      const has = role.permissions.includes(perm.code)
                      return (
                        <td key={role.code} className="px-3 py-2.5 text-center">
                          {has ? (
                            <span
                              className="inline-grid size-6 place-items-center rounded-md bg-success-bg text-success-fg"
                              aria-label={`${role.code} has ${perm.code}`}
                            >
                              <Check className="size-3.5" aria-hidden="true" />
                            </span>
                          ) : (
                            <span
                              className="inline-grid size-6 place-items-center text-muted/40"
                              aria-label={`${role.code} does not have ${perm.code}`}
                            >
                              <Minus className="size-3" aria-hidden="true" />
                            </span>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
