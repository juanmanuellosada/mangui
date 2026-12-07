import { type NextRequest } from "next/server"
import { getSessionUser } from "@/lib/auth/session"
import { postgrestUrl, signPostgrestToken } from "@/lib/supabase/postgrest"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Same-origin gateway from the browser's supabase-js to PostgREST.
 *
 * PostgREST stays on the internal network. This route reads the Better Auth
 * session cookie and signs a short-lived token itself: `authenticated` with
 * the user's id (RLS through auth.uid()), or `anon` without a session. Any
 * Authorization header the browser sends is ignored, so a browser can never
 * pick its own role.
 */
const FORWARD_REQUEST_HEADERS = [
  "accept",
  "accept-profile",
  "content-profile",
  "content-type",
  "prefer",
  "range",
  "range-unit",
]

const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "content-range",
  "content-location",
  "location",
  "preference-applied",
]

const SAFE_METHODS = new Set(["GET", "HEAD"])

function sameOrigin(req: NextRequest): boolean {
  const expected = process.env.BETTER_AUTH_URL
    ? new URL(process.env.BETTER_AUTH_URL).origin
    : req.nextUrl.origin
  return req.headers.get("origin") === expected
}

async function forward(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  if (path.some((segment) => segment === "." || segment === "..")) {
    return Response.json({ message: "Invalid path" }, { status: 400 })
  }
  // The session cookie authorizes writes, so they must come from the app itself.
  if (!SAFE_METHODS.has(req.method) && !sameOrigin(req)) {
    return Response.json({ message: "Forbidden" }, { status: 403 })
  }
  const user = await getSessionUser(req.headers)
  const token = signPostgrestToken(
    user ? { role: "authenticated", sub: user.id } : { role: "anon" }
  )

  const target = `${postgrestUrl()}/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`
  const headers = new Headers({ authorization: `Bearer ${token}` })
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = req.headers.get(name)
    if (value) headers.set(name, value)
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD"
  const upstream = await fetch(target, {
    method: req.method,
    headers,
    body: hasBody ? await req.arrayBuffer() : undefined,
    cache: "no-store",
  })

  const responseHeaders = new Headers({ "cache-control": "no-store" })
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) responseHeaders.set(name, value)
  }
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
}

export { forward as GET, forward as POST, forward as PATCH, forward as PUT, forward as DELETE, forward as HEAD }
