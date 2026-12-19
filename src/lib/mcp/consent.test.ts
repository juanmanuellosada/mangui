import { describe, expect, it } from "vitest"
import { redirectHosts } from "./consent"

describe("redirectHosts", () => {
  it("shows the host of each redirect URI once", () => {
    expect(
      redirectHosts(["https://claude.ai/api/mcp/auth_callback", "https://claude.ai/other", "http://localhost:6274/cb"])
    ).toEqual(["claude.ai", "localhost:6274"])
  })

  it("keeps the scheme for non-web redirects, which have no real host to read", () => {
    expect(redirectHosts(["cursor://anysphere.cursor-retrieval/oauth"])).toEqual(["cursor://anysphere.cursor-retrieval"])
  })

  it("ignores junk and tells a tricky host apart", () => {
    expect(redirectHosts(["not a url", 5, null, "https://claude.ai.evil.test/cb"])).toEqual(["claude.ai.evil.test"])
    expect(redirectHosts(undefined)).toEqual([])
  })
})
