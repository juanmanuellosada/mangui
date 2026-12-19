import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from "mcp-handler"
import { mcpResource } from "@/lib/auth/better-auth"
import { getMcpIssuerUrl } from "@/lib/mcp/config"

export const dynamic = "force-dynamic"

/**
 * RFC 9728 protected resource metadata. The 401 challenge points at
 * `/.well-known/oauth-protected-resource/api/mcp` (the resource path
 * appended); the plain path is served too. `resource` must equal, character
 * for character, the URL a client writes to connect.
 */
export const GET = protectedResourceHandler({
  authServerUrls: [getMcpIssuerUrl()],
  resourceUrl: mcpResource,
})

export const OPTIONS = metadataCorsOptionsRequestHandler()
