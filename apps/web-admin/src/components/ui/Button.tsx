import { Loader2 } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

type ButtonVariant = 'primary' | 'secondary' | 'accent' | 'danger' | 'ghost'
type ButtonSize = 'sm' | 'md'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  children: ReactNode
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-green text-white border border-transparent shadow-[0_1px_2px_rgb(1_45_29/18%)] hover:bg-green-dark disabled:opacity-60',
  secondary:
    'bg-surface text-ink border border-line-strong hover:border-green hover:bg-surface-subtle/60 hover:text-green disabled:opacity-60',
  accent:
    'bg-terracotta text-white border border-transparent shadow-[0_1px_2px_rgb(164_60_36/20%)] hover:bg-terracotta-hover disabled:opacity-60',
  danger:
    'bg-danger-bg text-danger-fg border border-danger-fg/30 hover:bg-danger-fg/15 disabled:opacity-60',
  ghost:
    'bg-transparent text-muted border border-transparent hover:bg-surface-subtle hover:text-ink disabled:opacity-60',
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-9 px-3 text-xs gap-1.5',
  md: 'min-h-11 px-4 text-sm gap-2',
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex cursor-pointer items-center justify-center rounded-lg font-semibold whitespace-nowrap transition-all duration-150 active:translate-y-px disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  )
}
