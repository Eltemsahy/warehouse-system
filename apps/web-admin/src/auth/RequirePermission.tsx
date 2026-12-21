import { ShieldAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from './auth-context'
import { can, type PermissionCode } from './permissions'

export function RequirePermission({
  permission,
  warehouseId,
  children,
}: {
  permission: PermissionCode | string
  warehouseId?: string
  children: ReactNode
}) {
  const { me } = useAuth()

  if (!can(me?.access, permission, warehouseId)) {
    return (
      <section className="mx-auto max-w-lg rounded-lg border border-line bg-surface p-8 text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-warn-bg text-warn-fg">
          <ShieldAlert className="size-6" aria-hidden="true" />
        </div>
        <h1 className="font-display text-xl font-bold text-ink">Access restricted</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your account does not have the{' '}
          <code className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
            {permission}
          </code>{' '}
          permission required to view this section. Contact an administrator if you need access.
        </p>
        <Link
          to="/app"
          className="mt-6 inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold text-ink no-underline transition-colors hover:border-green hover:text-green"
        >
          Back to Overview
        </Link>
      </section>
    )
  }

  return children
}
