import type { JWTPayload } from "jose"

/**
 * Admission of every request to `/api/mcp`.
 *
 * Two independent checks, both on every request:
 *  1. The access token is a JWT issued by mangui's own Better Auth and bound
 *     to this resource: signature, issuer, audience and expiry are verified
 *     by `protect` (production: `requireMcpAuth`).
 *  2. The grant behind it is still active. A JWT access token stays valid
 *     until it expires, so revoking the consent alone would not stop it. The
 *     grant (user + client consent) is looked up on every request, with no
 *     cache: a cache would reopen the window this check closes.
 *
 * Anything else answers 401 with the RFC 9728 challenge, and no tool runs.
 */
export type McpPrincipal = {
  userId: string
  clientId: string
  isDemo: boolean
  token: string
  expiresAt?: number
}

/** Resolves to the user's flags while the grant is active, or null once revoked. */
export type GrantCheck = (userId: string, clientId: string) => Promise<{ isDemo: boolean } | null>

type ProtectedHandler = (request: Request, claims: JWTPayload) => Response | Promise<Response>
type Protect = (handler: ProtectedHandler) => (request: Request) => Promise<Response>

export function unauthorized(resourceMetadataUrl: string, description: string): Response {
  const challenge = `Bearer error="invalid_token", error_description="${description}", resource_metadata="${resourceMetadataUrl}"`
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: description }, id: null }),
    {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": challenge },
    }
  )
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? ""
  const [scheme, value] = header.split(" ")
  return scheme?.toLowerCase() === "bearer" && value ? value : null
}

export function createMcpGuard(deps: {
  protect: Protect
  checkGrant: GrantCheck
  resourceMetadataUrl: string
}) {
  return function guard(
    handler: (request: Request, principal: McpPrincipal) => Response | Promise<Response>
  ): (request: Request) => Promise<Response> {
    return deps.protect(async (request, claims) => {
      const token = bearerToken(request)
      const userId = typeof claims.sub === "string" ? claims.sub : ""
      const clientId = typeof claims.azp === "string" ? claims.azp : ""
      if (!token || !userId || !clientId) {
        return unauthorized(deps.resourceMetadataUrl, "Invalid token")
      }

      let grant: { isDemo: boolean } | null
      try {
        grant = await deps.checkGrant(userId, clientId)
      } catch (error) {
        console.error("[mcp] grant check failed", error)
        return unauthorized(deps.resourceMetadataUrl, "Authorization could not be verified")
      }
      if (!grant) return unauthorized(deps.resourceMetadataUrl, "Authorization revoked")

      return handler(request, {
        userId,
        clientId,
        isDemo: grant.isDemo,
        token,
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
      })
    })
  }
}

/** What `mcp-handler` carries from the route into each tool call (`ctx.http.authInfo`). */
export type McpAuthInfo = {
  token: string
  clientId: string
  scopes: string[]
  expiresAt?: number
  extra: { userId: string; isDemo: boolean }
}

export function toAuthInfo(principal: McpPrincipal): McpAuthInfo {
  return {
    token: principal.token,
    clientId: principal.clientId,
    scopes: [],
    expiresAt: principal.expiresAt,
    extra: { userId: principal.userId, isDemo: principal.isDemo },
  }
}

/** Defensive inverse: a tool call without a verified principal never runs. */
export function principalFromAuthInfo(info: unknown): McpPrincipal | null {
  if (typeof info !== "object" || info === null) return null
  const { token, clientId, expiresAt, extra } = info as Partial<McpAuthInfo>
  if (typeof token !== "string" || typeof clientId !== "string") return null
  const userId = extra?.userId
  if (typeof userId !== "string" || userId.length === 0) return null
  return { userId, clientId, isDemo: extra?.isDemo === true, token, expiresAt }
}
