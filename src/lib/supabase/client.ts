import { createClient as createSupabaseClient, type SupabaseClient, type User } from "@supabase/supabase-js"
import type { Database } from "@/lib/database.types"

/**
 * Browser (client-side) data client.
 *
 * supabase-js points at the app's own origin: /rest/v1/* is a route of the app
 * that reads the Better Auth session cookie, signs the PostgREST token on the
 * server and forwards the request. The browser never holds a database token.
 *
 * `auth.getUser()`, `auth.onAuthStateChange()` and `auth.signOut()` keep the
 * Supabase shape for the existing call sites; sign-in flows use Better Auth
 * (`@/lib/auth/auth-client`).
 */
type AuthEvent = "INITIAL_SESSION" | "SIGNED_OUT"
type Listener = (event: AuthEvent, session: { user: User } | null) => void

const listeners = new Set<Listener>()

async function fetchUser(): Promise<User | null> {
  try {
    const res = await fetch("/api/auth/get-session", { credentials: "same-origin" })
    if (!res.ok) return null
    const data = (await res.json()) as {
      user?: { id: string; email: string; name: string; image?: string | null; isDemo?: boolean | null }
    } | null
    const u = data?.user
    if (!u) return null
    return {
      id: u.id,
      email: u.email,
      aud: "authenticated",
      role: "authenticated",
      app_metadata: {},
      user_metadata: {
        full_name: u.name,
        name: u.name,
        avatar_url: u.image ?? undefined,
        is_demo: u.isDemo === true || undefined,
      },
      created_at: "",
    } as User
  } catch {
    return null
  }
}

const browserAuth = {
  async getUser() {
    return { data: { user: await fetchUser() }, error: null }
  },
  onAuthStateChange(callback: Listener) {
    listeners.add(callback)
    void fetchUser().then((user) => {
      if (listeners.has(callback)) callback("INITIAL_SESSION", user ? { user } : null)
    })
    return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } }
  },
  async signOut() {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).catch(() => {})
    listeners.forEach((l) => l("SIGNED_OUT", null))
    return { error: null }
  },
}

let client: SupabaseClient<Database> | undefined

export function createClient(): SupabaseClient<Database> {
  if (client) return client
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin
  // The key is a placeholder: the /rest/v1 route ignores it and signs its own token.
  const created = createSupabaseClient<Database>(origin, "browser", {
    accessToken: async () => "browser",
  })
  Object.defineProperty(created, "auth", { value: browserAuth })
  client = created
  return client
}
