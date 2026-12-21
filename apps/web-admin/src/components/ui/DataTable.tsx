import type { ReactNode } from 'react'
import { Button } from './Button'

export interface ColumnDef<T> {
  key: string
  header: string
  align?: 'left' | 'right'
  className?: string
  render: (row: T) => ReactNode
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  emptyTitle = 'No records found',
  emptyDescription,
  emptyAction,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  caption,
}: {
  columns: readonly ColumnDef<T>[]
  rows: readonly T[]
  rowKey: (row: T) => string
  loading?: boolean
  emptyTitle?: string
  emptyDescription?: string
  emptyAction?: ReactNode
  hasNextPage?: boolean
  isFetchingNextPage?: boolean
  onLoadMore?: () => void
  caption?: string
}) {
  return (
    <div className="card-elevated overflow-hidden rounded-xl border border-line bg-surface">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead>
            <tr className="border-b border-line bg-surface-subtle">
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={`px-5 py-3.5 text-[11px] font-bold tracking-[0.07em] text-muted uppercase whitespace-nowrap ${
                    col.align === 'right' ? 'text-right' : 'text-left'
                  } ${col.className ?? ''}`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <tr key={`skeleton-${i}`}>
                  {columns.map((col) => (
                    <td key={col.key} className="px-5 py-4">
                      <div className="h-4 w-3/4 animate-pulse rounded bg-surface-muted" />
                    </td>
                  ))}
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-6 py-14 text-center">
                  <p className="font-display text-sm font-bold text-ink">{emptyTitle}</p>
                  {emptyDescription ? (
                    <p className="mx-auto mt-1 max-w-md text-xs text-muted">{emptyDescription}</p>
                  ) : null}
                  {emptyAction ? <div className="mt-5">{emptyAction}</div> : null}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={rowKey(row)}
                  className="transition-colors duration-120 hover:bg-surface-subtle/60"
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-5 py-3.5 align-middle ${
                        col.align === 'right' ? 'text-right' : 'text-left'
                      } ${col.className ?? ''}`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {hasNextPage && onLoadMore ? (
        <div className="flex items-center justify-between border-t border-line bg-surface-subtle/60 px-5 py-3">
          <span className="text-xs text-muted tabular-nums">Showing {rows.length} loaded rows</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={onLoadMore}
            loading={isFetchingNextPage}
          >
            Load more
          </Button>
        </div>
      ) : null}
    </div>
  )
}
