import type { ReactNode } from 'react'
import type { BadgeTone } from './badge-tone'

const TONE_CLASSES: Record<BadgeTone, string> = {
  success: 'bg-success-bg text-success-fg border-success-fg/25',
  warn: 'bg-warn-bg text-warn-fg border-warn-fg/25',
  danger: 'bg-danger-bg text-danger-fg border-danger-fg/25',
  info: 'bg-forest-tint text-green border-green/25',
  neutral: 'bg-surface-muted text-muted border-line',
}

const DOT_CLASSES: Record<BadgeTone, string> = {
  success: 'bg-success-fg',
  warn: 'bg-warn-fg',
  danger: 'bg-danger-fg',
  info: 'bg-green',
  neutral: 'bg-muted',
}

export function Badge({
  tone = 'neutral',
  dot = false,
  className = '',
  children,
}: {
  tone?: BadgeTone
  dot?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.03em] whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {dot ? <span className={`size-1.5 rounded-full ${DOT_CLASSES[tone]}`} aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
