import { RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from './Button'

export function ConflictBanner({
  message = 'This record was updated by someone else while you were editing it.',
  onReload,
  reloading = false,
}: {
  message?: string
  onReload: () => void
  reloading?: boolean
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warn-fg/25 bg-warn-bg p-3.5 text-warn-fg"
    >
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="text-xs leading-relaxed">
          <p className="font-semibold">Version conflict (409)</p>
          <p>{message}</p>
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={onReload} loading={reloading}>
        <RefreshCw className="size-3.5" aria-hidden="true" />
        Reload latest
      </Button>
    </div>
  )
}
