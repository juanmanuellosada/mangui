import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { postgrestClient, signPostgrestToken } from "@/lib/supabase/postgrest"

/** Lifetime of the PostgREST token minted for one tool call. */
export const MCP_TOKEN_TTL_SECONDS = 300

/**
 * Client for one MCP tool call: the user who authorized the connection, as
 * role `authenticated` (RLS applies through auth.uid(), exactly as in the
 * app), tagged with the OAuth client id so policies can tell MCP traffic
 * apart (the RLS DELETE guard in scripts/vps/mcp-batch.sql reads
 * `client_id`). Never `service_role`.
 */
export function createMcpClient(who: { userId: string; clientId: string }): SupabaseClient<Database> {
  const token = signPostgrestToken(
    { role: "authenticated", sub: who.userId, client_id: who.clientId },
    undefined,
    MCP_TOKEN_TTL_SECONDS
  )
  return postgrestClient(token)
}
