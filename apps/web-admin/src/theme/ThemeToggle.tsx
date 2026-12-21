import { Moon, Sun } from 'lucide-react'
import { useTheme } from './theme'

export function ThemeToggle({ className = '' }: { className?: string }) {
  const { isDark, toggleTheme } = useTheme()
  const label = isDark ? 'Switch to light mode' : 'Switch to dark mode'

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      aria-pressed={isDark}
      title={label}
      className={`grid size-10 shrink-0 cursor-pointer place-items-center rounded-full border border-transparent text-muted transition-colors hover:border-line-strong hover:bg-surface hover:text-ink ${className}`}
    >
      {isDark ? (
        <Sun className="size-4.5" aria-hidden="true" />
      ) : (
        <Moon className="size-4.5" aria-hidden="true" />
      )}
    </button>
  )
}
