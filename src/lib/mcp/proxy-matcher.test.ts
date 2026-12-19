import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: vi.fn() }))

import { config } from "@/proxy"

// Next compiles `matcher` with path-to-regexp; for this pattern an anchored
// RegExp is equivalent.
const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path)

describe("proxy matcher", () => {
  it.each([
    "/api/mcp",
    "/api/mcp/consent",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/api/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/api/auth",
  ])("leaves %s alone, so it is never redirected to /login", (path) => {
    expect(matches(path)).toBe(false)
  })

  it.each(["/inicio", "/login", "/api/ai/chat", "/api/auth/sign-in/email", "/"])("still guards %s", (path) => {
    expect(matches(path)).toBe(true)
  })
})
