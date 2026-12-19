import "server-only"
import { createHmac } from "node:crypto"
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"

/**
 * Data access goes through PostgREST on our own Postgres (no Supabase).
 * supabase-js keeps working unchanged for .from() / .rpc(): only the URL and
 * the token change. The app signs a short-lived HS256 JWT:
 *   - role picks the Postgres role (anon, authenticated, service_role),
 *     which PostgREST applies with SET LOCAL ROLE, so RLS applies;
 *   - sub feeds auth.uid() in the RLS policies (request.jwt.claims).
 */
export type PostgrestClaims = {
  role: "anon" | "authenticated" | "service_role"
  sub?: string
  /** OAuth client behind the token (MCP connections); lets policies tell that traffic apart. */
  client_id?: string
}

const DEFAULT_TOKEN_TTL_SECONDS = 60 * 60

function postgrestConfig() {
  const url = process.env.POSTGREST_URL
  const secret = process.env.POSTGREST_JWT_SECRET
  if (!url) throw new Error("Missing env var: POSTGREST_URL")
  if (!secret) throw new Error("Missing env var: POSTGREST_JWT_SECRET")
  return { url: url.replace(/\/$/, ""), secret }
}

export function postgrestUrl(): string {
  return postgrestConfig().url
}

export function signPostgrestToken(
  claims: PostgrestClaims,
  now = Math.floor(Date.now() / 1000),
  ttlSeconds = DEFAULT_TOKEN_TTL_SECONDS
): string {
  const { secret } = postgrestConfig()
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(
    JSON.stringify({ ...claims, iat: now, exp: now + ttlSeconds })
  ).toString("base64url")
  const signature = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url")
  return `${header}.${payload}.${signature}`
}

/** supabase-js client that talks to PostgREST with the given token. */
export function postgrestClient(token: string): SupabaseClient<Database> {
  const { url } = postgrestConfig()
  return createSupabaseClient<Database>(url, token, {
    // The token goes straight into Authorization. Without this, supabase-js
    // asks client.auth for a session, and server.ts replaces client.auth.
    accessToken: async () => token,
    // PostgREST serves at "/", while supabase-js prefixes "/rest/v1".
    global: {
      fetch: (input, init) => fetch(String(input).replace(`${url}/rest/v1/`, `${url}/`), init),
    },
  })
}

/** Client for public, signed-out reads. RLS applies as anon. */
export function createAnonClient(): SupabaseClient<Database> {
  return postgrestClient(signPostgrestToken({ role: "anon" }))
}
