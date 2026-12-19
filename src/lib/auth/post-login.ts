/**
 * Where the browser goes after a successful sign-in.
 *
 * Two cases:
 *  - An OAuth authorization (the MCP connector) was waiting: the sign-in
 *    response carries `{ redirect: true, url }` with the next step (consent,
 *    then the client's redirect URI). We must follow it instead of opening
 *    the app.
 *  - Otherwise: a same-app path (`redirectTo`, set by the proxy) or /inicio.
 *
 * Both are validated here so neither can become an open redirect.
 */

const DEFAULT_PATH = "/inicio"

/**
 * Only a plain app path. "/\\evil.com" or "/%09/evil.com" would otherwise
 * resolve to another host. Same rule as the legacy /auth/callback route.
 */
export function safeAppPath(raw: string | null | undefined, fallback = DEFAULT_PATH): string {
  if (typeof raw !== "string") return fallback
  return /^\/[A-Za-z0-9_\-/]*$/.test(raw) && !raw.startsWith("//") ? raw : fallback
}

export type PostLoginTarget =
  | { kind: "oauth"; url: string }
  | { kind: "app"; path: string }

const FORBIDDEN_PROTOCOLS = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:"])

/** True when the page was opened by an OAuth authorization (it carries Better Auth's signed query). */
export function hasPendingOAuth(search: string): boolean {
  return new URLSearchParams(search).has("sig")
}

/**
 * The next step of a pending authorization, from the sign-in response. The
 * server resumes the authorization inside the sign-in call, so this is the
 * consent page or, if already consented, the client's registered redirect
 * (the server validated it). It is only trusted when the page really carried
 * a signed OAuth query, and never as script, data or file URLs.
 */
function pendingContinuation(data: unknown, origin: string, oauthPending: boolean): string | null {
  if (!oauthPending || typeof data !== "object" || data === null) return null
  const { redirect, url } = data as { redirect?: unknown; url?: unknown }
  if (redirect !== true || typeof url !== "string") return null
  let parsed: URL
  try {
    parsed = new URL(url, origin)
  } catch {
    return null
  }
  if (FORBIDDEN_PROTOCOLS.has(parsed.protocol)) return null
  return parsed.toString()
}

export function postLoginTarget(input: {
  /** `data` of the Better Auth sign-in response. */
  data: unknown
  /** `window.location.origin`. */
  origin: string
  /** Whether the login page URL carried a signed OAuth query (see hasPendingOAuth). */
  oauthPending: boolean
  redirectTo?: string | null
}): PostLoginTarget {
  const url = pendingContinuation(input.data, input.origin, input.oauthPending)
  if (url) return { kind: "oauth", url }
  return { kind: "app", path: safeAppPath(input.redirectTo) }
}
