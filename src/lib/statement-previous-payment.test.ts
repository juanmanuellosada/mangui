import { describe, it, expect } from "vitest"
import { computePreviousPaymentFix, buildPreviousPaymentFixPayload } from "./statement-previous-payment"
import type { ParsedStatement, ParsedStatementLine } from "./ai/statement-schema"

function line(overrides: Partial<ParsedStatementLine> = {}): ParsedStatementLine {
  return {
    description: "DEV.IMP. RG 5617 30%",
    date: "2026-07-01",
    amount: 130704.72,
    currency: "ARS",
    amount_ars: null,
    installment_number: null,
    installment_total: null,
    is_subscription: false,
    is_refund: true,
    settles_previous: true,
    category_hint: null,
    ...overrides,
  }
}

function parsed(overrides: Partial<ParsedStatement> = {}): ParsedStatement {
  return {
    bank: "Galicia",
    account_idx: 0,
    account_hint: null,
    close_date: "2026-07-30",
    due_date: "2026-08-10",
    total_ars: 500000,
    total_usd: null,
    stamp_tax: null,
    previous_payment_ars: 460961.46,
    previous_payment_usd: 291.19,
    lines: [line()],
    upcoming_installments: null,
    ...overrides,
  }
}

const previous = {
  id: "st-prev",
  close_date: "2026-06-30",
  status: "pagado",
  paid_amount: 591666.18,
  paid_amount_usd: 291.19,
}

describe("computePreviousPaymentFix", () => {
  it("proposes the Galicia fix: registered 591.666,18 vs paid 460.961,46 (USD matches, ignored)", () => {
    expect(computePreviousPaymentFix(parsed(), [previous])).toEqual({
      statement_id: "st-prev",
      close_date: "2026-06-30",
      current_paid_ars: 591666.18,
      real_paid_ars: 460961.46,
      current_paid_usd: 291.19,
      real_paid_usd: null,
    })
  })

  it("returns null without a settles_previous refund line", () => {
    const p = parsed({ lines: [line({ settles_previous: false })] })
    expect(computePreviousPaymentFix(p, [previous])).toBeNull()
  })

  it("returns null when the registered payment already matches (within 0.005)", () => {
    const prev = { ...previous, paid_amount: 460961.46 }
    expect(computePreviousPaymentFix(parsed(), [prev])).toBeNull()
  })

  it("ignores a currency whose PDF value is null", () => {
    const p = parsed({ previous_payment_ars: null, previous_payment_usd: null })
    expect(computePreviousPaymentFix(p, [previous])).toBeNull()
  })

  it("fixes USD when only USD differs", () => {
    const prev = { ...previous, paid_amount: 460961.46, paid_amount_usd: 300 }
    const fix = computePreviousPaymentFix(parsed(), [prev])
    expect(fix?.real_paid_ars).toBeNull()
    expect(fix?.real_paid_usd).toBe(291.19)
  })

  it("picks the latest earlier statement and requires it to be pagado", () => {
    const older = { ...previous, id: "st-old", close_date: "2026-05-30" }
    const later = { ...previous, id: "st-later", close_date: "2026-08-30" }
    expect(computePreviousPaymentFix(parsed(), [older, previous, later])?.statement_id).toBe("st-prev")
    expect(computePreviousPaymentFix(parsed(), [older, { ...previous, status: "pendiente" }])).toBeNull()
  })

  it("returns null with no previous statement", () => {
    expect(computePreviousPaymentFix(parsed(), [])).toBeNull()
  })
})

describe("buildPreviousPaymentFixPayload", () => {
  it("only includes the currencies to fix", () => {
    const fix = computePreviousPaymentFix(parsed(), [previous])!
    expect(buildPreviousPaymentFixPayload(fix)).toEqual({ statement_id: "st-prev", paid_amount: 460961.46 })
  })
})
