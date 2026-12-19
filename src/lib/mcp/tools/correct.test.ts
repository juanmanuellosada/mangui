import { describe, expect, it } from "vitest"
import { MOVEMENT_COLUMNS, TRANSFER_COLUMNS, corregirFila } from "./correct"
import { fakeClient } from "./test-helpers"

const MOV = "11111111-1111-4111-8111-111111111111"
const TRF = "22222222-2222-4222-8222-222222222222"
const ARS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const ARS2 = "aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb"
const CARD = "aaaaaaaa-aaaa-4aaa-8aaa-cccccccccccc"
const USD = "aaaaaaaa-aaaa-4aaa-8aaa-dddddddddddd"
const EXPENSE_CAT = "cccccccc-cccc-4ccc-8ccc-111111111111"
const INCOME_CAT = "cccccccc-cccc-4ccc-8ccc-222222222222"
const TODAY = "2026-12-19"

function tables(movement: Record<string, unknown> = {}) {
  return {
    accounts: [
      { id: ARS, type: "caja_ahorro", currency: "ARS" },
      { id: ARS2, type: "efectivo", currency: "ARS" },
      { id: CARD, type: "tarjeta_credito", currency: "ARS" },
      { id: USD, type: "caja_ahorro", currency: "USD" },
    ],
    categories: [
      { id: EXPENSE_CAT, type: "expense" },
      { id: INCOME_CAT, type: "income" },
    ],
    movements: [
      {
        id: MOV,
        type: "expense",
        amount: 100,
        original_currency: "ARS",
        converted_amount: null,
        installment_purchase_id: null,
        account_id: ARS,
        category_id: null,
        date: "2026-12-01",
        ...movement,
      },
    ],
    transfers: [{ id: TRF, from_account_id: ARS, to_account_id: ARS2, from_amount: 10, to_amount: 10, date: "2026-12-01" }],
  }
}

async function run(
  table: "movements" | "transfers",
  id: string,
  changes: Record<string, unknown>,
  data = tables(),
  updateError?: string
) {
  const fake = fakeClient({ tables: data, updateError })
  const result = await corregirFila(fake.client, { table, id, changes }, TODAY)
  return { result, updates: fake.calls.filter((c) => c.op === "update") }
}

describe("corregirFila column allow-list", () => {
  it("exposes exactly the columns of the spec", () => {
    expect([...MOVEMENT_COLUMNS].sort()).toEqual(["account_id", "amount", "category_id", "date", "note"])
    expect([...TRANSFER_COLUMNS].sort()).toEqual(
      ["date", "from_account_id", "from_amount", "note", "to_account_id", "to_amount"]
    )
  })

  it.each([
    "user_id",
    "id",
    "type",
    "tags",
    "is_future",
    "converted_amount",
    "original_currency",
    "dollar_type",
    "installment_purchase_id",
    "import_statement_id",
    "created_at",
    "settles_previous",
  ])("rejects movements.%s and writes nothing", async (column) => {
    const { result, updates } = await run("movements", MOV, { note: "ok", [column]: "x" })
    expect(result.ok).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it.each(["user_id", "id", "tags", "is_future", "recurring_id", "created_at"])(
    "rejects transfers.%s and writes nothing",
    async (column) => {
      const { result, updates } = await run("transfers", TRF, { note: "ok", [column]: "x" })
      expect(result.ok).toBe(false)
      expect(updates).toHaveLength(0)
    }
  )

  it("never lets a __proto__ key smuggle user_id into the update", async () => {
    const changes = JSON.parse('{"__proto__":{"user_id":"99999999-9999-4999-8999-999999999999"},"note":"x"}')
    for (const table of ["movements", "transfers"] as const) {
      const { result, updates } = await run(table, table === "movements" ? MOV : TRF, changes)
      for (const update of updates) {
        const sent = JSON.stringify(update)
        expect(sent).not.toContain("user_id")
        expect(sent).not.toContain("9999")
      }
      expect(result.ok === false || updates.length === 1).toBe(true)
    }
  })

  it("rejects an empty change set", async () => {
    const { result, updates } = await run("movements", MOV, {})
    expect(result.ok).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it("rejects a table outside movements and transfers", async () => {
    const fake = fakeClient({ tables: tables() })
    const result = await corregirFila(fake.client, { table: "profiles" as never, id: MOV, changes: { note: "x" } }, TODAY)
    expect(result.ok).toBe(false)
    expect(fake.calls).toHaveLength(0)
  })
})

describe("corregirFila movements", () => {
  it("updates only the requested allowed columns, by id", async () => {
    const { result, updates } = await run("movements", MOV, { category_id: EXPENSE_CAT, note: "Netflix" })
    expect(result.ok).toBe(true)
    expect(updates).toHaveLength(1)
    expect(updates[0].patch).toEqual({ category_id: EXPENSE_CAT, note: "Netflix" })
    expect(updates[0].filters).toContainEqual(["id", MOV])
  })

  it("keeps is_future in step with a corrected date, as the app does", async () => {
    const { updates } = await run("movements", MOV, { date: "2026-12-30" })
    expect(updates[0].patch).toEqual({ date: "2026-12-30", is_future: true })
  })

  it("fails when the row is not visible to the user", async () => {
    const { result, updates } = await run("movements", "99999999-9999-4999-8999-999999999999", { note: "x" })
    expect(result.ok).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it("rejects a category of the other type", async () => {
    const { result } = await run("movements", MOV, { category_id: INCOME_CAT })
    expect(result.ok).toBe(false)
  })

  it("rejects moving an income to a credit card", async () => {
    const { result } = await run("movements", MOV, { account_id: CARD }, tables({ type: "income" }))
    expect(result.ok).toBe(false)
  })

  it("rejects an account in another currency than the movement", async () => {
    const { result } = await run("movements", MOV, { account_id: USD })
    expect(result.ok).toBe(false)
  })

  it("rejects changing the amount or account of a converted movement", async () => {
    const converted = tables({ account_id: CARD, original_currency: "USD", converted_amount: 5000 })
    expect((await run("movements", MOV, { amount: 120 }, converted)).result.ok).toBe(false)
    expect((await run("movements", MOV, { account_id: ARS }, converted)).result.ok).toBe(false)
  })

  it("rejects changing amount, date or account of an installment", async () => {
    const installment = tables({ installment_purchase_id: "33333333-3333-4333-8333-333333333333" })
    expect((await run("movements", MOV, { amount: 5 }, installment)).result.ok).toBe(false)
    expect((await run("movements", MOV, { note: "ok" }, installment)).result.ok).toBe(true)
  })

  it("reports a database error without claiming success", async () => {
    const { result } = await run("movements", MOV, { note: "x" }, tables(), "trigger said no")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("trigger said no")
  })
})

describe("corregirFila transfers", () => {
  it("updates the allowed columns and keeps is_future in step with the date", async () => {
    const { result, updates } = await run("transfers", TRF, { from_amount: 12, to_amount: 12, date: "2026-12-25" })
    expect(result.ok).toBe(true)
    expect(updates[0].patch).toEqual({ from_amount: 12, to_amount: 12, date: "2026-12-25", is_future: true })
  })

  it("rejects making both accounts the same", async () => {
    const { result, updates } = await run("transfers", TRF, { to_account_id: ARS })
    expect(result.ok).toBe(false)
    expect(updates).toHaveLength(0)
  })

  it("rejects different amounts between accounts of the same currency", async () => {
    const { result } = await run("transfers", TRF, { to_amount: 12 })
    expect(result.ok).toBe(false)
  })

  it("rejects an unknown account", async () => {
    const { result } = await run("transfers", TRF, { from_account_id: "aaaaaaaa-aaaa-4aaa-8aaa-999999999999" })
    expect(result.ok).toBe(false)
  })
})
