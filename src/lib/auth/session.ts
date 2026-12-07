import "server-only"
import { headers } from "next/headers"
import type { User } from "@supabase/supabase-js"
import { auth } from "@/lib/auth/better-auth"

export type SessionUser = {
  id: string
  email: string
  name: string
  image: string | null
  isDemo: boolean
}

type BetterAuthUser = {
  id: string
  email: string
  name: string
  image?: string | null
  isDemo?: boolean | null
}

export function toSessionUser(user: BetterAuthUser): SessionUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image ?? null,
    isDemo: user.isDemo === true,
  }
}

/** The signed-in user from the Better Auth session cookie, or null. */
export async function getSessionUser(requestHeaders?: Headers): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: requestHeaders ?? (await headers()) })
  return session ? toSessionUser(session.user) : null
}

/**
 * Supabase-shaped user, so the existing `supabase.auth.getUser()` call sites
 * (id, email, user_metadata.full_name / avatar_url / is_demo) keep working.
 */
export function toSupabaseUser(user: SessionUser): User {
  return {
    id: user.id,
    email: user.email,
    aud: "authenticated",
    role: "authenticated",
    app_metadata: {},
    user_metadata: {
      full_name: user.name,
      name: user.name,
      avatar_url: user.image ?? undefined,
      is_demo: user.isDemo || undefined,
    },
    created_at: "",
  } as User
}
