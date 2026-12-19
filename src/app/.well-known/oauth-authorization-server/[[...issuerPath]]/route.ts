import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider"
import { auth } from "@/lib/auth/better-auth"

export const dynamic = "force-dynamic"

/**
 * RFC 8414 authorization server metadata. The issuer is `<site>/api/auth`, so
 * clients look for it at the domain root, either plain or with the issuer
 * path appended (`/.well-known/oauth-authorization-server/api/auth`). The
 * optional catch-all serves both; a plain route would 404 the second.
 */
export const GET = oauthProviderAuthServerMetadata(auth)
