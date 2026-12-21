import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ScanBarcode, TriangleAlert } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ApiError, encodeSeg } from '../../api/client'
import { resolveBarcode } from '../../api/endpoints/catalog'
import { Badge } from '../../components/ui/Badge'
import { statusTone } from '../../components/ui/badge-tone'
import { Button } from '../../components/ui/Button'
import { CodeBadge } from '../../components/ui/CodeBadge'
import { ErrorSummary } from '../../components/ui/ErrorSummary'
import { FormField, INPUT_CLASSES } from '../../components/ui/FormField'
import { PageHeader } from '../../components/ui/PageHeader'

export function BarcodeLookupPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeCode = (searchParams.get('code') ?? '').trim()
  const [input, setInput] = useState(activeCode)

  const lookupQuery = useQuery({
    queryKey: ['catalog', 'barcode-scan', activeCode],
    queryFn: ({ signal }) => resolveBarcode(activeCode, signal),
    enabled: Boolean(activeCode),
    retry: false,
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = input.trim()
    if (!trimmed) return
    if (trimmed === activeCode) {
      void lookupQuery.refetch()
      return
    }
    setSearchParams({ code: trimmed })
  }

  const errorMessage = lookupQuery.isError
    ? lookupQuery.error instanceof ApiError
      ? lookupQuery.error.status === 404
        ? `No item matches barcode "${activeCode}".`
        : lookupQuery.error.message
      : 'Lookup failed. Please try again.'
    : null

  const result = lookupQuery.data ?? null

  return (
    <div>
      <PageHeader
        eyebrow="Catalog · Scanner"
        title="Barcode lookup"
        description="Resolve an exact-match barcode to its item, unit of measure, base quantity multiplier, and status."
      />

      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-5 sm:flex-row sm:items-end"
      >
        <div className="flex-1">
          <FormField id="scan-input" label="Barcode (press Enter to resolve)">
            <input
              id="scan-input"
              type="text"
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="e.g. 2000000000015 or BC/100"
              className={`${INPUT_CLASSES} font-mono text-base`}
            />
          </FormField>
        </div>
        <Button type="submit" loading={lookupQuery.isFetching} disabled={!input.trim()}>
          <ScanBarcode className="size-4" aria-hidden="true" />
          Resolve barcode
        </Button>
      </form>

      {errorMessage ? (
        <div className="mt-5">
          <ErrorSummary title="Barcode not resolved" message={errorMessage} />
        </div>
      ) : null}

      {result ? (
        <section className="mt-5 rounded-lg border border-line bg-surface p-6">
          {result.item.status === 'INACTIVE' ? (
            <div
              role="alert"
              className="mb-4 flex items-center gap-2 rounded-md border border-warn-fg/25 bg-warn-bg px-3.5 py-2.5 text-xs font-semibold text-warn-fg"
            >
              <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
              This item is INACTIVE. Stock may be moved out, but new stock cannot be added.
            </div>
          ) : null}

          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CodeBadge value={result.item.sku} copyable />
                <Badge tone={statusTone(result.item.status)}>{result.item.status}</Badge>
                <Badge tone="neutral">{result.type}</Badge>
              </div>
              <h2 className="mt-3 font-display text-xl font-bold text-ink">
                {result.item.description}
              </h2>
            </div>

            <Link
              to={`/app/catalog/items/${encodeSeg(result.item.sku)}`}
              className="inline-flex min-h-11 items-center gap-2 rounded-md bg-green px-4 text-sm font-semibold text-white no-underline hover:bg-green-dark"
            >
              Open item
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>

          <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-line pt-5 sm:grid-cols-3">
            <div>
              <dt className="text-xs font-semibold text-muted">Scanned barcode</dt>
              <dd className="mt-1"><CodeBadge value={result.barcode} copyable /></dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-muted">Pack unit</dt>
              <dd className="mt-1 font-mono text-lg font-bold text-ink">{result.uom}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-muted">Quantity in base unit ({result.item.baseUom})</dt>
              <dd className="mt-1 font-mono text-lg font-bold text-green tabular-nums">
                {result.qtyInBase} {result.item.baseUom}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
    </div>
  )
}
