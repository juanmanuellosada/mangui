import { NextResponse, type NextRequest } from "next/server"
import { auth } from "@/lib/auth/better-auth"
import { getSessionUser } from "@/lib/auth/session"

/**
 * Enforces route protection with the Better Auth session.
 *
 * Public routes: /, /login, /register, /forgot-password, /reset-password, /offline, ...
 * /api/*, /rest/* and /storage/* are also bypassed — each route handles its own auth
 * (cron and AI routes are called without a user session; /rest signs anon without one;
 * /storage serves public icons and signed files without a session).
 * Everything else requires authentication → redirect to /login.
 *
 * NOTE: Must be called from src/proxy.ts — not a standalone middleware.
 */
export async function updateSession(request: NextRequest) {
  const user = await getSessionUser(request.headers)
  const { pathname } = request.nextUrl

  // Demo session: sign out when returning to the public landing/legal pages so the
  // visitor is not still logged in as demo.
  const DEMO_PUBLIC_PATHS = ["/", "/privacidad", "/terminos"]
  if (user?.isDemo && DEMO_PUBLIC_PATHS.some((p) => pathname === p)) {
    const signOut = await auth.api.signOut({ headers: request.headers, asResponse: true })
    const response = NextResponse.next({ request })
    for (const cookie of signOut.headers.getSetCookie()) {
      response.headers.append("set-cookie", cookie)
    }
    return response // respond as anonymous visitor
  }

  // Public paths — accessible without authentication
  const PUBLIC_EXACT = ["/"]
  const PUBLIC_PREFIX = ["/api", "/rest", "/storage", "/auth", "/login", "/register", "/forgot-password", "/reset-password", "/offline", "/privacidad", "/terminos", "/demo", "/calculadoras", "/comparar", "/para"]
  const isPublic =
    PUBLIC_EXACT.includes(pathname) ||
    PUBLIC_PREFIX.some((p) => pathname === p || pathname.startsWith(p + "/"))

  // Protect all non-public routes
  if (!isPublic && !user) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = "/login"
    loginUrl.searchParams.set("redirectTo", pathname)
    return NextResponse.redirect(loginUrl)
  }

  // Redirect authenticated users away from auth pages
  if (user && (pathname === "/login" || pathname === "/register")) {
    const dashboardUrl = request.nextUrl.clone()
    dashboardUrl.pathname = "/inicio"
    return NextResponse.redirect(dashboardUrl)
  }

  return NextResponse.next({ request })
}
