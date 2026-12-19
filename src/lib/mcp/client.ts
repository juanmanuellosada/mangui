import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { postgrestClient, signPostgrestToken } from "@/lib/supabase/postgrest"

/** Lifetime of the PostgREST token minted for one tool call. */
export const MCP_TOKEN_TTL_SECONDS = 300

/**
 * The signing helper fixes a one-hour lifetime (`exp = iat + 3600`). The MCP
 * wants far less, so `iat` is moved back by the difference: the token is
 * still signed by the one shared helper and expires `MCP_TOKEN_TTL_SECONDS`
 * from now. PostgREST only checks `exp`.
 */
const HELPER_TTL_SECONDS = 60 * 60

/**
 * Client for one MCP tool call: the user who authorized the connection, as
 * role `authenticated` (RLS applies through auth.uid(), exactly as in the
 * app), tagged with the OAuth client id so policies can tell MCP traffic
 * apart (the RLS DELETE guard in scripts/vps/mcp-batch.sql reads
 * `client_id`). Never `service_role`.
 */
export function createMcpClient(who: { userId: string; clientId: string }): SupabaseClient<Database> {
  const now = Math.floor(Date.now() / 1000)
  const token = signPostgrestToken(
    // `client_id` is not in the helper's declared claims; it is spread into the payload as is.
    { role: "authenticated", sub: who.userId, client_id: who.clientId } as Parameters<
      typeof signPostgrestToken
    >[0],
    now - (HELPER_TTL_SECONDS - MCP_TOKEN_TTL_SECONDS)
  )
  return postgrestClient(token)
}
