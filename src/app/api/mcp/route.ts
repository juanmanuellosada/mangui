import { requireMcpAuth } from "@better-auth/mcp"
import { createMcpHandler } from "mcp-handler"
import { auth, mcpResource } from "@/lib/auth/better-auth"
import { createMcpGuard, toAuthInfo } from "@/lib/mcp/auth"
import { getMcpResourceMetadataUrl } from "@/lib/mcp/config"
import { checkMcpGrant } from "@/lib/mcp/grant"
import { initializeMcpServer } from "@/lib/mcp/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * mangui's MCP server (streamable HTTP, stateless) inside the app itself.
 *
 * Admission (`createMcpGuard`): `requireMcpAuth` verifies the bearer JWT that
 * mangui's own Better Auth issued (signature, issuer, expiry, and audience =
 * this resource), and the guard then checks on every request that the user's
 * grant is still active. Without a valid token the answer is 401 with a
 * `WWW-Authenticate` challenge pointing at the protected-resource metadata,
 * and no tool runs.
 */
const mcpHandler = createMcpHandler(initializeMcpServer, {
  serverInfo: { name: "mangui", version: "0.1.0" },
})

const handler = createMcpGuard({
  protect: (inner) => requireMcpAuth(auth, inner, { resource: mcpResource }),
  checkGrant: checkMcpGrant,
  resourceMetadataUrl: getMcpResourceMetadataUrl(),
})((request, principal) => {
  // `mcp-handler` reads the verified identity from `request.auth`.
  ;(request as Request & { auth?: unknown }).auth = toAuthInfo(principal)
  return mcpHandler(request)
})

export const GET = handler
export const POST = handler
export const DELETE = handler
