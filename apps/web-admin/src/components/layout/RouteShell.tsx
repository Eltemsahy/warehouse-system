import { Link } from 'react-router-dom'

export function RouteFallback() {
  return (
    <div className="space-y-4" role="status" aria-live="polite">
      <div className="h-8 w-56 animate-pulse rounded bg-surface-subtle" />
      <div className="h-64 animate-pulse rounded-lg border border-line bg-surface" />
    </div>
  )
}

export function NotFoundPage() {
  return (
    <section className="mx-auto max-w-md rounded-lg border border-line bg-surface p-8 text-center">
      <h1 className="font-display text-xl font-bold text-ink">Page not found</h1>
      <p className="mt-2 text-sm text-muted">The requested route does not exist in Cargo.</p>
      <Link
        to="/app"
        className="mt-5 inline-flex min-h-11 items-center rounded-md bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
      >
        Back to Overview
      </Link>
    </section>
  )
}
