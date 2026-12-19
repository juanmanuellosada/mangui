import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"

type Row = Record<string, unknown>
type Result = { data: unknown; error: { message: string } | null }

export type FakeCall = {
  table: string
  op: "select" | "update"
  patch?: Row
  filters: Array<[string, unknown]>
}

/**
 * Minimal stand-in for the supabase-js query builder: enough for the MCP
 * tools (select / eq / in / update / single), with every call recorded.
 */
export function fakeClient(opts: {
  tables?: Record<string, Row[]>
  rpc?: Record<string, Result | ((args: unknown) => Result)>
  updateError?: string
}) {
  const calls: FakeCall[] = []
  const rpcCalls: Array<{ fn: string; args: unknown }> = []

  function from(table: string) {
    const call: FakeCall = { table, op: "select", filters: [] }
    let rows = [...(opts.tables?.[table] ?? [])]
    let columns: string[] | null = null
    const project = (row: Row): Row =>
      columns ? Object.fromEntries(Object.entries(row).filter(([key]) => columns!.includes(key))) : row
    const builder: Record<string, unknown> = {
      select: (cols?: string) => {
        if (cols && cols !== "*") columns = cols.split(",").map((c) => c.trim().split(":")[0].split("(")[0].trim())
        return builder
      },
      update: (patch: Row) => {
        call.op = "update"
        call.patch = patch
        return builder
      },
      eq: (col: string, val: unknown) => {
        call.filters.push([col, val])
        rows = rows.filter((r) => r[col] === val)
        return builder
      },
      in: (col: string, vals: unknown[]) => {
        call.filters.push([col, vals])
        rows = rows.filter((r) => vals.includes(r[col]))
        return builder
      },
      order: () => builder,
      range: (from: number, to: number) => {
        call.filters.push(["range", [from, to]])
        rows = rows.slice(from, to + 1)
        return builder
      },
      limit: () => builder,
      gte: (col: string, val: unknown) => record("gte", col, val),
      lte: (col: string, val: unknown) => record("lte", col, val),
      ilike: (col: string, val: unknown) => record("ilike", col, val),
      contains: (col: string, val: unknown) => record("contains", col, val),
      or: (expr: string) => record("or", "", expr),
      maybeSingle: () => settle(rows[0] ? project(rows[0]) : null),
      single: () => settle(rows[0] ? project(rows[0]) : null),
      then: (resolve: (v: Result) => unknown, reject?: (e: unknown) => unknown) =>
        settle(rows.map(project)).then(resolve, reject),
    }
    function record(op: string, col: string, val: unknown) {
      call.filters.push([col ? `${op}:${col}` : op, val])
      return builder
    }
    function settle(data: unknown): Promise<Result> {
      calls.push(call)
      if (call.op === "update" && opts.updateError) {
        return Promise.resolve({ data: null, error: { message: opts.updateError } })
      }
      if (call.op === "update" && data && !Array.isArray(data)) {
        return Promise.resolve({ data: { ...(data as Row), ...call.patch }, error: null })
      }
      return Promise.resolve({ data, error: null })
    }
    return builder
  }

  function rpc(fn: string, args: unknown) {
    rpcCalls.push({ fn, args })
    const entry = opts.rpc?.[fn]
    const result = typeof entry === "function" ? entry(args) : entry
    return Promise.resolve(result ?? { data: null, error: null })
  }

  return {
    client: { from, rpc } as unknown as SupabaseClient<Database>,
    calls,
    rpcCalls,
  }
}
