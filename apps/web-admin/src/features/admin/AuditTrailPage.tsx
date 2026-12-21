import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { FileSearch, RotateCcw } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { listAuditEntries, type AuditEntry } from '../../api/endpoints/audit'
import { listUsers } from '../../api/endpoints/identity'
import { useAuth } from '../../auth/auth-context'
import { can, PERMISSIONS } from '../../auth/permissions'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { DataTable, type ColumnDef } from '../../components/ui/DataTable'
import { Drawer } from '../../components/ui/Drawer'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'

interface AppliedFilters {
  entity: string
  action: string
  entityId: string
  actorId: string
  sinceLocal: string
}

const EMPTY_FILTERS: AppliedFilters = {
  entity: '',
  action: '',
  entityId: '',
  actorId: '',
  sinceLocal: '',
}

function methodTone(action: string): 'success' | 'info' | 'warn' | 'danger' | 'neutral' {
  if (action.startsWith('POST ')) return 'success'
  if (action.startsWith('PATCH ') || action.startsWith('PUT ')) return 'info'
  if (action.startsWith('DELETE ')) return 'danger'
  return 'neutral'
}

export function AuditTrailPage() {
  const { me } = useAuth()
  const canReadUsers = can(me?.access, PERMISSIONS.IDENTITY_USERS_READ)

  const [draft, setDraft] = useState<AppliedFilters>(EMPTY_FILTERS)
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS)
  const [selected, setSelected] = useState<AuditEntry | null>(null)

  const usersLookupQuery = useQuery({
    queryKey: ['identity', 'users', 'audit-lookup'],
    queryFn: ({ signal }) => listUsers({ limit: 200 }, signal),
    enabled: canReadUsers,
  })

  const sinceIso = applied.sinceLocal ? new Date(applied.sinceLocal).toISOString() : undefined

  const auditQuery = useInfiniteQuery({
    queryKey: ['audit', 'entries', applied],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      listAuditEntries(
        {
          entity: applied.entity.trim() || undefined,
          action: applied.action.trim() || undefined,
          entityId: applied.entityId.trim() || undefined,
          actorId: applied.actorId.trim() || undefined,
          since: sinceIso,
          before: pageParam,
          limit: 50,
        },
        signal,
      ),
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
  })

  const actorNameById = new Map(
    (usersLookupQuery.data?.items ?? []).map((u) => [u.id, u.username]),
  )

  const rows = auditQuery.data?.pages.flatMap((p) => p.items) ?? []

  function handleApply(e: FormEvent) {
    e.preventDefault()
    setApplied({ ...draft })
  }

  function handleClear() {
    setDraft(EMPTY_FILTERS)
    setApplied(EMPTY_FILTERS)
  }

  const columns: ColumnDef<AuditEntry>[] = [
    {
      key: 'occurredAt',
      header: 'Timestamp',
      render: (e) => (
        <span className="font-mono text-xs text-muted tabular-nums whitespace-nowrap">
          {new Date(e.occurredAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      render: (e) => <Badge tone={methodTone(e.action)}>{e.action}</Badge>,
    },
    {
      key: 'entity',
      header: 'Entity',
      render: (e) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <CodeBadge value={e.entity} />
          {e.entityId ? (
            <span className="font-mono text-xs text-muted">{e.entityId}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actorId',
      header: 'Actor',
      render: (e) => {
        if (!e.actorId) return <span className="text-xs text-muted">system</span>
        const username = actorNameById.get(e.actorId)
        return (
          <span className="font-mono text-xs text-ink" title={e.actorId}>
            {username ?? `${e.actorId.slice(0, 8)}…`}
          </span>
        )
      },
    },
    {
      key: 'inspect',
      header: 'Details',
      align: 'right',
      render: (e) => (
        <Button size="sm" variant="ghost" onClick={() => setSelected(e)}>
          <FileSearch className="size-3.5" aria-hidden="true" />
          Inspect
        </Button>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Administration · Compliance"
        title="Audit trail"
        description="Append-only record of every successful mutation (ADR 0008), newest first."
      />

      <form
        onSubmit={handleApply}
        className="card-elevated grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        <FormField id="audit-entity" label="Entity">
          <input
            id="audit-entity"
            value={draft.entity}
            onChange={(e) => setDraft((d) => ({ ...d, entity: e.target.value }))}
            placeholder="users, warehouses, orders"
            className={`${INPUT_CLASSES} font-mono`}
          />
        </FormField>

        <FormField id="audit-action" label="Action">
          <input
            id="audit-action"
            value={draft.action}
            onChange={(e) => setDraft((d) => ({ ...d, action: e.target.value }))}
            placeholder="POST /identity/users"
            className={`${INPUT_CLASSES} font-mono`}
          />
        </FormField>

        <FormField id="audit-entity-id" label="Entity ID">
          <input
            id="audit-entity-id"
            value={draft.entityId}
            onChange={(e) => setDraft((d) => ({ ...d, entityId: e.target.value }))}
            placeholder="code or UUID"
            className={`${INPUT_CLASSES} font-mono`}
          />
        </FormField>

        <FormField id="audit-actor" label="Actor">
          {canReadUsers && (usersLookupQuery.data?.items.length ?? 0) > 0 ? (
            <select
              id="audit-actor"
              value={draft.actorId}
              onChange={(e) => setDraft((d) => ({ ...d, actorId: e.target.value }))}
              className={INPUT_CLASSES}
            >
              <option value="">Any actor</option>
              {usersLookupQuery.data!.items.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.username} ({u.displayName})
                </option>
              ))}
            </select>
          ) : (
            <input
              id="audit-actor"
              value={draft.actorId}
              onChange={(e) => setDraft((d) => ({ ...d, actorId: e.target.value }))}
              placeholder="Actor UUID"
              className={`${INPUT_CLASSES} font-mono`}
            />
          )}
        </FormField>

        <FormField id="audit-since" label="Since">
          <input
            id="audit-since"
            type="datetime-local"
            value={draft.sinceLocal}
            onChange={(e) => setDraft((d) => ({ ...d, sinceLocal: e.target.value }))}
            className={INPUT_CLASSES}
          />
        </FormField>

        <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-5">
          <Button type="button" variant="secondary" size="sm" onClick={handleClear}>
            <RotateCcw className="size-3.5" aria-hidden="true" />
            Clear
          </Button>
          <Button type="submit" size="sm">
            Apply filters
          </Button>
        </div>
      </form>

      {auditQuery.isError ? (
        <ErrorSummary
          message={
            auditQuery.error instanceof ApiError
              ? auditQuery.error.message
              : 'Failed to load audit trail.'
          }
        />
      ) : null}

      <DataTable
        caption="Audit trail entries"
        columns={columns}
        rows={rows}
        rowKey={(e) => e.id}
        loading={auditQuery.isLoading}
        emptyTitle="No audit entries found"
        emptyDescription="Mutations performed by signed-in users appear here automatically."
        hasNextPage={auditQuery.hasNextPage}
        isFetchingNextPage={auditQuery.isFetchingNextPage}
        onLoadMore={() => void auditQuery.fetchNextPage()}
      />

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `Audit entry #${selected.id}` : 'Audit entry'}
        description={selected ? new Date(selected.occurredAt).toLocaleString() : undefined}
      >
        {selected ? (
          <div className="flex flex-col gap-5 text-sm">
            <dl className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-paper p-4 sm:grid-cols-2">
              <div>
                <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted">
                  Action
                </dt>
                <dd className="mt-1 font-mono text-xs font-semibold text-ink">{selected.action}</dd>
              </div>
              <div>
                <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted">
                  Entity
                </dt>
                <dd className="mt-1 font-mono text-xs text-ink">
                  {selected.entity}
                  {selected.entityId ? ` / ${selected.entityId}` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted">
                  Actor ID
                </dt>
                <dd className="mt-1 break-all font-mono text-xs text-ink">
                  {selected.actorId
                    ? `${actorNameById.get(selected.actorId) ? `${actorNameById.get(selected.actorId)} · ` : ''}${selected.actorId}`
                    : 'system'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted">
                  Correlation ID
                </dt>
                <dd className="mt-1 break-all font-mono text-xs text-muted">
                  {selected.correlationId ?? '—'}
                </dd>
              </div>
            </dl>

            {selected.details ? (
              <div>
                <h3 className="mb-1.5 text-xs font-bold uppercase tracking-[0.06em] text-muted">
                  Details
                </h3>
                <pre className="overflow-x-auto rounded-lg border border-line bg-rail p-3.5 font-mono text-xs leading-relaxed text-rail-sage">
                  {JSON.stringify(selected.details, null, 2)}
                </pre>
              </div>
            ) : null}

            {selected.before !== null && selected.before !== undefined ? (
              <div>
                <h3 className="mb-1.5 text-xs font-bold uppercase tracking-[0.06em] text-muted">
                  Before
                </h3>
                <pre className="overflow-x-auto rounded-lg border border-line bg-paper p-3.5 font-mono text-xs leading-relaxed text-ink">
                  {JSON.stringify(selected.before, null, 2)}
                </pre>
              </div>
            ) : null}

            {selected.after !== null && selected.after !== undefined ? (
              <div>
                <h3 className="mb-1.5 text-xs font-bold uppercase tracking-[0.06em] text-muted">
                  After
                </h3>
                <pre className="overflow-x-auto rounded-lg border border-line bg-paper p-3.5 font-mono text-xs leading-relaxed text-ink">
                  {JSON.stringify(selected.after, null, 2)}
                </pre>
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>
    </div>
  )
}
