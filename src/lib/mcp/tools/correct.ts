import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { todayAR } from "@/lib/date-utils"
import { dateString, describeError, formatIssues, money, uuid, type AccountRef, type CategoryRef } from "./shared"

type Client = SupabaseClient<Database>

/** The only columns the correction tool can touch (spec S6). Nothing else, ever. */
export const MOVEMENT_COLUMNS = ["account_id", "category_id", "note", "date", "amount"] as const
export const TRANSFER_COLUMNS = ["from_account_id", "to_account_id", "from_amount", "to_amount", "note", "date"] as const

export const corregirInputSchema = z.object({
  table: z.enum(["movements", "transfers"]).describe('Tabla de la fila: "movements" o "transfers".'),
  id: uuid.describe("Id de la fila, de una lectura previa."),
  changes: z
    .record(z.string(), z.unknown())
    .describe(
      `Columnas a cambiar. En movements solo: ${MOVEMENT_COLUMNS.join(", ")}. En transfers solo: ${TRANSFER_COLUMNS.join(", ")}. Cualquier otra columna rechaza la llamada entera.`
    ),
})
export type CorregirInput = z.infer<typeof corregirInputSchema>

// `.strict()`: an unknown key is an error, never silently dropped.
const movementChanges = z
  .object({
    account_id: uuid,
    category_id: uuid.nullable(),
    note: z.string().max(500).nullable(),
    date: dateString,
    amount: money,
  })
  .partial()
  .strict()

const transferChanges = z
  .object({
    from_account_id: uuid,
    to_account_id: uuid,
    from_amount: money,
    to_amount: money,
    note: z.string().max(500).nullable(),
    date: dateString,
  })
  .partial()
  .strict()

export type CorrectResult = { ok: true; row: Record<string, unknown> } | { ok: false; error: string }

const fail = (error: string): CorrectResult => ({ ok: false, error })

async function loadAccounts(client: Client) {
  const { data, error } = await client.from("accounts").select("id, type, currency")
  if (error) throw error
  return new Map((data ?? []).map((a) => [a.id, a as AccountRef]))
}

async function loadCategory(client: Client, id: string) {
  const { data, error } = await client.from("categories").select("id, type").eq("id", id).maybeSingle()
  if (error) throw error
  return (data as CategoryRef | null) ?? null
}

/**
 * `corregir_fila`: changes one row by id, only the columns in the allow-list.
 * Rules the app enforces in its forms are enforced here too (category type,
 * account currency, same-currency transfer amounts), and `is_future` follows
 * a corrected date exactly as the app's edit dialog does. The database has the
 * last word: RLS (own rows only) and the converted-amount trigger.
 */
export async function corregirFila(client: Client, rawInput: CorregirInput, today: string = todayAR()): Promise<CorrectResult> {
  const input = corregirInputSchema.safeParse(rawInput)
  if (!input.success) return fail(formatIssues(input.error).join("; "))
  const { table, id } = input.data

  const schema = table === "movements" ? movementChanges : transferChanges
  const changes = schema.safeParse(input.data.changes)
  if (!changes.success) {
    return fail(`${formatIssues(changes.error, "changes").join("; ")}. Columnas permitidas: ${(table === "movements" ? MOVEMENT_COLUMNS : TRANSFER_COLUMNS).join(", ")}.`)
  }
  const patch: Record<string, unknown> = { ...changes.data }
  if (Object.keys(patch).length === 0) return fail("changes no puede estar vacío.")

  try {
    const { data: current, error: readError } = await client.from(table).select("*").eq("id", id).maybeSingle()
    if (readError) throw readError
    if (!current) return fail(`No se encontró ${table === "movements" ? "un movimiento" : "una transferencia"} con ese id.`)
    const row = current as Record<string, unknown>

    const problem = table === "movements" ? await checkMovement(client, row, patch) : await checkTransfer(client, row, patch)
    if (problem) return fail(problem)

    if (typeof patch.date === "string") patch.is_future = patch.date > today

    const { data, error } = await client.from(table).update(patch as never).eq("id", id).select().single()
    if (error) return fail(`No se cambió nada: ${error.message}`)
    const { user_id: _userId, ...safe } = data as Record<string, unknown>
    void _userId
    return { ok: true, row: safe }
  } catch (error) {
    return fail(`No se cambió nada: ${describeError(error)}`)
  }
}

async function checkMovement(client: Client, row: Record<string, unknown>, patch: Record<string, unknown>) {
  const touches = (column: string) => column in patch
  if (row.installment_purchase_id && (touches("amount") || touches("date") || touches("account_id"))) {
    return "Este movimiento es una cuota: su monto, fecha y cuenta se editan desde la app, junto con el resto de las cuotas."
  }
  if (row.converted_amount != null && (touches("amount") || touches("account_id"))) {
    return "Este movimiento tiene monto convertido (moneda distinta a la de la cuenta): cambiar su monto o su cuenta dejaría converted_amount desactualizado. Editalo desde la app."
  }
  if (touches("account_id")) {
    const account = (await loadAccounts(client)).get(patch.account_id as string)
    if (!account) return `La cuenta ${patch.account_id} no existe.`
    if (row.type === "income" && account.type === "tarjeta_credito") return "Un ingreso no puede ir a una tarjeta de crédito."
    if (account.currency !== row.original_currency) {
      return `La cuenta es en ${account.currency} y el movimiento está en ${String(row.original_currency)}: no se puede mover sin convertir el monto.`
    }
  }
  if (typeof patch.category_id === "string") {
    const category = await loadCategory(client, patch.category_id)
    if (!category) return `La categoría ${patch.category_id} no existe.`
    if (category.type !== row.type) return `La categoría es de tipo ${category.type} y el movimiento es ${String(row.type)}.`
  }
  return null
}

async function checkTransfer(client: Client, row: Record<string, unknown>, patch: Record<string, unknown>) {
  const merged = { ...row, ...patch } as {
    from_account_id: string
    to_account_id: string
    from_amount: number
    to_amount: number
  }
  if (merged.from_account_id === merged.to_account_id) return "Origen y destino deben ser cuentas distintas."
  const accounts = await loadAccounts(client)
  const from = accounts.get(merged.from_account_id)
  const to = accounts.get(merged.to_account_id)
  if (!from) return `La cuenta de origen ${merged.from_account_id} no existe.`
  if (!to) return `La cuenta de destino ${merged.to_account_id} no existe.`
  if (from.currency === to.currency && merged.from_amount !== merged.to_amount) {
    return "Entre cuentas de la misma moneda, from_amount y to_amount deben ser iguales."
  }
  return null
}
