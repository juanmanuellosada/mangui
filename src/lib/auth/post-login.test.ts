import { describe, expect, it } from "vitest"
import { hasPendingOAuth, postLoginTarget, safeAppPath } from "./post-login"

const ORIGIN = "https://app.test"
const AUTHORIZE = `${ORIGIN}/api/auth/oauth2/authorize?client_id=c1&response_type=code&sig=abc`

const CONSENT = `${ORIGIN}/api/mcp/consent?client_id=c1&sig=abc`
const CLIENT_CALLBACK = "https://claude.ai/api/mcp/auth_callback?code=xyz&state=s"

describe("postLoginTarget", () => {
  it("continues the OAuth flow when sign-in answers with the next step of a pending authorization", () => {
    // The server resumes the authorization in the sign-in call itself: the
    // next step is the consent page, or the client's redirect once consented.
    for (const url of [CONSENT, CLIENT_CALLBACK]) {
      expect(postLoginTarget({ data: { redirect: true, url }, origin: ORIGIN, oauthPending: true })).toEqual({
        kind: "oauth",
        url,
      })
    }
  })

  it("returns to the authorize endpoint when that is what the server answers", () => {
    expect(postLoginTarget({ data: { redirect: true, url: AUTHORIZE }, origin: ORIGIN, oauthPending: true })).toEqual({
      kind: "oauth",
      url: AUTHORIZE,
    })
  })

  it("accepts a relative continuation", () => {
    expect(
      postLoginTarget({ data: { redirect: true, url: "/api/mcp/consent?a=1" }, origin: ORIGIN, oauthPending: true })
    ).toEqual({ kind: "oauth", url: `${ORIGIN}/api/mcp/consent?a=1` })
  })

  it("never follows a redirect when no signed OAuth query was on the page", () => {
    expect(postLoginTarget({ data: { redirect: true, url: CLIENT_CALLBACK }, origin: ORIGIN, oauthPending: false })).toEqual({
      kind: "app",
      path: "/inicio",
    })
  })

  it("never follows a script or data URL even for a pending flow", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd"]) {
      expect(postLoginTarget({ data: { redirect: true, url }, origin: ORIGIN, oauthPending: true })).toEqual({
        kind: "app",
        path: "/inicio",
      })
    }
  })

  it("goes to the app (default /inicio) when there is no pending OAuth flow", () => {
    expect(postLoginTarget({ data: {}, origin: ORIGIN, oauthPending: false })).toEqual({ kind: "app", path: "/inicio" })
    expect(postLoginTarget({ data: null, origin: ORIGIN, oauthPending: true })).toEqual({ kind: "app", path: "/inicio" })
  })

  it("honours a same-app redirectTo and rejects an external one", () => {
    expect(postLoginTarget({ data: {}, origin: ORIGIN, oauthPending: false, redirectTo: "/cuentas" })).toEqual({
      kind: "app",
      path: "/cuentas",
    })
    for (const redirectTo of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      expect(postLoginTarget({ data: {}, origin: ORIGIN, oauthPending: false, redirectTo })).toEqual({
        kind: "app",
        path: "/inicio",
      })
    }
  })

  it("lets a pending OAuth flow win over redirectTo", () => {
    expect(
      postLoginTarget({ data: { redirect: true, url: CONSENT }, origin: ORIGIN, oauthPending: true, redirectTo: "/cuentas" })
    ).toEqual({ kind: "oauth", url: CONSENT })
  })
})

describe("hasPendingOAuth", () => {
  it("is true only for a page URL carrying a signed OAuth query", () => {
    expect(hasPendingOAuth("?client_id=c1&sig=abc&ba_param=client_id&ba_param=sig")).toBe(true)
    expect(hasPendingOAuth("?client_id=c1")).toBe(false)
    expect(hasPendingOAuth("?redirectTo=/cuentas")).toBe(false)
    expect(hasPendingOAuth("")).toBe(false)
  })
})

describe("safeAppPath", () => {
  it("keeps plain app paths", () => {
    expect(safeAppPath("/reset-password")).toBe("/reset-password")
    expect(safeAppPath("/cuotas/0b1c-22")).toBe("/cuotas/0b1c-22")
  })

  it.each([
    "/%5Cevil.com",
    "/%09/evil.com",
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "/a?x=//evil.com",
    "evil.com",
    "",
    null,
    undefined,
  ])("falls back for %s", (raw) => {
    expect(safeAppPath(raw as string | null | undefined)).toBe("/inicio")
  })
})
