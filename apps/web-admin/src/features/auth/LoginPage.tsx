import { ArrowRight, Building2, Clock, Grid3x3, LockKeyhole, ScanBarcode } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { useAuth } from '../../auth/auth-context'
import { Button } from '../../components/ui/Button'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES, INPUT_ERROR_CLASSES } from '../../components/ui/FormField'
import { BrandMark } from '../../components/ui/BrandMark'
import { ThemeToggle } from '../../theme/ThemeToggle'

function safeNextPath(raw: string | null): string {
  if (!raw) return '/app'
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw
  return '/app'
}

export function LoginPage() {
  const { status, login } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const nextPath = safeNextPath(searchParams.get('next'))

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [retrySeconds, setRetrySeconds] = useState<number | null>(null)
  const [focusKey, setFocusKey] = useState(0)

  useEffect(() => {
    if (retrySeconds === null || retrySeconds <= 0) return
    const timer = window.setTimeout(() => {
      setRetrySeconds((prev) => (prev !== null && prev > 1 ? prev - 1 : null))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [retrySeconds])

  if (status === 'authenticated') {
    return <Navigate to={nextPath} replace />
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const nextFieldErrors: Record<string, string> = {}
    if (!username.trim()) nextFieldErrors.username = 'Enter your username.'
    if (!password) nextFieldErrors.password = 'Enter your password.'

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors)
      setErrorMessage(null)
      setFocusKey((k) => k + 1)
      return
    }

    setSubmitting(true)
    setFieldErrors({})
    setErrorMessage(null)
    try {
      await login({ username: username.trim(), password })
      navigate(nextPath, { replace: true })
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          const wait = err.retryAfterSeconds ?? 60
          setRetrySeconds(wait)
          setErrorMessage(`Too many failed attempts. Please wait ${wait} seconds before trying again.`)
        } else if (err.status === 401) {
          setErrorMessage('Invalid username or password.')
        } else {
          setErrorMessage(err.message)
        }
      } else {
        setErrorMessage('Unable to reach the server. Check that the API is running.')
      }
      setPassword('')
      setFocusKey((k) => k + 1)
    } finally {
      setSubmitting(false)
    }
  }

  const summaryItems = Object.entries(fieldErrors).map(([field, message]) => ({
    fieldId: `login-${field}`,
    label: field === 'username' ? 'Username' : 'Password',
    message,
  }))

  const isLocked = retrySeconds !== null && retrySeconds > 0

  return (
    <div className="grid min-h-screen grid-cols-1 bg-paper lg:grid-cols-2">
      {/* Left Architectural Brand Panel (Stitch Editorial Design) */}
      <section className="relative hidden flex-col justify-between overflow-hidden bg-rail p-12 text-white lg:flex xl:p-14">
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full opacity-40"
          viewBox="0 0 720 900"
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <pattern id="cargo-login-grid" width="48" height="48" patternUnits="userSpaceOnUse">
              <path d="M 48 0 L 0 0 0 48" stroke="#2D5A45" strokeWidth="0.75" />
            </pattern>
          </defs>
          <rect width="720" height="900" fill="url(#cargo-login-grid)" />
          <circle cx="580" cy="180" r="140" stroke="#2D5A45" strokeWidth="1.25" />
          <circle cx="580" cy="180" r="220" stroke="#2D5A45" strokeWidth="1.25" />
          <circle cx="580" cy="180" r="300" stroke="#2D5A45" strokeWidth="1" strokeDasharray="6 6" />
          <circle cx="580" cy="180" r="380" stroke="#2D5A45" strokeWidth="1" />
          <circle cx="120" cy="760" r="180" stroke="#2D5A45" strokeWidth="1" />
          <circle cx="120" cy="760" r="260" stroke="#2D5A45" strokeWidth="0.75" strokeDasharray="4 6" />
        </svg>

        <header className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <BrandMark size="lg" />
            <div className="flex flex-col">
              <span className="font-display text-lg font-extrabold tracking-[-0.03em] text-white">
                cargo<span className="text-orange">.</span>
              </span>
              <span className="font-mono text-[11px] tracking-[0.06em] text-rail-sage/85">
                WMS · OPERATIONS
              </span>
            </div>
          </div>
          <span className="rounded-full border border-rail-border bg-rail-container px-3 py-1 font-mono text-[11px] font-medium text-rail-sage">
            ADMIN CONSOLE
          </span>
        </header>

        <div className="relative z-10 my-auto max-w-xl py-12">
          <h2 className="font-display text-[40px] font-bold leading-[1.12] tracking-[-0.03em] text-white text-balance">
            Every bin, every SKU, moving as one.
          </h2>
          <p className="mt-4 max-w-lg text-base leading-relaxed text-rail-sage/90">
            Precision spatial control, master-data governance, and instant barcode verification for
            modern warehouse teams.
          </p>

          <ul className="mt-10 space-y-5">
            <li className="flex items-start gap-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-rail-border bg-rail-container text-rail-sage">
                <Grid3x3 className="size-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-display text-sm font-semibold text-white">Zone & bin topology</p>
                <p className="mt-0.5 text-xs leading-relaxed text-rail-sage/85">
                  Structured coordinates, capacities, and storage classes across every site.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-rail-border bg-rail-container text-rail-sage">
                <ScanBarcode className="size-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-display text-sm font-semibold text-white">Exact barcode lookup</p>
                <p className="mt-0.5 text-xs leading-relaxed text-rail-sage/85">
                  Resolve case, pallet, and unit barcodes instantly with active-status checks.
                </p>
              </div>
            </li>
            <li className="flex items-start gap-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-rail-border bg-rail-container text-rail-sage">
                <Building2 className="size-4" aria-hidden="true" />
              </span>
              <div>
                <p className="font-display text-sm font-semibold text-white">Warehouse-scoped access</p>
                <p className="mt-0.5 text-xs leading-relaxed text-rail-sage/85">
                  Every API call is verified against role permissions and granted sites.
                </p>
              </div>
            </li>
          </ul>
        </div>

        <footer className="relative z-10 flex items-center justify-between border-t border-rail-border pt-5 text-xs text-rail-sage/80">
          <span className="font-mono">TRACEABLE LEDGER · RBAC</span>
          <span>Cargo Logistics Systems</span>
        </footer>
      </section>

      {/* Right Warm-Paper Login Workspace */}
      <main className="relative flex min-h-screen flex-col items-center justify-center px-5 py-10 sm:px-10 lg:px-16">
        <div className="absolute right-4 top-4 sm:right-6 sm:top-6">
          <ThemeToggle />
        </div>
        <div className="mb-8 flex items-center gap-2.5 lg:hidden">
          <BrandMark size="md" />
          <span className="font-display text-2xl font-extrabold tracking-[-0.03em] text-ink">
            cargo<span className="text-orange">.</span>
          </span>
        </div>

        <div className="card-elevated w-full max-w-[440px] rounded-2xl border border-line bg-surface p-7 sm:p-10">
          <div className="mb-7">
            <span className="mb-4 grid size-11 place-items-center rounded-lg bg-forest-tint text-green">
              <LockKeyhole className="size-5" aria-hidden="true" />
            </span>
            <h1 className="font-display text-[28px] font-bold tracking-[-0.025em] text-ink">
              Sign in
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              Access your assigned warehouse workspace and operational master data.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
            <ErrorSummary
              title={isLocked ? 'Sign-in temporarily locked' : 'Could not sign in'}
              message={
                isLocked
                  ? `Too many failed attempts. Please wait ${retrySeconds}s before trying again.`
                  : errorMessage
              }
              items={summaryItems}
              focusKey={focusKey}
            />

            <FormField id="login-username" label="Username" error={fieldErrors.username} required>
              <input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-invalid={Boolean(fieldErrors.username)}
                className={`${INPUT_CLASSES} rounded-lg ${fieldErrors.username ? INPUT_ERROR_CLASSES : ''}`}
                placeholder="admin"
              />
            </FormField>

            <FormField id="login-password" label="Password" error={fieldErrors.password} required>
              <input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={Boolean(fieldErrors.password)}
                className={`${INPUT_CLASSES} rounded-lg ${fieldErrors.password ? INPUT_ERROR_CLASSES : ''}`}
              />
            </FormField>

            <Button type="submit" loading={submitting} disabled={isLocked} className="mt-1 w-full">
              {isLocked ? `Try again in ${retrySeconds}s` : 'Sign in'}
              {!submitting && !isLocked ? <ArrowRight className="size-4" aria-hidden="true" /> : null}
            </Button>
          </form>

          <div className="mt-7 flex items-start gap-3 rounded-lg border border-line bg-surface-subtle p-3.5 text-xs leading-relaxed text-muted">
            <Clock className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
            <span>
              Authenticated operator sessions remain active for 12 hours before requiring
              re-verification.
            </span>
          </div>
        </div>
      </main>
    </div>
  )
}
