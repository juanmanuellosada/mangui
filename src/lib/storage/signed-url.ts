import "server-only"
import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Tokens for signed URLs of private files (`createSignedUrl`).
 *
 * A token binds one bucket, one object path and an expiry, and is signed with
 * a key derived from BETTER_AUTH_SECRET for this purpose only. It has two
 * parts (`payload.signature`), so it can never pass as a PostgREST JWT.
 */
export const MAX_SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60

type Payload = { b: string; p: string; e: number }

function signingKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) throw new Error("Missing env var: BETTER_AUTH_SECRET")
  return createHmac("sha256", secret).update("mangui:storage-signed-url:v1").digest()
}

function sign(data: string): string {
  return createHmac("sha256", signingKey()).update(data).digest("base64url")
}

export function signStorageToken(
  bucket: string,
  path: string,
  ttlSeconds: number,
  now = Math.floor(Date.now() / 1000)
): string {
  const ttl = Math.min(Math.max(1, Math.floor(ttlSeconds)), MAX_SIGNED_URL_TTL_SECONDS)
  const payload = Buffer.from(JSON.stringify({ b: bucket, p: path, e: now + ttl } satisfies Payload)).toString(
    "base64url"
  )
  return `${payload}.${sign(payload)}`
}

/** True only for an unexpired token issued for exactly this bucket and path. */
export function verifyStorageToken(
  token: string,
  bucket: string,
  path: string,
  now = Math.floor(Date.now() / 1000)
): boolean {
  const [payload, signature, ...rest] = token.split(".")
  if (!payload || !signature || rest.length > 0) return false
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Payload>
    return data.b === bucket && data.p === path && typeof data.e === "number" && data.e > now
  } catch {
    return false
  }
}
