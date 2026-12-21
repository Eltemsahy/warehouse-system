import { Check, Copy } from 'lucide-react'
import { useState } from 'react'

export function CodeBadge({
  value,
  copyable = false,
  className = '',
}: {
  value: string
  copyable?: boolean
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard may be unavailable in insecure contexts.
    }
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border border-line bg-surface-subtle px-2 py-0.5 font-mono text-xs font-medium text-ink tabular-nums ${className}`}
    >
      <span className="truncate">{value}</span>
      {copyable ? (
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy ${value}`}
          className="cursor-pointer rounded p-0.5 text-muted transition-colors hover:text-green"
        >
          {copied ? (
            <Check className="size-3.5 text-success-fg" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </span>
  )
}
