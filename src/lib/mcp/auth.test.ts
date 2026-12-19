import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose"
import { createMcpProtectedRequestHandler } from "@better-auth/mcp"
import { createMcpGuard, type GrantCheck, type McpPrincipal } from "./auth"

const ISSUER = "https://app.test/api/auth"
const RESOURCE = "https://app.test/api/mcp"
const JWKS_URL = `${ISSUER}/jwks`
const METADATA_URL = "https://app.test/.well-known/oauth-protected-resource/api/mcp"
const USER_ID = "11111111-1111-4111-8111-111111111111"
const CLIENT_ID = "client-abc"

let signingKey: CryptoKey
let otherKey: CryptoKey
let publicJwk: JWK

beforeAll(async () => {
  const pair = await generateKeyPair("ES256", { extractable: true })
  signingKey = pair.privateKey
  otherKey = (await generateKeyPair("ES256")).privateKey
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256", use: "sig" }
})

async function token(
  claims: Record<string, unknown> = {},
  opts: { key?: CryptoKey; exp?: string | number; aud?: string; iss?: string } = {}
) {
  return new SignJWT({ azp: CLIENT_ID, scope: "openid", ...claims })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setSubject(USER_ID)
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? RESOURCE)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign(opts.key ?? signingKey)
}

function request(bearer?: string) {
  return new Request(RESOURCE, {
    method: "POST",
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  })
}

describe("createMcpGuard", () => {
  let seen: McpPrincipal[]
  let checkGrant: ReturnType<typeof vi.fn<GrantCheck>>
  let call: (req: Request) => Promise<Response>

  beforeEach(() => {
    seen = []
    checkGrant = vi.fn<GrantCheck>(async () => ({ isDemo: false }))
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ keys: [publicJwk] }))
    )
    // Real verification of signature, issuer, audience and expiry: the same
    // library requireMcpAuth uses in production, pointed at a stubbed JWKS.
    const protect = (handler: Parameters<typeof createMcpProtectedRequestHandler>[1]) =>
      createMcpProtectedRequestHandler(
        {
          issuer: ISSUER,
          audience: RESOURCE,
          jwksUrl: JWKS_URL,
          jwtVerifyOptions: { requiredClaims: ["azp"] },
        },
        handler
      )
    const guard = createMcpGuard({ protect, checkGrant, resourceMetadataUrl: METADATA_URL })
    call = guard(async (_req, principal) => {
      seen.push(principal)
      return new Response("ok")
    })
  })

  async function expectChallenge(res: Response) {
    expect(res.status).toBe(401)
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${METADATA_URL}"`)
    expect(seen).toEqual([])
  }

  it("answers 401 with a WWW-Authenticate challenge when there is no token", async () => {
    await expectChallenge(await call(request()))
    expect(checkGrant).not.toHaveBeenCalled()
  })

  it("rejects a token that is not a JWT", async () => {
    await expectChallenge(await call(request("not-a-jwt")))
    expect(checkGrant).not.toHaveBeenCalled()
  })

  it("rejects a token signed with another key", async () => {
    await expectChallenge(await call(request(await token({}, { key: otherKey }))))
    expect(checkGrant).not.toHaveBeenCalled()
  })

  it("rejects an expired token", async () => {
    const expired = await token({}, { exp: Math.floor(Date.now() / 1000) - 60 })
    await expectChallenge(await call(request(expired)))
    expect(checkGrant).not.toHaveBeenCalled()
  })

  it("rejects a token issued for another resource", async () => {
    await expectChallenge(await call(request(await token({}, { aud: "https://other.test/api/mcp" }))))
    expect(checkGrant).not.toHaveBeenCalled()
  })

  it("rejects a valid token whose grant was revoked", async () => {
    checkGrant.mockResolvedValue(null)
    const res = await call(request(await token()))
    await expectChallenge(res)
    expect(checkGrant).toHaveBeenCalledWith(USER_ID, CLIENT_ID)
  })

  it("checks the grant on every request, without caching", async () => {
    const bearer = await token()
    expect((await call(request(bearer))).status).toBe(200)
    checkGrant.mockResolvedValue(null)
    expect((await call(request(bearer))).status).toBe(401)
    expect(checkGrant).toHaveBeenCalledTimes(2)
  })

  it("fails closed when the grant lookup throws", async () => {
    checkGrant.mockRejectedValue(new Error("db down"))
    await expectChallenge(await call(request(await token())))
  })

  it("hands the principal to the handler for a valid token with an active grant", async () => {
    checkGrant.mockResolvedValue({ isDemo: true })
    const bearer = await token()
    const res = await call(request(bearer))
    expect(res.status).toBe(200)
    expect(seen).toEqual([{ userId: USER_ID, clientId: CLIENT_ID, isDemo: true, token: bearer, expiresAt: expect.any(Number) }])
  })
})
