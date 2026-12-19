import { mcpResource } from "@/lib/auth/better-auth"

/**
 * RFC 9728 location of the protected resource metadata for `/api/mcp`:
 * `/.well-known/oauth-protected-resource` plus the resource path. The 401
 * challenge points here, and the route in `app/.well-known` serves it.
 */
export function getMcpResourceMetadataUrl(resource: string = mcpResource): string {
  const url = new URL(resource)
  const path = url.pathname.replace(/\/$/, "")
  return `${url.origin}/.well-known/oauth-protected-resource${path}`
}

/** Issuer of mangui's OAuth server: Better Auth's own base URL, `<site>/api/auth`. */
export function getMcpIssuerUrl(resource: string = mcpResource): string {
  return `${new URL(resource).origin}/api/auth`
}
