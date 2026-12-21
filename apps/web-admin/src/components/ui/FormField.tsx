import type { ReactNode } from 'react'

export const INPUT_CLASSES =
  'min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 transition-colors hover:border-green/60 focus:border-green disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-muted'

export const INPUT_ERROR_CLASSES = 'border-danger-fg focus:border-danger-fg'

export function FormField({
  id,
  label,
  hint,
  error,
  required = false,
  children,
}: {
  id: string
  label: string
  hint?: string
  error?: string
  required?: boolean
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold tracking-[0.01em] text-ink">
        {label}
        {required ? (
          <span className="ml-1 text-danger-fg" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger-fg">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
