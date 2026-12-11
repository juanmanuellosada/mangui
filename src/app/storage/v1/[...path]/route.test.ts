import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

vi.mock("server-only", () => ({}))

const store = new Map<string, { bytes: Uint8Array; type: string }>()
let currentUser: { id: string; email: string; name: string; image: null; isDemo: boolean } | null = null

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => currentUser,
}))

vi.mock("@/lib/storage/s3", () => ({
  isStorageBucket: (name: string) => name === "icons" || name === "attachments",
  putObject: async (bucket: string, key: string, bytes: Uint8Array, type: string) => {
    store.set(`${bucket}/${key}`, { bytes, type })
  },
  objectExists: async (bucket: string, key: string) => store.has(`${bucket}/${key}`),
  deleteObjects: async (bucket: string, keys: string[]) => {
    for (const k of keys) store.delete(`${bucket}/${k}`)
  },
  getObject: async (bucket: string, key: string) => {
    const obj = store.get(`${bucket}/${key}`)
    if (!obj) return null
    return {
      body: new Response(new Blob([obj.bytes as Uint8Array<ArrayBuffer>])).body,
      contentType: obj.type,
      contentLength: obj.bytes.byteLength,
    }
  },
}))

import { GET, POST, DELETE } from "./route"

const ORIGIN = "https://app.test"
const OWNER = "11111111-1111-1111-1111-111111111111"
const OTHER = "22222222-2222-2222-2222-222222222222"

function call(
  handler: typeof GET,
  path: string,
  init: { method?: string; body?: BodyInit; headers?: Record<string, string>; segments?: string[] } = {}
) {
  const req = new NextRequest(`${ORIGIN}/storage/v1/${path}`, {
    method: init.method ?? "GET",
    body: init.body,
    headers: init.headers,
  })
  // Next hands the handler decoded segments; `segments` lets a test pass them as Next would.
  const segments = init.segments ?? path.split("?")[0].split("/")
  return handler(req, { params: Promise.resolve({ path: segments }) })
}

/** Multipart body with the length header a browser sends. */
async function multipart(form: FormData) {
  const encoded = new Request("http://x", { method: "POST", body: form })
  const body = new Uint8Array(await encoded.arrayBuffer())
  return {
    body,
    headers: { "content-type": encoded.headers.get("content-type")!, "content-length": String(body.byteLength) },
  }
}

async function upload(bucket: string, key: string, type = "image/png", origin = ORIGIN) {
  const form = new FormData()
  form.append("cacheControl", "3600")
  form.append("", new Blob([new Uint8Array([1, 2, 3])], { type }), "file")
  const { body, headers } = await multipart(form)
  return call(POST, `object/${bucket}/${key}`, { method: "POST", body, headers: { ...headers, origin } })
}

function signIn(id: string, isDemo = false) {
  currentUser = { id, email: `${id}@test`, name: "Test", image: null, isDemo }
}

describe("/storage/v1 gateway", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN)
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret")
    store.clear()
    currentUser = null
  })
  afterEach(() => vi.unstubAllEnvs())

  it("uploads to the caller's own folder and serves icons publicly", async () => {
    signIn(OWNER)
    const res = await upload("icons", `${OWNER}/a.png`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ Id: `${OWNER}/a.png`, Key: `icons/${OWNER}/a.png` })

    currentUser = null
    const pub = await call(GET, `object/public/icons/${OWNER}/a.png`)
    expect(pub.status).toBe(200)
    expect(pub.headers.get("content-type")).toBe("image/png")
    expect(pub.headers.get("content-security-policy")).toContain("sandbox")
    expect(new Uint8Array(await pub.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it("rejects uploads without a session, from another origin, into another user's folder or by the demo", async () => {
    expect((await upload("icons", `${OWNER}/a.png`)).status).toBe(403)
    signIn(OWNER)
    expect((await upload("icons", `${OWNER}/a.png`, "image/png", "https://evil.test")).status).toBe(403)
    expect((await upload("icons", `${OTHER}/a.png`)).status).toBe(403)
    expect((await upload("icons", "a.png")).status).toBe(403)
    signIn(OWNER, true)
    expect((await upload("icons", `${OWNER}/a.png`)).status).toBe(403)
    expect(store.size).toBe(0)
  })

  it("rejects path traversal and unknown buckets", async () => {
    signIn(OWNER)
    expect((await upload("icons", `${OWNER}/../${OTHER}/a.png`)).status).toBe(404)
    expect((await upload("secrets", `${OWNER}/a.png`)).status).toBe(404)
    expect(store.size).toBe(0)
  })

  it("rejects encoded slashes and control characters inside a decoded segment", async () => {
    signIn(OWNER)
    await upload("attachments", `${OWNER}/f.png`)
    currentUser = null
    // `%2F` is decoded by Next into a `/` inside one segment.
    const escape = await call(GET, "object/public/icons/x", {
      segments: ["object", "public", "icons", `x/../../attachments/${OWNER}/f.png`],
    })
    expect(escape.status).toBe(404)
    const nul = await call(GET, "object/public/icons/a", { segments: ["object", "public", "icons", OWNER, "a\u0000b"] })
    expect(nul.status).toBe(404)
    signIn(OWNER)
    const form = new FormData()
    form.append("", new Blob([new Uint8Array([1])], { type: "image/png" }), "file")
    const mp = await multipart(form)
    const write = await call(POST, "object/icons/x", {
      method: "POST",
      body: mp.body,
      headers: { ...mp.headers, origin: ORIGIN },
      segments: ["object", "icons", `${OWNER}/../${OTHER}`, "a.png"],
    })
    expect(write.status).toBe(404)
    expect(store.size).toBe(1)
  })

  it("rejects a signed URL request with an invalid expiresIn", async () => {
    signIn(OWNER)
    await upload("attachments", `${OWNER}/f.png`)
    const res = await call(POST, `object/sign/attachments/${OWNER}/f.png`, {
      method: "POST",
      body: JSON.stringify({ expiresIn: "soon" }),
      headers: { origin: ORIGIN, "content-type": "application/json" },
    })
    expect(res.status).toBe(400)
  })

  it("only accepts images in icons and images or PDF in attachments", async () => {
    signIn(OWNER)
    expect((await upload("icons", `${OWNER}/a.html`, "text/html")).status).toBe(415)
    expect((await upload("icons", `${OWNER}/a.bmp`, "image/bmp")).status).toBe(200)
    expect((await upload("icons", `${OWNER}/a.pdf`, "application/pdf")).status).toBe(415)
    expect((await upload("attachments", `${OWNER}/a.pdf`, "application/pdf")).status).toBe(200)
  })

  it("rejects an upload without a length", async () => {
    signIn(OWNER)
    const form = new FormData()
    form.append("", new Blob([new Uint8Array([1])], { type: "image/png" }), "file")
    const res = await call(POST, `object/icons/${OWNER}/a.png`, { method: "POST", body: form, headers: { origin: ORIGIN } })
    expect(res.status).toBe(411)
    expect(store.size).toBe(0)
  })

  it("answers 400, not 500, to a malformed multipart body", async () => {
    signIn(OWNER)
    const body = '--b\r\nContent-Disposition: form-data; filename="a.png"\r\nContent-Type: image/png\r\n\r\nx\r\n--b--\r\n'
    const res = await call(POST, `object/icons/${OWNER}/a.png`, {
      method: "POST",
      body,
      headers: { origin: ORIGIN, "content-type": "multipart/form-data; boundary=b", "content-length": String(body.length) },
    })
    expect(res.status).toBe(400)
    expect(store.size).toBe(0)
  })

  it("does not overwrite an existing object without x-upsert", async () => {
    signIn(OWNER)
    expect((await upload("icons", `${OWNER}/a.png`)).status).toBe(200)
    expect((await upload("icons", `${OWNER}/a.png`)).status).toBe(409)
  })

  it("never serves attachments publicly", async () => {
    signIn(OWNER)
    await upload("attachments", `${OWNER}/f.png`)
    currentUser = null
    expect((await call(GET, `object/public/attachments/${OWNER}/f.png`)).status).toBe(400)
    expect((await call(GET, `object/sign/attachments/${OWNER}/f.png`)).status).toBe(400)
    expect((await call(GET, `object/sign/attachments/${OWNER}/f.png?token=forged.sig`)).status).toBe(400)
  })

  it("signs only the caller's own existing files, and the token opens exactly that file", async () => {
    signIn(OWNER)
    await upload("attachments", `${OWNER}/f.png`)
    await upload("attachments", `${OWNER}/g.png`)

    const sign = (key: string, origin = ORIGIN) =>
      call(POST, `object/sign/attachments/${key}`, {
        method: "POST",
        body: JSON.stringify({ expiresIn: 3600 }),
        headers: { origin, "content-type": "application/json" },
      })

    const res = await sign(`${OWNER}/f.png`)
    expect(res.status).toBe(200)
    const { signedURL } = (await res.json()) as { signedURL: string }
    expect(signedURL).toMatch(new RegExp(`^/object/sign/attachments/${OWNER}/f\\.png\\?token=`))
    const token = new URL(signedURL, ORIGIN).searchParams.get("token")!

    currentUser = null
    const read = await call(GET, `object/sign/attachments/${OWNER}/f.png?token=${token}`)
    expect(read.status).toBe(200)
    expect(read.headers.get("cache-control")).toContain("private")
    // The same token does not open another file.
    expect((await call(GET, `object/sign/attachments/${OWNER}/g.png?token=${token}`)).status).toBe(400)

    signIn(OTHER)
    expect((await sign(`${OWNER}/f.png`)).status).toBe(403)
    signIn(OWNER)
    expect((await sign(`${OWNER}/missing.png`)).status).toBe(404)
    expect((await sign(`${OWNER}/f.png`, "https://evil.test")).status).toBe(403)
  })

  it("removes only the caller's own files", async () => {
    signIn(OWNER)
    await upload("icons", `${OWNER}/a.png`)
    signIn(OTHER)
    await upload("icons", `${OTHER}/b.png`)

    const remove = (prefixes: string[]) =>
      call(DELETE, "object/icons", {
        method: "DELETE",
        body: JSON.stringify({ prefixes }),
        headers: { origin: ORIGIN, "content-type": "application/json" },
      })

    expect((await remove([`${OTHER}/b.png`, `${OWNER}/a.png`])).status).toBe(403)
    expect(store.size).toBe(2)
    expect((await remove([`${OTHER}/b.png`])).status).toBe(200)
    expect(store.has(`icons/${OTHER}/b.png`)).toBe(false)
    expect(store.has(`icons/${OWNER}/a.png`)).toBe(true)
  })
})
