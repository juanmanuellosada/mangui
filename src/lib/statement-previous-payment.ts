import type { SupabaseClient } from "@supabase/supabase-js"
import type { ParsedStatement } from "@/lib/ai/statement-schema"
import type { Database } from "@/lib/database.types"

/** Same tolerance as statement-reconcile.ts for numeric(18,2) comparisons. */
const AMOUNT_EPSILON = 0.005

/** Previous statement of the same card, reduced to what the fix needs. */
export interface PreviousStatementPayment {
  id: string
  close_date: string
  status: string
  paid_amount: number | null
  paid_amount_usd: number | null
}

/**
 * Proposed correction of the payment registered for the previous statement.
 * The `real_*` values are what the bank says was actually paid; they are null
 * for a currency whose PDF value is missing or already matches the registered one.
 */
export interface PreviousPaymentFix {
  statement_id: string
  close_date: string
  current_paid_ars: number | null
  real_paid_ars: number | null
  current_paid_usd: number | null
  real_paid_usd: number | null
}

/** Payload sent to import_card_statement (`previous_payment_fix`, migration 0061). */
export interface PreviousPaymentFixPayload {
  statement_id: string
  paid_amount?: number
  paid_amount_usd?: number
}

function differs(registered: number | null, real: number | null): boolean {
  if (real == null) return false
  return Math.abs((registered ?? 0) - real) > AMOUNT_EPSILON
}

/**
 * When the bank credits a tax refund against the PREVIOUS statement
 * (`settles_previous` lines, e.g. Galicia "DEV.IMP. RG 5617"), the user only
 * paid total − refund. If the previous statement was registered as paid for its
 * full total, the source account is over-debited. This compares the payment the
 * PDF reports ("SU PAGO ...") with what was registered and proposes the fix.
 *
 * Only the latest 'pagado' statement of the card closed before the parsed one is
 * considered. Returns null when there is nothing to fix.
 */
export function computePreviousPaymentFix(
  parsed: ParsedStatement,
  previousStatements: PreviousStatementPayment[]
): PreviousPaymentFix | null {
  if (!parsed.lines.some((l) => l.settles_previous && l.is_refund)) return null

  const close = parsed.close_date
  const previous = previousStatements
    .filter((s) => (close ? s.close_date < close : true))
    .sort((a, b) => (a.close_date < b.close_date ? 1 : -1))[0]
  if (!previous || previous.status !== "pagado") return null

  const fixArs = differs(previous.paid_amount, parsed.previous_payment_ars)
  const fixUsd = differs(previous.paid_amount_usd, parsed.previous_payment_usd)
  if (!fixArs && !fixUsd) return null

  return {
    statement_id: previous.id,
    close_date: previous.close_date,
    current_paid_ars: previous.paid_amount,
    real_paid_ars: fixArs ? parsed.previous_payment_ars : null,
    current_paid_usd: previous.paid_amount_usd,
    real_paid_usd: fixUsd ? parsed.previous_payment_usd : null,
  }
}

/** Builds the RPC payload entry for a fix the user confirmed. */
export function buildPreviousPaymentFixPayload(fix: PreviousPaymentFix): PreviousPaymentFixPayload {
  return {
    statement_id: fix.statement_id,
    ...(fix.real_paid_ars != null ? { paid_amount: fix.real_paid_ars } : {}),
    ...(fix.real_paid_usd != null ? { paid_amount_usd: fix.real_paid_usd } : {}),
  }
}

/**
 * Latest statement of the card closed before `closeDate` (any status; the
 * helper above requires 'pagado'). Returns an array so it plugs into
 * computePreviousPaymentFix directly.
 */
export async function fetchPreviousStatements(
  supabase: SupabaseClient<Database>,
  accountId: string,
  closeDate: string
): Promise<PreviousStatementPayment[]> {
  const { data, error } = await supabase
    .from("card_statements")
    .select("id, close_date, status, paid_amount, paid_amount_usd")
    .eq("account_id", accountId)
    .lt("close_date", closeDate)
    .order("close_date", { ascending: false })
    .limit(1)
  if (error) throw error
  return (data ?? []).map((r) => ({
    id: r.id,
    close_date: r.close_date,
    status: r.status,
    paid_amount: r.paid_amount != null ? Number(r.paid_amount) : null,
    paid_amount_usd: r.paid_amount_usd != null ? Number(r.paid_amount_usd) : null,
  }))
}
