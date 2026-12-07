import "server-only"
import { headers } from "next/headers"
import type { SupabaseClient, User } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"
import { auth } from "@/lib/auth/better-auth"
import { getSessionUser, toSupabaseUser } from "@/lib/auth/session"
import { postgrestClient, signPostgrestToken } from "./postgrest"

type ServerAuth = {
  getUser(): Promise<{ data: { user: User | null }; error: null }>
  signOut(): Promise<{ error: null }>
}


/**
 * Server-side client (Server Components, Server Actions, Route Handlers).
 *
 * Runs as the signed-in Better Auth user (RLS applies through auth.uid()),
 * or as anon without a session. `auth.getUser()` and `auth.signOut()` keep
 * the Supabase shape so existing call sites work unchanged. The rest of
 * supabase.auth does not exist at runtime: auth flows use Better Auth.
 */
export async function createClient(): Promise<SupabaseClient<Database>> {
  const requestHeaders = await headers()
  const user = await getSessionUser(requestHeaders)
  const client = postgrestClient(
    signPostgrestToken(user ? { role: "authenticated", sub: user.id } : { role: "anon" })
  )

  const serverAuth: ServerAuth = {
    async getUser() {
      return { data: { user: user ? toSupabaseUser(user) : null }, error: null }
    },
    async signOut() {
      await auth.api.signOut({ headers: requestHeaders }).catch(() => {})
      return { error: null }
    },
  }
  Object.defineProperty(client, "auth", { value: serverAuth })
  return client
}
