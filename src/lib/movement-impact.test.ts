import { describe, it, expect } from "vitest"
import type { Budget } from "./budgets"
import type { Goal, GoalScope } from "./goals"
import { computeMovementImpact, type ImpactMovement } from "./movement-impact"
import { formatCurrency } from "./utils"

const ars = (n: number) => formatCurrency(n, "ARS")

function makeBudget(overrides: Partial<Budget> = {}): Budget {
  return {
    id: "b1",
    user_id: "u1",
    name: "Supermercado",
    limit_amount: 1000,
    limit_mode: "fixed",
    income_percentage: null,
    currency: "ARS",
    period: "monthly",
    start_date: "2026-01-01",
    end_date: null,
    is_recurring: true,
    status: "active",
    category_ids: ["cat-super"],
    account_ids: [],
    icon: null,
    rollover_enabled: false,
    alert_threshold: 80,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  } as Budget
}

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: "g1",
    user_id: "u1",
    name: "Ahorro noviembre",
    type: "saving",
    currency: "ARS",
    period: "monthly",
    recurring: false,
    start_date: "2026-11-01",
    end_date: "2026-11-30",
    status: "active",
    is_global: true,
    target_amount: 1000,
    target_percent: null,
    baseline_amount: null,
    deadline: null,
    icon: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    ...overrides,
  } as Goal
}

function mov(overrides: Partial<ImpactMovement> = {}): ImpactMovement {
  return {
    type: "expense",
    is_future: false,
    date: "2026-11-10",
    category_id: "cat-super",
    account_id: "acc-1",
    amount: 100,
    converted_amount: null,
    original_currency: "ARS",
    ...overrides,
  }
}

const noScopes = new Map<string, GoalScope>()

function run(draft: ImpactMovement, opts: {
  movements?: ImpactMovement[]
  budgets?: Budget[]
  goals?: Goal[]
  goalScopes?: Map<string, GoalScope>
  excludeMovementId?: string
} = {}) {
  return computeMovementImpact({
    draft,
    movements: opts.movements ?? [],
    budgets: opts.budgets ?? [],
    goals: opts.goals ?? [],
    goalScopes: opts.goalScopes ?? noScopes,
    excludeMovementId: opts.excludeMovementId,
  })
}

describe("computeMovementImpact — budgets", () => {
  it("shows before → after usage and remaining for an expense in scope", () => {
    const items = run(mov({ amount: 200 }), {
      movements: [mov({ id: "m0", amount: 500 })],
      budgets: [makeBudget()],
    })
    expect(items).toEqual([
      { id: "b1", kind: "budget", name: "Supermercado", headline: "50% → 70%", detail: `Te quedan ${ars(300)}`, tone: "neutral" },
    ])
  })

  it("warns with the overspent amount when the expense exceeds the limit", () => {
    const [item] = run(mov({ amount: 400 }), {
      movements: [mov({ id: "m0", amount: 800 })],
      budgets: [makeBudget()],
    })
    expect(item.headline).toBe("80% → 120%")
    expect(item.detail).toBe(`Te pasás por ${ars(200)}`)
    expect(item.tone).toBe("danger")
  })

  it("marks near-limit usage as warning", () => {
    const [item] = run(mov({ amount: 850 }), { budgets: [makeBudget()] })
    expect(item.tone).toBe("warning")
  })

  it("ignores budgets outside the movement's category or account", () => {
    expect(run(mov({ category_id: "cat-other" }), { budgets: [makeBudget()] })).toEqual([])
    expect(run(mov(), { budgets: [makeBudget({ account_ids: ["acc-2"] })] })).toEqual([])
  })

  it("ignores paused budgets", () => {
    expect(run(mov(), { budgets: [makeBudget({ status: "paused" })] })).toEqual([])
  })

  it("shows the raised limit when income feeds a percentage budget", () => {
    const budget = makeBudget({ limit_mode: "percentage", income_percentage: 10, category_ids: [] })
    const [item] = run(mov({ type: "income", amount: 1000, category_id: null }), {
      movements: [mov({ id: "m0", type: "income", amount: 1000, category_id: null }), mov({ id: "m1", amount: 50 })],
      budgets: [budget],
    })
    expect(item.headline).toBe("50% → 25%")
    expect(item.detail).toBe(`Límite ${ars(100)} → ${ars(200)} · Te quedan ${ars(150)}`)
    expect(item.tone).toBe("positive")
  })

  it("explains a percentage budget without income in the period", () => {
    const budget = makeBudget({ limit_mode: "percentage", income_percentage: 10 })
    const [item] = run(mov({ amount: 100 }), { budgets: [budget] })
    expect(item.headline).toBe("Sin ingresos en el período")
    expect(item.detail).toBe(`Gastado ${ars(0)} → ${ars(100)}`)
  })

  it("replaces the edited movement instead of counting it twice", () => {
    const [item] = run(mov({ amount: 300 }), {
      movements: [mov({ id: "m-edit", amount: 300 })],
      budgets: [makeBudget()],
      excludeMovementId: "m-edit",
    })
    expect(item.headline).toBe("0% → 30%")
  })

  it("previews a future-dated expense against the period it falls in", () => {
    const [item] = run(mov({ date: "2027-02-10", is_future: true, amount: 100 }), {
      movements: [mov({ id: "m0", amount: 900 })],
      budgets: [makeBudget()],
    })
    expect(item.headline).toBe("0% → 10%")
  })

  it("uses the converted amount for a USD expense in an ARS budget", () => {
    const [item] = run(mov({ amount: 1, original_currency: "USD", converted_amount: 250 }), {
      budgets: [makeBudget()],
    })
    expect(item.headline).toBe("0% → 25%")
  })
})

describe("computeMovementImpact — goals", () => {
  it("lowers a saving goal's net on expense", () => {
    const [item] = run(mov({ amount: 200 }), {
      movements: [mov({ id: "m0", type: "income", amount: 1000 })],
      goals: [makeGoal()],
    })
    expect(item).toEqual({
      id: "g1",
      kind: "goal",
      name: "Ahorro noviembre",
      headline: `Neto ${ars(1000)} → ${ars(800)}`,
      detail: `80% de ${ars(1000)}`,
      tone: "warning",
    })
  })

  it("marks a saving goal as danger when the net turns negative", () => {
    const [item] = run(mov({ amount: 200 }), { goals: [makeGoal()] })
    expect(item.tone).toBe("danger")
  })

  it("advances an income goal on income", () => {
    const [item] = run(mov({ type: "income", amount: 400, category_id: null }), {
      goals: [makeGoal({ type: "income" })],
    })
    expect(item.headline).toBe("0% → 40%")
    expect(item.detail).toBe(`Faltan ${ars(600)}`)
    expect(item.tone).toBe("positive")
  })

  it("does not affect an income goal with an expense", () => {
    expect(run(mov(), { goals: [makeGoal({ type: "income" })] })).toEqual([])
  })

  it("shows usage of a reduction goal's cap", () => {
    const [item] = run(mov({ amount: 1200 }), { goals: [makeGoal({ type: "reduction" })] })
    expect(item.headline).toBe("0% → 120% del tope")
    expect(item.detail).toBe(`Superás el tope por ${ars(200)}`)
    expect(item.tone).toBe("danger")
  })

  it("respects goal scope, period and status", () => {
    const scoped = new Map<string, GoalScope>([["g1", { accountIds: [], categoryIds: ["cat-other"] }]])
    expect(run(mov(), { goals: [makeGoal({ is_global: false })], goalScopes: scoped })).toEqual([])
    expect(run(mov({ date: "2026-12-05" }), { goals: [makeGoal()] })).toEqual([])
    expect(run(mov(), { goals: [makeGoal({ status: "completed" })] })).toEqual([])
  })
})

describe("computeMovementImpact — empty drafts", () => {
  it("returns nothing without an amount or account", () => {
    expect(run(mov({ amount: 0 }), { budgets: [makeBudget()] })).toEqual([])
    expect(run(mov({ account_id: "" }), { budgets: [makeBudget()] })).toEqual([])
  })
})
