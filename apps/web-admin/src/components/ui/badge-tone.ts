export type BadgeTone = 'success' | 'warn' | 'danger' | 'info' | 'neutral'

export function statusTone(status: string): BadgeTone {
  switch (status) {
    case 'ACTIVE':
    case 'AVAILABLE':
    case 'APPROVED':
    case 'COMPLETED':
    case 'COMPLETE':
    case 'PUTAWAY_COMPLETE':
    case 'RECEIVED':
    case 'PACKED':
    case 'SHIPPED':
    case 'CLOSED':
      return 'success'
    case 'BLOCKED':
    case 'PENDING_APPROVAL':
    case 'STALE':
    case 'ARRIVING':
    case 'RECEIVING':
    case 'ARRIVED':
    case 'ON_HOLD':
    case 'BACKORDERED':
    case 'PICKING':
      return 'warn'
    case 'COUNTING':
    case 'OPEN':
    case 'EXPECTED':
    case 'ANNOUNCED':
    case 'ALLOCATED':
    case 'PICKED':
    case 'RELEASED':
      return 'info'
    case 'INACTIVE':
    case 'DISABLED':
    case 'REJECTED':
    case 'CANCELLED':
      return 'danger'
    default:
      return 'neutral'
  }
}
