import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { createMcpClient, MCP_TOKEN_TTL_SECONDS } from "./client"

describe("createMcpClient", () => {
  beforeEach(() => {
    vi.stubEnv("POSTGREST_URL", "http://rest:3000")
    vi.stubEnv("POSTGREST_JWT_SECRET", "test-secret")
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("talks to PostgREST as the user, tagged with the OAuth client, never as service_role", async () => {
    const fetchMock = vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const client = createMcpClient({ userId: "u1", clientId: "client-abc" })
    await client.from("accounts").select("id")

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const bearer = new Headers(init.headers).get("authorization")!.replace("Bearer ", "")
    const payload = JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString())
    expect(payload).toMatchObject({ role: "authenticated", sub: "u1", client_id: "client-abc" })
    expect(payload.role).not.toBe("service_role")
  })

  it("signs a short-lived token", async () => {
    const fetchMock = vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)

    const before = Math.floor(Date.now() / 1000)
    await createMcpClient({ userId: "u1", clientId: "c" }).from("accounts").select("id")

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const bearer = new Headers(init.headers).get("authorization")!.replace("Bearer ", "")
    const { exp } = JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString())
    expect(MCP_TOKEN_TTL_SECONDS).toBeLessThanOrEqual(300)
    expect(exp - before).toBeLessThanOrEqual(MCP_TOKEN_TTL_SECONDS + 2)
    expect(exp - before).toBeGreaterThan(0)
  })
})
