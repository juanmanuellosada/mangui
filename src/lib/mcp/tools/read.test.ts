import { describe, expect, it } from "vitest"
import { buildPage, resolveOffset, resolvePageSize } from "../pagination"
import { consultarMovimientos, consultarTransferencias, listarCuentas } from "./read"
import { fakeClient } from "./test-helpers"

const ACC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

describe("pagination", () => {
  it("clamps the page size and parses the cursor defensively", () => {
    expect(resolvePageSize(undefined)).toBe(50)
    expect(resolvePageSize(9999)).toBe(200)
    expect(resolvePageSize(0)).toBe(1)
    expect(resolveOffset(undefined)).toBe(0)
    expect(resolveOffset("-3")).toBe(0)
    expect(resolveOffset("abc")).toBe(0)
    expect(resolveOffset("100")).toBe(100)
  })

  it("flags truncation and gives the next cursor from one extra row", () => {
    const page = buildPage([1, 2, 3], 10, 2)
    expect(page).toEqual({ items: [1, 2], truncated: true, nextCursor: "12" })
    expect(buildPage([1, 2], 0, 2)).toEqual({ items: [1, 2], truncated: false, nextCursor: null })
  })
})

describe("consultarMovimientos", () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({ id: `m${i}`, account_id: ACC, user_id: "secret" }))

  it("applies every filter and paginates with a cursor", async () => {
    const fake = fakeClient({ tables: { movements: rows } })
    const result = await consultarMovimientos(fake.client, {
      account_id: ACC,
      from: "2026-12-01",
      to: "2026-12-31",
      tag: "galicia",
      text: "net_flix%",
      limit: 2,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.items).toHaveLength(2)
    expect(result.truncated).toBe(true)
    expect(result.next_cursor).toBe("2")
    const filters = fake.calls[0].filters
    expect(filters).toContainEqual(["account_id", ACC])
    expect(filters).toContainEqual(["gte:date", "2026-12-01"])
    expect(filters).toContainEqual(["lte:date", "2026-12-31"])
    expect(filters).toContainEqual(["contains:tags", ["galicia"]])
    expect(filters).toContainEqual(["ilike:note", "%net\\_flix\\%%"])
    expect(filters).toContainEqual(["range", [0, 2]])
  })

  it("never returns user_id", async () => {
    const fake = fakeClient({ tables: { movements: rows } })
    const result = await consultarMovimientos(fake.client, {})
    expect(JSON.stringify(result)).not.toContain("secret")
  })

  it("rejects a malformed date range", async () => {
    const fake = fakeClient({ tables: { movements: rows } })
    const result = await consultarMovimientos(fake.client, { from: "ayer" })
    expect(result.ok).toBe(false)
  })
})

describe("consultarTransferencias", () => {
  it("matches an account on either side", async () => {
    const fake = fakeClient({ tables: { transfers: [] } })
    await consultarTransferencias(fake.client, { account_id: ACC })
    expect(fake.calls[0].filters).toContainEqual(["or", `from_account_id.eq.${ACC},to_account_id.eq.${ACC}`])
  })
})

describe("listarCuentas", () => {
  it("merges the current balance from account_balances into each account", async () => {
    const fake = fakeClient({
      tables: {
        accounts: [{ id: ACC, name: "Galicia", type: "caja_ahorro", currency: "ARS", user_id: "secret" }],
        account_balances: [{ account_id: ACC, current_balance: 1234.5 }],
      },
    })
    const result = await listarCuentas(fake.client)
    expect(result).toEqual([
      expect.objectContaining({ id: ACC, name: "Galicia", current_balance: 1234.5 }),
    ])
    expect(JSON.stringify(result)).not.toContain("secret")
  })
})
