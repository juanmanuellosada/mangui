import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { MAX_SIGNED_URL_TTL_SECONDS, signStorageToken, verifyStorageToken } from "./signed-url"

describe("storage signed URL tokens", () => {
  beforeEach(() => vi.stubEnv("BETTER_AUTH_SECRET", "test-secret"))
  afterEach(() => vi.unstubAllEnvs())

  it("verifies only for the same bucket and path before expiry", () => {
    const now = 1_000_000
    const token = signStorageToken("attachments", "u/f.pdf", 60, now)
    expect(verifyStorageToken(token, "attachments", "u/f.pdf", now + 59)).toBe(true)
    expect(verifyStorageToken(token, "attachments", "u/f.pdf", now + 60)).toBe(false)
    expect(verifyStorageToken(token, "attachments", "u/g.pdf", now)).toBe(false)
    expect(verifyStorageToken(token, "icons", "u/f.pdf", now)).toBe(false)
  })

  it("rejects tampered tokens and tokens signed with another secret", () => {
    const now = 1_000_000
    const token = signStorageToken("attachments", "u/f.pdf", 60, now)
    const [payload, sig] = token.split(".")
    const forged = Buffer.from(JSON.stringify({ b: "attachments", p: "v/x.pdf", e: now + 60 })).toString("base64url")
    expect(verifyStorageToken(`${forged}.${sig}`, "attachments", "v/x.pdf", now)).toBe(false)
    expect(verifyStorageToken(`${payload}.${sig}.x`, "attachments", "u/f.pdf", now)).toBe(false)
    vi.stubEnv("BETTER_AUTH_SECRET", "other-secret")
    expect(verifyStorageToken(token, "attachments", "u/f.pdf", now)).toBe(false)
  })

  it("caps the lifetime at 7 days", () => {
    const now = 1_000_000
    const token = signStorageToken("attachments", "u/f.pdf", 10 * MAX_SIGNED_URL_TTL_SECONDS, now)
    expect(verifyStorageToken(token, "attachments", "u/f.pdf", now + MAX_SIGNED_URL_TTL_SECONDS - 1)).toBe(true)
    expect(verifyStorageToken(token, "attachments", "u/f.pdf", now + MAX_SIGNED_URL_TTL_SECONDS)).toBe(false)
  })
})
