"use client"

import { useDeferredValue, useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { Target, Wallet } from "lucide-react"
import { format, parseISO } from "date-fns"
import { createClient } from "@/lib/supabase/client"
import { BUDGETS_KEY, type Budget } from "@/lib/budgets"
import { GOALS_KEY } from "@/lib/goals"
import { fetchBudgetMovements } from "@/lib/budget-income"
import { todayAR } from "@/lib/date-utils"
import { cn } from "@/lib/utils"
import { computeMovementImpact, type ImpactMovement, type ImpactTone } from "@/lib/movement-impact"
import {
  buildScopeMap,
  fetchGoalAccounts,
  fetchGoalCategories,
  fetchGoals,
  GOAL_ACCOUNTS_KEY,
  GOAL_CATEGORIES_KEY,
} from "@/components/goals/goals-list"

async function fetchBudgets(): Promise<Budget[]> {
  const supabase = createClient()
  const { data, error } = await supabase
    .from("budgets")
    .select("*")
    .order("created_at", { ascending: false })
  if (error) throw error
  return data
}

const TONE_CLASS: Record<ImpactTone, string> = {
  positive: "text-success",
  neutral: "text-foreground",
  warning: "text-amber-600 dark:text-amber-400",
  danger: "text-destructive",
}

/**
 * Live preview of which budgets and goals the movement being edited affects,
 * and how. Renders nothing when the movement touches none of them.
 */
export function MovementImpact({
  draft,
  excludeMovementId,
}: {
  draft: ImpactMovement
  /** Edit mode: id of the persisted movement the draft replaces. */
  excludeMovementId?: string
}) {
  const enabled = draft.amount > 0 && !!draft.account_id

  const { data: budgets = [] } = useQuery({ queryKey: BUDGETS_KEY, queryFn: fetchBudgets, enabled })
  const { data: goals = [] } = useQuery({ queryKey: GOALS_KEY, queryFn: fetchGoals, enabled })
  const { data: goalAccountRows = [] } = useQuery({ queryKey: GOAL_ACCOUNTS_KEY, queryFn: fetchGoalAccounts, enabled })
  const { data: goalCategoryRows = [] } = useQuery({ queryKey: GOAL_CATEGORIES_KEY, queryFn: fetchGoalCategories, enabled })
  const hasTargets = budgets.length > 0 || goals.length > 0
  const { data: movements = [] } = useQuery({
    queryKey: ["movements", "budgets-complete"],
    queryFn: () => fetchBudgetMovements(createClient()),
    enabled: enabled && hasTargets,
  })

  // The form rebuilds `draft` on every render; key the work on its values.
  const draftKey = useDeferredValue(JSON.stringify(draft))
  const items = useMemo(
    () =>
      computeMovementImpact({
        draft: JSON.parse(draftKey) as ImpactMovement,
        movements,
        budgets,
        goals,
        goalScopes: buildScopeMap(goalAccountRows, goalCategoryRows),
        excludeMovementId,
      }),
    [draftKey, movements, budgets, goals, goalAccountRows, goalCategoryRows, excludeMovementId]
  )

  if (!enabled || items.length === 0) return null

  const isFuture = draft.date > todayAR()

  return (
    <section
      aria-live="polite"
      aria-label="Impacto en presupuestos y metas"
      className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 space-y-2 animate-in fade-in duration-200"
    >
      <p className="text-xs font-medium text-muted-foreground">
        Impacto en presupuestos y metas
        {isFuture && <> · cuenta desde el {format(parseISO(draft.date), "dd/MM")}</>}
      </p>
      <ul className="space-y-2">
        {items.map((item) => {
          const Icon = item.kind === "budget" ? Wallet : Target
          return (
            <li key={`${item.kind}-${item.id}`} className="flex items-start gap-2 text-xs">
              <Icon
                className="h-3.5 w-3.5 mt-0.5 shrink-0 text-muted-foreground"
                aria-label={item.kind === "budget" ? "Presupuesto" : "Meta"}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold truncate" title={item.name}>{item.name}</span>
                  <span className={cn("tabular-nums font-semibold shrink-0", TONE_CLASS[item.tone])}>
                    {item.headline}
                  </span>
                </div>
                <p
                  className={cn(
                    "tabular-nums leading-relaxed",
                    item.tone === "danger" ? "text-destructive font-medium" : "text-muted-foreground"
                  )}
                >
                  {item.detail}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
