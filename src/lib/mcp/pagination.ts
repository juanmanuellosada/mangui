/**
 * Cursor pagination for the read tools: no collection is ever returned
 * without a limit. Offset + limit with a conservative default; each query
 * asks for one row more than it returns, so a full extra row means "there is
 * more" without a second count query. The cursor is the offset as a string,
 * opaque to the caller and stable as long as the collection is not reordered
 * between pages (reads always sort by a total order that ends in `id`).
 */
export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 200

export function resolvePageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_PAGE_SIZE
  return Math.min(Math.max(1, Math.trunc(limit)), MAX_PAGE_SIZE)
}

export function resolveOffset(cursor: string | undefined): number {
  if (!cursor) return 0
  const parsed = Number(cursor)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

/** Inclusive range for PostgREST `.range()`: `pageSize + 1` rows. */
export function fetchRange(offset: number, pageSize: number): [number, number] {
  return [offset, offset + pageSize]
}

export type Page<T> = { items: T[]; truncated: boolean; nextCursor: string | null }

export function buildPage<T>(rows: T[], offset: number, pageSize: number): Page<T> {
  const truncated = rows.length > pageSize
  const items = truncated ? rows.slice(0, pageSize) : rows
  return { items, truncated, nextCursor: truncated ? String(offset + pageSize) : null }
}
