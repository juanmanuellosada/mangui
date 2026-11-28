import { parseISO } from "date-fns"
import { computeBudgetProgress, type Budget, type BudgetProgress } from "@/lib/budgets"
import { computeGoalProgress, type Goal, type GoalProgress, type GoalScope } from "@/lib/goals"
import { formatCurrency } from "@/lib/utils"

/**
 * Preview of how a draft movement (being created or edited) changes the
 * user's active budgets and goals.
 *
 * It reuses computeBudgetProgress / computeGoalProgress on the movement list
 * with and without the draft, so scope rules (categories, accounts, period
 * window, currency, rollover, percentage limits) stay identical to the ones
 * the budgets and goals pages use.
 */

export type ImpactMovement = {
  id?: string
  type: string
  is_future: boolean
  date: string
  category_id: string | null
  account_id: string
  amount: number
  converted_amount: number | null
  original_currency: string
}

export type ImpactTone = "positive" | "neutral" | "warning" | "danger"

export interface MovementImpactItem {
  id: string
  kind: "budget" | "goal"
  name: string
  /** Short before → after summary, e.g. "62% → 71%". */
  headline: string
  /** Human explanation of the consequence, e.g. "Te quedan $ 38.000,00". */
  detail: string
  tone: ImpactTone
}

export interface MovementImpactInput {
  draft: ImpactMovement
  movements: ImpactMovement[]
  budgets: Budget[]
  goals: Goal[]
  goalScopes: Map<string, GoalScope>
  /** Edit mode: the persisted movement being replaced, so it is not counted twice. */
  excludeMovementId?: string
}

const EPSILON = 0.005

function changed(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a !== b
  return Math.abs(a - b) >= EPSILON
}

function pct(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`
}

function money(amount: number, currency: string): string {
  return formatCurrency(amount, currency === "USD" ? "USD" : "ARS")
}

function budgetItem(budget: Budget, before: BudgetProgress, after: BudgetProgress): MovementImpactItem | null {
  const spentChanged = changed(before.spent, after.spent)
  const limitChanged = changed(before.effectiveLimit, after.effectiveLimit)
  if (!spentChanged && !limitChanged) return null

  const base = { id: budget.id, kind: "budget" as const, name: budget.name }

  if (after.status === "missing_income") {
    return {
      ...base,
      headline: "Sin ingresos en el período",
      detail: `Gastado ${money(before.spent, budget.currency)} → ${money(after.spent, budget.currency)}`,
      tone: "warning",
    }
  }

  const parts: string[] = []
  if (limitChanged) {
    const beforeLimit = before.effectiveLimit === null ? "sin ingresos" : money(before.effectiveLimit, budget.currency)
    parts.push(`Límite ${beforeLimit} → ${money(after.effectiveLimit, budget.currency)}`)
  }
  parts.push(
    after.remaining < 0
      ? `Te pasás por ${money(-after.remaining, budget.currency)}`
      : `Te quedan ${money(after.remaining, budget.currency)}`
  )

  const tone: ImpactTone =
    after.status === "exceeded"
      ? "danger"
      : after.status === "near"
      ? "warning"
      : limitChanged && !spentChanged
      ? "positive"
      : "neutral"

  return { ...base, headline: `${pct(before.percent)} → ${pct(after.percent)}`, detail: parts.join(" · "), tone }
}

function goalItem(goal: Goal, before: GoalProgress, after: GoalProgress): MovementImpactItem | null {
  if (!changed(before.value, after.value)) return null
  const base = { id: goal.id, kind: "goal" as const, name: goal.name }
  const c = goal.currency

  switch (goal.type) {
    case "income":
      return {
        ...base,
        headline: `${pct(before.percent)} → ${pct(after.percent)}`,
        detail:
          after.value >= after.target
            ? "¡Llegás a la meta!"
            : `Faltan ${money(after.target - after.value, c)}`,
        tone: "positive",
      }
    case "saving": {
      const tone: ImpactTone = after.value > before.value ? "positive" : after.value < 0 ? "danger" : "warning"
      return {
        ...base,
        headline: `Neto ${money(before.value, c)} → ${money(after.value, c)}`,
        detail: `${pct(after.percent)} de ${money(after.target, c)}`,
        tone,
      }
    }
    case "reduction":
      return {
        ...base,
        headline: `${pct(before.percent)} → ${pct(after.percent)} del tope`,
        detail:
          after.value > after.target
            ? `Superás el tope por ${money(after.value - after.target, c)}`
            : `Te quedan ${money(after.target - after.value, c)}`,
        tone: after.status === "exceeded" ? "danger" : after.status === "near" ? "warning" : "neutral",
      }
  }
}

export function computeMovementImpact({
  draft,
  movements,
  budgets,
  goals,
  goalScopes,
  excludeMovementId,
}: MovementImpactInput): MovementImpactItem[] {
  if (!(draft.amount > 0) || !draft.account_id || !draft.date) return []
  if (draft.type !== "income" && draft.type !== "expense") return []

  const base = excludeMovementId ? movements.filter((m) => m.id !== excludeMovementId) : movements
  // A future-dated draft is previewed as if its date had arrived.
  const withDraft = [...base, { ...draft, is_future: false }]
  const ref = parseISO(draft.date)

  const items: MovementImpactItem[] = []

  for (const budget of budgets) {
    if (budget.status !== "active") continue
    const item = budgetItem(budget, computeBudgetProgress(budget, base, ref), computeBudgetProgress(budget, withDraft, ref))
    if (item) items.push(item)
  }

  for (const goal of goals) {
    if (goal.status !== "active") continue
    const scope = goalScopes.get(goal.id) ?? { accountIds: [], categoryIds: [] }
    const item = goalItem(goal, computeGoalProgress(goal, base, scope), computeGoalProgress(goal, withDraft, scope))
    if (item) items.push(item)
  }

  return items
}
