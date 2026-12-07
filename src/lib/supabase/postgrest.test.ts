import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { postgrestClient, signPostgrestToken } from "./postgrest"

describe("postgrestClient", () => {
  beforeEach(() => {
    vi.stubEnv("POSTGREST_URL", "http://rest:3000")
    vi.stubEnv("POSTGREST_JWT_SECRET", "test-secret")
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("sends the signed token to PostgREST at / even when client.auth is replaced", async () => {
    const fetchMock = vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const token = signPostgrestToken({ role: "authenticated", sub: "u1" })
    const client = postgrestClient(token)
    // server.ts swaps client.auth for a Better Auth shim without getSession().
    Object.defineProperty(client, "auth", { value: { getUser: async () => ({}) } })

    const { error } = await client.from("profiles").select("id")

    expect(error).toBeNull()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("http://rest:3000/profiles?select=id")
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${token}`)
  })

  it("signs role and sub into the token", () => {
    const token = signPostgrestToken({ role: "authenticated", sub: "u1" }, 1000)
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())
    expect(payload).toEqual({ role: "authenticated", sub: "u1", iat: 1000, exp: 4600 })
  })
})
