import { describe, expect, it } from "vitest"
import { registrarLote } from "./batch"
import { fakeClient } from "./test-helpers"

const ARS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const ARS2 = "aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb"
const CARD = "aaaaaaaa-aaaa-4aaa-8aaa-cccccccccccc"
const USD = "aaaaaaaa-aaaa-4aaa-8aaa-dddddddddddd"
const UNKNOWN = "aaaaaaaa-aaaa-4aaa-8aaa-999999999999"
const EXPENSE_CAT = "cccccccc-cccc-4ccc-8ccc-111111111111"
const INCOME_CAT = "cccccccc-cccc-4ccc-8ccc-222222222222"
const TODAY = "2026-12-19"

const tables = {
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
}

const okRpc = { mcp_apply_batch: { data: { movements: ["m1"], transfers: [] }, error: null } }

const expense = {
  type: "expense" as const,
  amount: 1500.5,
  account_id: ARS,
  category_id: EXPENSE_CAT,
  date: "2026-12-18",
  note: "Netflix",
  tags: ["galicia"],
}

async function run(input: Record<string, unknown>, rpc: object = okRpc) {
  const fake = fakeClient({ tables, rpc: rpc as never })
  const result = await registrarLote(fake.client, input as never, TODAY)
  return { result, rpcCalls: fake.rpcCalls }
}

function errorsOf(result: Awaited<ReturnType<typeof registrarLote>>) {
  if (result.ok) throw new Error("expected a rejection")
  return result.errors.join("\n")
}

type Args = Record<string, Record<string, unknown>[]>

describe("registrarLote", () => {
  it("writes the whole batch with one RPC call, tags and note as given", async () => {
    const { result, rpcCalls } = await run({
      movements: [expense],
      transfers: [
        { from_account_id: ARS, to_account_id: ARS2, from_amount: 100, to_amount: 100, date: TODAY, note: "x" },
      ],
      learning: [{ note: "Netflix", category_id: EXPENSE_CAT }],
    })
    expect(result.ok).toBe(true)
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0].fn).toBe("mcp_apply_batch")
    const args = rpcCalls[0].args as Args
    expect(args.p_movements[0]).toMatchObject({
      type: "expense",
      amount: 1500.5,
      original_currency: "ARS",
      converted_amount: null,
      dollar_type: null,
      note: "Netflix",
      tags: ["galicia"],
      is_future: false,
    })
    expect(args.p_transfers[0]).toMatchObject({ from_amount: 100, to_amount: 100, is_future: false })
    expect(args.p_learning).toEqual([{ merchant_key: "netflix", category_id: EXPENSE_CAT }])
    expect(JSON.stringify(args)).not.toContain("user_id")
  })

  it("marks a movement dated after today as future", async () => {
    const { rpcCalls } = await run({ movements: [{ ...expense, date: "2026-12-20" }] })
    expect((rpcCalls[0].args as Args).p_movements[0].is_future).toBe(true)
  })

  it("rejects an empty batch without calling the database", async () => {
    const { result, rpcCalls } = await run({})
    expect(errorsOf(result)).toMatch(/vac[ií]o/i)
    expect(rpcCalls).toHaveLength(0)
  })

  it("rejects everything when a single item is invalid, naming every problem", async () => {
    const semantic = await run({
      movements: [expense, { ...expense, account_id: UNKNOWN }, { ...expense, category_id: INCOME_CAT }],
    })
    const semanticText = errorsOf(semantic.result)
    expect(semanticText).toContain("movements[1]")
    expect(semanticText).toContain("movements[2]")
    expect(semanticText).not.toContain("movements[0]")
    expect(semantic.rpcCalls).toHaveLength(0)

    const shape = await run({
      movements: [expense, { ...expense, date: "2026-02-31" }, { ...expense, amount: 10.123 }],
    })
    const shapeText = errorsOf(shape.result)
    expect(shapeText).toContain("movements[1]")
    expect(shapeText).toContain("movements[2]")
    expect(shapeText).not.toContain("movements[0]")
    expect(shape.rpcCalls).toHaveLength(0)
  })

  it("requires converted_amount for a foreign-currency movement on a credit card", async () => {
    const usd = { ...expense, account_id: CARD, original_currency: "USD" }
    const missing = await run({ movements: [usd] })
    expect(errorsOf(missing.result)).toMatch(/converted_amount/)

    const ok = await run({ movements: [{ ...usd, converted_amount: 12000, dollar_type: "tarjeta" }] })
    expect(ok.result.ok).toBe(true)
    expect((ok.rpcCalls[0].args as Args).p_movements[0]).toMatchObject({
      original_currency: "USD",
      converted_amount: 12000,
      dollar_type: "tarjeta",
    })
  })

  it("rejects a currency that differs from a non-credit account", async () => {
    const { result } = await run({ movements: [{ ...expense, original_currency: "USD", converted_amount: 5 }] })
    expect(errorsOf(result)).toMatch(/tarjeta/i)
  })

  it("rejects converted_amount when the currencies match", async () => {
    const { result } = await run({ movements: [{ ...expense, converted_amount: 5 }] })
    expect(errorsOf(result)).toMatch(/converted_amount/)
  })

  it("rejects an income on a credit card", async () => {
    const { result } = await run({
      movements: [{ ...expense, type: "income", category_id: INCOME_CAT, account_id: CARD }],
    })
    expect(errorsOf(result)).toMatch(/tarjeta/i)
  })

  it("rejects a transfer to the same account and one with unknown accounts", async () => {
    const { result } = await run({
      transfers: [
        { from_account_id: ARS, to_account_id: ARS, from_amount: 1, to_amount: 1, date: TODAY },
        { from_account_id: ARS, to_account_id: UNKNOWN, from_amount: 1, to_amount: 1, date: TODAY },
      ],
    })
    const text = errorsOf(result)
    expect(text).toContain("transfers[0]")
    expect(text).toContain("transfers[1]")
  })

  it("rejects a transfer between accounts of the same currency with different amounts", async () => {
    const { result } = await run({
      transfers: [{ from_account_id: ARS, to_account_id: ARS2, from_amount: 10, to_amount: 11, date: TODAY }],
    })
    expect(errorsOf(result)).toMatch(/misma moneda/i)
  })

  it("rejects a learning entry whose note carries no merchant key, or with an unknown category", async () => {
    const { result } = await run({
      movements: [expense],
      learning: [
        { note: "12 34", category_id: EXPENSE_CAT },
        { note: "Netflix", category_id: "cccccccc-cccc-4ccc-8ccc-999999999999" },
      ],
    })
    const text = errorsOf(result)
    expect(text).toContain("learning[0]")
    expect(text).toContain("learning[1]")
  })

  it("enforces the batch size caps", async () => {
    const many = Array.from({ length: 201 }, () => expense)
    const { result, rpcCalls } = await run({ movements: many })
    expect(errorsOf(result)).toMatch(/200/)
    expect(rpcCalls).toHaveLength(0)
  })

  it("rejects fields outside the allowed shape (user_id, is_future, ...)", async () => {
    const { result, rpcCalls } = await run({
      movements: [{ ...expense, user_id: "someone-else", is_future: true }],
    })
    expect(errorsOf(result)).toMatch(/movements\[0\]/)
    expect(rpcCalls).toHaveLength(0)
  })

  it("reports a database failure as a rejection of the whole batch", async () => {
    const { result } = await run(
      { movements: [expense] },
      { mcp_apply_batch: { data: null, error: { message: "boom" } } }
    )
    expect(errorsOf(result)).toContain("boom")
  })
})
