import { apiRequest } from '../client'

export interface AuditEntry {
  id: string
  occurredAt: string
  actorId: string | null
  action: string
  entity: string
  entityId: string | null
  before: unknown
  after: unknown
  details: Record<string, unknown> | null
  correlationId: string | null
}

export interface AuditPage {
  items: AuditEntry[]
  nextBefore: string | null
}

export interface AuditQueryParams {
  actorId?: string
  entity?: string
  entityId?: string
  action?: string
  since?: string
  before?: string
  limit?: number
}

export function listAuditEntries(
  params: AuditQueryParams = {},
  signal?: AbortSignal,
): Promise<AuditPage> {
  return apiRequest<AuditPage>('/audit/entries', {
    query: {
      actorId: params.actorId || undefined,
      entity: params.entity || undefined,
      entityId: params.entityId || undefined,
      action: params.action || undefined,
      since: params.since || undefined,
      before: params.before || undefined,
      limit: params.limit,
    },
    signal,
  })
}
