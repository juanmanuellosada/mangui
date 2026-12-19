import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { buildPage, fetchRange, resolveOffset, resolvePageSize } from "../pagination"
import { dateString, escapeIlike, formatIssues, uuid } from "./shared"

type Client = SupabaseClient<Database>

export type ReadResult<T> =
  | ({ ok: true; truncated: boolean; next_cursor: string | null } & { items: T[] })
  | { ok: false; error: string }

const pageFields = {
  limit: z.number().int().min(1).max(200).optional().describe("Filas por página (por defecto 50, máximo 200)."),
  cursor: z
    .string()
    .optional()
    .describe("next_cursor de la página anterior. Si la respuesta trae truncated:true, repetir con ese cursor."),
}

// ── accounts ────────────────────────────────────────────────────────────────

export const listarCuentasInputSchema = z.object({})

const ACCOUNT_COLUMNS =
  "id, name, type, currency, account_number, initial_balance, is_hidden, icon, closing_date, due_date, created_at"

export async function listarCuentas(client: Client) {
  const [accounts, balances] = await Promise.all([
    client.from("accounts").select(ACCOUNT_COLUMNS).order("name").order("id"),
    client.from("account_balances").select("account_id, current_balance"),
  ])
  if (accounts.error) throw accounts.error
  if (balances.error) throw balances.error
  const balanceById = new Map((balances.data ?? []).map((b) => [b.account_id, b.current_balance]))
  return (accounts.data ?? []).map((account) => {
    const { user_id: _userId, ...safe } = account as typeof account & { user_id?: string }
    void _userId
    return { ...safe, current_balance: balanceById.get(account.id) ?? null }
  })
}

// ── categories ──────────────────────────────────────────────────────────────

export const listarCategoriasInputSchema = z.object({})

export async function listarCategorias(client: Client) {
  const { data, error } = await client
    .from("categories")
    .select("id, name, type, icon, is_default")
    .order("type")
    .order("name")
    .order("id")
  if (error) throw error
  return data ?? []
}

// ── movements ───────────────────────────────────────────────────────────────

export const consultarMovimientosInputSchema = z.object({
  account_id: uuid.optional().describe("Solo movimientos de esta cuenta."),
  category_id: uuid.optional().describe("Solo movimientos de esta categoría."),
  type: z.enum(["income", "expense"]).optional(),
  from: dateString.optional().describe("Fecha mínima inclusive, YYYY-MM-DD."),
  to: dateString.optional().describe("Fecha máxima inclusive, YYYY-MM-DD."),
  tag: z.string().min(1).max(50).optional().describe("Etiqueta exacta (por ejemplo galicia)."),
  text: z.string().min(1).max(100).optional().describe("Texto que debe contener la nota (sin distinguir mayúsculas)."),
  ...pageFields,
})
export type ConsultarMovimientosInput = z.infer<typeof consultarMovimientosInputSchema>

const MOVEMENT_COLUMNS =
  "id, date, type, amount, original_currency, converted_amount, dollar_type, account_id, category_id, note, tags, is_future, settles_previous, installment_purchase_id, installment_number, installment_total, recurring_id, import_statement_id, created_at, updated_at"

export async function consultarMovimientos(client: Client, input: Partial<ConsultarMovimientosInput>) {
  const parsed = consultarMovimientosInputSchema.safeParse(input)
  if (!parsed.success) return { ok: false as const, error: formatIssues(parsed.error).join("; ") }
  const f = parsed.data
  const pageSize = resolvePageSize(f.limit)
  const offset = resolveOffset(f.cursor)
  const [start, end] = fetchRange(offset, pageSize)

  let q = client
    .from("movements")
    .select(MOVEMENT_COLUMNS)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
  if (f.account_id) q = q.eq("account_id", f.account_id)
  if (f.category_id) q = q.eq("category_id", f.category_id)
  if (f.type) q = q.eq("type", f.type)
  if (f.from) q = q.gte("date", f.from)
  if (f.to) q = q.lte("date", f.to)
  if (f.tag) q = q.contains("tags", [f.tag])
  if (f.text) q = q.ilike("note", `%${escapeIlike(f.text)}%`)

  const { data, error } = await q.range(start, end)
  if (error) throw error
  const page = buildPage(data ?? [], offset, pageSize)
  return { ok: true as const, items: page.items, truncated: page.truncated, next_cursor: page.nextCursor }
}

// ── transfers ───────────────────────────────────────────────────────────────

export const consultarTransferenciasInputSchema = z.object({
  account_id: uuid.optional().describe("Transferencias que salen de o entran a esta cuenta."),
  from: dateString.optional().describe("Fecha mínima inclusive, YYYY-MM-DD."),
  to: dateString.optional().describe("Fecha máxima inclusive, YYYY-MM-DD."),
  ...pageFields,
})
export type ConsultarTransferenciasInput = z.infer<typeof consultarTransferenciasInputSchema>

const TRANSFER_COLUMNS =
  "id, date, from_account_id, to_account_id, from_amount, to_amount, note, is_future, recurring_id, created_at, updated_at"

export async function consultarTransferencias(client: Client, input: Partial<ConsultarTransferenciasInput>) {
  const parsed = consultarTransferenciasInputSchema.safeParse(input)
  if (!parsed.success) return { ok: false as const, error: formatIssues(parsed.error).join("; ") }
  const f = parsed.data
  const pageSize = resolvePageSize(f.limit)
  const offset = resolveOffset(f.cursor)
  const [start, end] = fetchRange(offset, pageSize)

  let q = client
    .from("transfers")
    .select(TRANSFER_COLUMNS)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
  if (f.account_id) q = q.or(`from_account_id.eq.${f.account_id},to_account_id.eq.${f.account_id}`)
  if (f.from) q = q.gte("date", f.from)
  if (f.to) q = q.lte("date", f.to)

  const { data, error } = await q.range(start, end)
  if (error) throw error
  const page = buildPage(data ?? [], offset, pageSize)
  return { ok: true as const, items: page.items, truncated: page.truncated, next_cursor: page.nextCursor }
}

// ── category learning ───────────────────────────────────────────────────────

export const listarAprendizajeInputSchema = z.object({
  merchant_key: z.string().min(1).max(100).optional().describe("Solo esta clave de comercio (palabra clave de la nota)."),
  ...pageFields,
})
export type ListarAprendizajeInput = z.infer<typeof listarAprendizajeInputSchema>

export async function listarAprendizaje(client: Client, input: Partial<ListarAprendizajeInput>) {
  const parsed = listarAprendizajeInputSchema.safeParse(input)
  if (!parsed.success) return { ok: false as const, error: formatIssues(parsed.error).join("; ") }
  const f = parsed.data
  const pageSize = resolvePageSize(f.limit)
  const offset = resolveOffset(f.cursor)
  const [start, end] = fetchRange(offset, pageSize)

  let q = client
    .from("category_learning")
    .select("id, merchant_key, category_id, hit_count, last_used_at")
    .order("merchant_key")
    .order("hit_count", { ascending: false })
    .order("id")
  if (f.merchant_key) q = q.eq("merchant_key", f.merchant_key)

  const { data, error } = await q.range(start, end)
  if (error) throw error
  const page = buildPage(data ?? [], offset, pageSize)
  return { ok: true as const, items: page.items, truncated: page.truncated, next_cursor: page.nextCursor }
}

// ── auto rules ──────────────────────────────────────────────────────────────

export const listarReglasInputSchema = z.object({ ...pageFields })
export type ListarReglasInput = z.infer<typeof listarReglasInputSchema>

export async function listarReglas(client: Client, input: Partial<ListarReglasInput>) {
  const parsed = listarReglasInputSchema.safeParse(input)
  if (!parsed.success) return { ok: false as const, error: formatIssues(parsed.error).join("; ") }
  const f = parsed.data
  const pageSize = resolvePageSize(f.limit)
  const offset = resolveOffset(f.cursor)
  const [start, end] = fetchRange(offset, pageSize)

  const { data, error } = await client
    .from("auto_rules")
    .select(
      "id, name, match, priority, is_active, action_account_id, action_category_id, conditions:auto_rule_conditions(id, field, operator, value_text, value_num, value_num2, position)"
    )
    .order("priority")
    .order("id")
    .range(start, end)
  if (error) throw error
  const page = buildPage(data ?? [], offset, pageSize)
  return { ok: true as const, items: page.items, truncated: page.truncated, next_cursor: page.nextCursor }
}
