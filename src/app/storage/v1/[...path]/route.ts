import { type NextRequest } from "next/server"
import { getSessionUser, type SessionUser } from "@/lib/auth/session"
import {
  deleteObjects,
  getObject,
  isStorageBucket,
  objectExists,
  putObject,
  type StorageBucketName,
} from "@/lib/storage/s3"
import { signStorageToken, verifyStorageToken } from "@/lib/storage/signed-url"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Same-origin gateway from the browser's supabase-js Storage calls to RustFS.
 *
 * It implements only what mangui uses, with the rules of the Supabase policies:
 *
 *   POST   object/<bucket>/<path>        upload (multipart, like supabase-js)
 *   DELETE object/<bucket>               remove { prefixes: [...] }
 *   POST   object/sign/<bucket>/<path>   createSignedUrl { expiresIn }
 *   GET    object/sign/<bucket>/<path>   read with ?token=
 *   GET    object/public/icons/<path>    public read (icons only)
 *
 * Uploads, removals and signing need a session, and every path must start
 * with the caller's own user id (`<userId>/...`). The demo account cannot
 * write. `attachments` is never readable without a valid signed token.
 *
 * Files come from users and are served from the app's own origin, so every
 * response carries a sandbox CSP (no scripts run if one is opened directly)
 * and only images and PDFs are accepted.
 */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

// Any image (the pickers accept image/*), plus PDF for attachments.
const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/

const ALLOWED_TYPES: Record<StorageBucketName, (type: string) => boolean> = {
  icons: (t) => IMAGE_TYPE.test(t),
  attachments: (t) => IMAGE_TYPE.test(t) || t === "application/pdf",
}

const SANDBOX_CSP = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"

function fail(status: number, message: string): Response {
  return Response.json(
    { statusCode: String(status), error: status === 404 ? "not_found" : "Unauthorized", message },
    { status, headers: { "cache-control": "no-store" } }
  )
}

function sameOrigin(req: NextRequest): boolean {
  const expected = process.env.BETTER_AUTH_URL
    ? new URL(process.env.BETTER_AUTH_URL).origin
    : req.nextUrl.origin
  return req.headers.get("origin") === expected
}

/**
 * Object key from path segments, or null if it is empty or could escape its
 * folder. Next decodes each segment, so `%2F` arrives as a `/` inside one
 * segment: those are rejected too, as are `\\` and control characters.
 */
function objectKey(segments: string[]): string | null {
  if (segments.length === 0) return null
  const unsafe = (s: string) =>
    s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\") || /[\u0000-\u001f\u007f]/.test(s)
  if (segments.some(unsafe)) return null
  return segments.join("/")
}

function ownsKey(user: SessionUser, key: string): boolean {
  const parts = key.split("/")
  return parts.length >= 2 && parts[0] === user.id && parts.slice(1).every((p) => p !== "" && p !== "." && p !== "..")
}

async function serve(bucket: StorageBucketName, key: string, cacheControl: string, head: boolean) {
  const object = await getObject(bucket, key)
  if (!object) return fail(404, "Object not found")
  const type = object.contentType ?? "application/octet-stream"
  const headers = new Headers({
    "content-type": type,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  })
  // Chrome's PDF viewer refuses sandboxed documents; PDFs never run on the app origin anyway.
  if (type !== "application/pdf") headers.set("content-security-policy", SANDBOX_CSP)
  if (object.contentLength !== undefined) headers.set("content-length", String(object.contentLength))
  if (head) {
    await object.body.cancel()
    return new Response(null, { status: 200, headers })
  }
  return new Response(object.body, { status: 200, headers })
}

async function read(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  const [object, mode, bucket, ...rest] = path
  const key = objectKey(rest)
  if (object !== "object" || !bucket || !isStorageBucket(bucket) || !key) return fail(404, "Not found")
  const head = req.method === "HEAD"

  if (mode === "public") {
    if (bucket !== "icons") return fail(400, "Bucket not public")
    return serve(bucket, key, "public, max-age=3600", head)
  }
  if (mode === "sign") {
    const token = req.nextUrl.searchParams.get("token") ?? ""
    if (!verifyStorageToken(token, bucket, key)) return fail(400, "Invalid or expired signature")
    return serve(bucket, key, "private, max-age=300", head)
  }
  return fail(404, "Not found")
}

async function uploadFile(req: NextRequest): Promise<{ bytes: Uint8Array; type: string } | null> {
  const contentType = req.headers.get("content-type") ?? ""
  if (contentType.startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null)
    if (!form) return null
    for (const value of form.values()) {
      if (typeof value !== "string") {
        return { bytes: new Uint8Array(await value.arrayBuffer()), type: value.type }
      }
    }
    return null
  }
  return { bytes: new Uint8Array(await req.arrayBuffer()), type: contentType.split(";")[0].trim() }
}

async function write(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  if (path[0] !== "object") return fail(404, "Not found")
  // The session cookie authorizes writes, so they must come from the app itself.
  if (!sameOrigin(req)) return fail(403, "Forbidden")
  const user = await getSessionUser(req.headers)
  if (!user) return fail(403, "Not signed in")

  // Signed URL: POST object/sign/<bucket>/<path>
  if (req.method === "POST" && path[1] === "sign") {
    const bucket = path[2]
    const key = objectKey(path.slice(3))
    if (!bucket || !isStorageBucket(bucket) || !key) return fail(404, "Not found")
    if (!ownsKey(user, key)) return fail(403, "Forbidden")
    const body = (await req.json().catch(() => ({}))) as { expiresIn?: unknown }
    const expiresIn = body.expiresIn === undefined ? 60 : body.expiresIn
    if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      return fail(400, "Invalid expiresIn")
    }
    if (!(await objectExists(bucket, key))) return fail(404, "Object not found")
    const token = signStorageToken(bucket, key, expiresIn)
    return Response.json(
      { signedURL: `/object/sign/${bucket}/${key}?token=${token}` },
      { headers: { "cache-control": "no-store" } }
    )
  }

  if (user.isDemo) return fail(403, "The demo account is read-only")

  // Remove: DELETE object/<bucket> { prefixes }
  if (req.method === "DELETE") {
    const bucket = path[1]
    if (path.length !== 2 || !bucket || !isStorageBucket(bucket)) return fail(404, "Not found")
    const body = (await req.json().catch(() => null)) as { prefixes?: unknown } | null
    const prefixes = Array.isArray(body?.prefixes) ? body.prefixes : null
    if (!prefixes || prefixes.length === 0 || !prefixes.every((p) => typeof p === "string")) {
      return fail(400, "Missing prefixes")
    }
    const keys = prefixes as string[]
    if (!keys.every((k) => ownsKey(user, k))) return fail(403, "Forbidden")
    await deleteObjects(bucket, keys)
    return Response.json(
      keys.map((name) => ({ name, bucket_id: bucket })),
      { headers: { "cache-control": "no-store" } }
    )
  }

  // Upload: POST object/<bucket>/<path>
  if (req.method === "POST") {
    const bucket = path[1]
    const key = objectKey(path.slice(2))
    if (!bucket || !isStorageBucket(bucket) || !key) return fail(404, "Not found")
    if (!ownsKey(user, key)) return fail(403, "Forbidden")
    // Browsers always send the length; without it the body would be buffered unbounded.
    const declared = Number(req.headers.get("content-length"))
    if (!req.headers.get("content-length") || !Number.isFinite(declared)) return fail(411, "Length required")
    if (declared > MAX_UPLOAD_BYTES + 64 * 1024) return fail(413, "The file is too large")
    const file = await uploadFile(req)
    if (!file || file.bytes.byteLength === 0) return fail(400, "Missing file")
    if (file.bytes.byteLength > MAX_UPLOAD_BYTES) return fail(413, "The file is too large")
    if (!ALLOWED_TYPES[bucket](file.type)) return fail(415, "File type not allowed")
    if (req.headers.get("x-upsert") !== "true" && (await objectExists(bucket, key))) {
      return fail(409, "The resource already exists")
    }
    await putObject(bucket, key, file.bytes, file.type)
    return Response.json(
      { Id: key, Key: `${bucket}/${key}` },
      { headers: { "cache-control": "no-store" } }
    )
  }

  return fail(405, "Method not allowed")
}

export { read as GET, read as HEAD, write as POST, write as DELETE }
