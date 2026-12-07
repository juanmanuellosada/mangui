import { describe, expect, it } from "vitest"
import { NextRequest } from "next/server"
import { GET } from "./route"

function redirectFor(query: string) {
  const res = GET(new NextRequest(`https://app.test/auth/callback${query}`)) as unknown as Promise<Response>
  return res.then((r) => r.headers.get("location"))
}

describe("legacy /auth/callback", () => {
  it("forwards to a plain app path", async () => {
    expect(await redirectFor("?next=/reset-password")).toBe("https://app.test/reset-password")
  })

  it.each(["/%5Cevil.com", "/%09/evil.com", "//evil.com", "https://evil.com", "/a?x=//evil.com"])(
    "never leaves the app for next=%s",
    async (next) => {
      expect(await redirectFor(`?next=${next}`)).toBe("https://app.test/inicio")
    }
  )

  it("sends OAuth errors to the login page", async () => {
    expect(await redirectFor("?error=access_denied")).toBe("https://app.test/login?error=oauth")
  })
})
