import { AlertCircle } from 'lucide-react'
import { useEffect, useRef } from 'react'

export interface ErrorSummaryItem {
  fieldId?: string
  label: string
  message: string
}

export function ErrorSummary({
  title = 'Please review the following',
  message,
  items = [],
  focusKey,
}: {
  title?: string
  message?: string | null
  items?: ErrorSummaryItem[]
  /** Increment or change when a new submission fails so focus moves to the summary. */
  focusKey?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const hasContent = Boolean(message) || items.length > 0

  useEffect(() => {
    if (hasContent && focusKey !== undefined && focusKey > 0) {
      ref.current?.focus()
    }
  }, [hasContent, focusKey])

  if (!hasContent) return null

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="flex gap-3 rounded-md border border-danger-fg/25 bg-danger-bg p-3.5 text-sm text-danger-fg"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title}</p>
        {message && items.length === 0 ? <p className="mt-1 text-xs">{message}</p> : null}
        {items.length > 0 ? (
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs">
            {items.map((item) => (
              <li key={`${item.fieldId ?? item.label}-${item.message}`}>
                {item.fieldId ? (
                  <a
                    href={`#${item.fieldId}`}
                    className="font-medium underline underline-offset-2 hover:text-ink"
                  >
                    {item.label}: {item.message}
                  </a>
                ) : (
                  <span>
                    {item.label}: {item.message}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}
