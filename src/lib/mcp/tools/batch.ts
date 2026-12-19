import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { merchantKey } from "@/lib/category-learning"
import { todayAR } from "@/lib/date-utils"
import {
  currencyEnum,
  dateString,
  dollarTypeEnum,
  formatIssues,
  money,
  uuid,
  type AccountRef,
  type CategoryRef,
} from "./shared"

type Client = SupabaseClient<Database>

export const MAX_BATCH_MOVEMENTS = 200
export const MAX_BATCH_TRANSFERS = 50
export const MAX_BATCH_LEARNING = 200

const movementItem = z
  .object({
    type: z.enum(["income", "expense"]),
    amount: money.describe("Monto positivo en la moneda original, máximo 2 decimales."),
    account_id: uuid,
    category_id: uuid.nullable().optional().describe("Categoría del mismo tipo que el movimiento, o null."),
    date: dateString,
    note: z.string().max(500).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(50)).max(10).optional().describe('Etiquetas tal cual, por ejemplo ["galicia"].'),
    original_currency: currencyEnum
      .optional()
      .describe("Moneda del monto. Por defecto, la de la cuenta. Si difiere, la cuenta debe ser una tarjeta de crédito."),
    converted_amount: money
      .nullable()
      .optional()
      .describe("Monto en la moneda de la cuenta. Obligatorio cuando original_currency difiere de la de la cuenta; prohibido si no."),
    dollar_type: dollarTypeEnum.nullable().optional().describe("Cotización usada. Solo con moneda distinta."),
  })
  .strict()

const transferItem = z
  .object({
    from_account_id: uuid,
    to_account_id: uuid,
    from_amount: money.describe("Monto que sale, en la moneda de la cuenta de origen."),
    to_amount: money.describe("Monto que entra, en la moneda de la cuenta de destino. Igual a from_amount si ambas cuentas tienen la misma moneda."),
    date: dateString,
    note: z.string().max(500).nullable().optional(),
  })
  .strict()

const learningItem = z
  .object({
    note: z.string().min(1).max(500).describe("Nota del movimiento aprobado: de ahí sale la clave de comercio."),
    category_id: uuid.describe("Categoría aprobada para ese comercio."),
  })
  .strict()

export const registrarLoteInputSchema = z.object({
  movements: z.array(movementItem).max(MAX_BATCH_MOVEMENTS).optional(),
  transfers: z.array(transferItem).max(MAX_BATCH_TRANSFERS).optional(),
  learning: z.array(learningItem).max(MAX_BATCH_LEARNING).optional(),
})
export type RegistrarLoteInput = z.infer<typeof registrarLoteInputSchema>

export type BatchResult =
  | { ok: true; movements: string[]; transfers: string[]; learning: number }
  | { ok: false; errors: string[] }

function validateSemantics(
  input: RegistrarLoteInput,
  accounts: Map<string, AccountRef>,
  categories: Map<string, CategoryRef>,
  today: string
) {
  const errors: string[] = []
  const movements: Record<string, unknown>[] = []
  const transfers: Record<string, unknown>[] = []
  const learning: { merchant_key: string; category_id: string }[] = []

  ;(input.movements ?? []).forEach((m, i) => {
    const at = `movements[${i}]`
    const before = errors.length
    const account = accounts.get(m.account_id)
    if (!account) errors.push(`${at}: la cuenta ${m.account_id} no existe.`)
    if (m.category_id) {
      const category = categories.get(m.category_id)
      if (!category) errors.push(`${at}: la categoría ${m.category_id} no existe.`)
      else if (category.type !== m.type) {
        errors.push(`${at}: la categoría es de tipo ${category.type} y el movimiento es ${m.type}.`)
      }
    }
    if (account) {
      const currency = m.original_currency ?? account.currency
      const cross = currency !== account.currency
      if (m.type === "income" && account.type === "tarjeta_credito") {
        errors.push(`${at}: un ingreso no puede ir a una tarjeta de crédito.`)
      }
      if (cross && account.type !== "tarjeta_credito") {
        errors.push(
          `${at}: un movimiento en ${currency} solo se puede cargar a una tarjeta de crédito o a una cuenta en ${currency}.`
        )
      }
      if (cross && m.converted_amount == null) {
        errors.push(
          `${at}: converted_amount es obligatorio cuando la moneda (${currency}) difiere de la de la cuenta (${account.currency}).`
        )
      }
      if (!cross && m.converted_amount != null) {
        errors.push(`${at}: converted_amount solo aplica cuando la moneda difiere de la de la cuenta.`)
      }
      if (!cross && m.dollar_type != null) {
        errors.push(`${at}: dollar_type solo aplica cuando la moneda difiere de la de la cuenta.`)
      }
      if (errors.length === before) {
        movements.push({
          type: m.type,
          amount: m.amount,
          original_currency: currency,
          converted_amount: cross ? m.converted_amount : null,
          dollar_type: cross ? (m.dollar_type ?? null) : null,
          account_id: m.account_id,
          category_id: m.category_id ?? null,
          date: m.date,
          note: m.note ?? null,
          tags: m.tags ?? [],
          is_future: m.date > today,
        })
      }
    }
  })

  ;(input.transfers ?? []).forEach((t, i) => {
    const at = `transfers[${i}]`
    const before = errors.length
    const from = accounts.get(t.from_account_id)
    const to = accounts.get(t.to_account_id)
    if (!from) errors.push(`${at}: la cuenta de origen ${t.from_account_id} no existe.`)
    if (!to) errors.push(`${at}: la cuenta de destino ${t.to_account_id} no existe.`)
    if (t.from_account_id === t.to_account_id) errors.push(`${at}: origen y destino deben ser cuentas distintas.`)
    if (from && to && from.currency === to.currency && t.from_amount !== t.to_amount) {
      errors.push(`${at}: entre cuentas de la misma moneda, from_amount y to_amount deben ser iguales.`)
    }
    if (errors.length === before) {
      transfers.push({
        from_account_id: t.from_account_id,
        to_account_id: t.to_account_id,
        from_amount: t.from_amount,
        to_amount: t.to_amount,
        date: t.date,
        note: t.note ?? null,
        is_future: t.date > today,
      })
    }
  })

  ;(input.learning ?? []).forEach((l, i) => {
    const at = `learning[${i}]`
    const key = merchantKey(l.note)
    if (!key) errors.push(`${at}: la nota "${l.note}" no tiene una clave de comercio utilizable.`)
    if (!categories.has(l.category_id)) errors.push(`${at}: la categoría ${l.category_id} no existe.`)
    if (key && categories.has(l.category_id)) learning.push({ merchant_key: key, category_id: l.category_id })
  })

  return { errors, movements, transfers, learning }
}

/**
 * `registrar_lote`: writes an approved batch (movements, transfers and the
 * category_learning bumps) as one database transaction. Everything is
 * validated first, against the user's own accounts and categories (read
 * through RLS), and the whole batch is rejected when anything is wrong; the
 * `mcp_apply_batch` function (SECURITY INVOKER, so RLS applies) repeats the
 * ownership checks and aborts as a unit on any failure.
 */
export async function registrarLote(
  client: Client,
  rawInput: RegistrarLoteInput,
  today: string = todayAR()
): Promise<BatchResult> {
  const parsed = registrarLoteInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error) }
  const input = parsed.data

  const total =
    (input.movements?.length ?? 0) + (input.transfers?.length ?? 0) + (input.learning?.length ?? 0)
  if (total === 0) return { ok: false, errors: ["El lote está vacío: no hay movimientos, transferencias ni aprendizaje."] }

  const [accounts, categories] = await Promise.all([
    client.from("accounts").select("id, type, currency"),
    client.from("categories").select("id, type"),
  ])
  if (accounts.error) return { ok: false, errors: [`No se pudieron leer las cuentas: ${accounts.error.message}`] }
  if (categories.error) return { ok: false, errors: [`No se pudieron leer las categorías: ${categories.error.message}`] }

  const checked = validateSemantics(
    input,
    new Map((accounts.data ?? []).map((a) => [a.id, a as AccountRef])),
    new Map((categories.data ?? []).map((c) => [c.id, c as CategoryRef])),
    today
  )
  if (checked.errors.length > 0) return { ok: false, errors: checked.errors }

  // The function ships in scripts/vps/mcp-batch.sql, outside the generated types.
  const rpc = client.rpc.bind(client) as unknown as (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message: string } | null }>
  const { data, error } = await rpc("mcp_apply_batch", {
    p_movements: checked.movements,
    p_transfers: checked.transfers,
    p_learning: checked.learning,
  })
  if (error) return { ok: false, errors: [`No se escribió nada: ${error.message}`] }

  const result = (data ?? {}) as { movements?: string[]; transfers?: string[] }
  return {
    ok: true,
    movements: result.movements ?? [],
    transfers: result.transfers ?? [],
    learning: checked.learning.length,
  }
}
