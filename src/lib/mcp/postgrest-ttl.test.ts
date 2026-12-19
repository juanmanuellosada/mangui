import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { signPostgrestToken } from "@/lib/supabase/postgrest"

const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())

describe("signPostgrestToken ttl", () => {
  beforeEach(() => {
    vi.stubEnv("POSTGREST_URL", "http://rest:3000")
    vi.stubEnv("POSTGREST_JWT_SECRET", "test-secret")
  })
  afterEach(() => vi.unstubAllEnvs())

  it("keeps one hour as the default lifetime and accepts a shorter ttl", () => {
    const claims = { role: "authenticated", sub: "u1" } as const
    expect(payloadOf(signPostgrestToken(claims, 1000)).exp).toBe(4600)
    expect(payloadOf(signPostgrestToken(claims, 1000, 300)).exp).toBe(1300)
  })

  it("passes client_id through as a claim", () => {
    const token = signPostgrestToken({ role: "authenticated", sub: "u1", client_id: "c1" }, 1000)
    expect(payloadOf(token).client_id).toBe("c1")
  })
})
