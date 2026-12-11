import "server-only"
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"

/**
 * File storage on an S3-compatible server (RustFS on the VPS), reached only
 * from the server over the internal network.
 *
 * Bucket names and object paths are the same as in Supabase Storage
 * (`icons/<userId>/...`, `attachments/<userId>/...`). The browser never talks
 * to S3: it goes through the app's `/storage/v1/*` route.
 */
export const STORAGE_BUCKETS = ["icons", "attachments"] as const
export type StorageBucketName = (typeof STORAGE_BUCKETS)[number]

export function isStorageBucket(name: string): name is StorageBucketName {
  return (STORAGE_BUCKETS as readonly string[]).includes(name)
}

const DELETE_BATCH = 1000

type Result<T> = { data: T; error: null } | { data: null; error: Error }

export type StoredObject = {
  body: ReadableStream<Uint8Array>
  contentType: string | undefined
  contentLength: number | undefined
}

function config() {
  const env = {
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION || "us-east-1",
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  }
  if (!env.accessKeyId) throw new Error("Storage is not configured: missing env var S3_ACCESS_KEY_ID")
  if (!env.secretAccessKey) throw new Error("Storage is not configured: missing env var S3_SECRET_ACCESS_KEY")
  return env as typeof env & { accessKeyId: string; secretAccessKey: string }
}

let cachedClient: S3Client | undefined

function s3(): S3Client {
  if (cachedClient) return cachedClient
  const cfg = config()
  cachedClient = new S3Client({
    endpoint: cfg.endpoint || undefined,
    region: cfg.region,
    forcePathStyle: true,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  })
  return cachedClient
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

function isNotFound(e: unknown): boolean {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } }
  return err?.name === "NoSuchKey" || err?.name === "NotFound" || err?.$metadata?.httpStatusCode === 404
}

export async function putObject(
  bucket: StorageBucketName,
  key: string,
  body: Uint8Array,
  contentType: string
): Promise<void> {
  await s3().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }))
}

/** The object, or null if it does not exist. */
export async function getObject(bucket: StorageBucketName, key: string): Promise<StoredObject | null> {
  try {
    const res = await s3().send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!res.Body) return null
    return {
      body: res.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
    }
  } catch (e) {
    if (isNotFound(e)) return null
    throw e
  }
}

export async function objectExists(bucket: StorageBucketName, key: string): Promise<boolean> {
  try {
    await s3().send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    return true
  } catch (e) {
    if (isNotFound(e)) return false
    throw e
  }
}

/** Deletes in batches of 1000 keys, the most S3 accepts per request. */
export async function deleteObjects(bucket: StorageBucketName, keys: string[]): Promise<void> {
  const failed: string[] = []
  for (let i = 0; i < keys.length; i += DELETE_BATCH) {
    const batch = keys.slice(i, i + DELETE_BATCH)
    const res = await s3().send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      })
    )
    for (const f of res.Errors ?? []) failed.push(`${f.Key}: ${f.Message ?? f.Code}`)
  }
  if (failed.length > 0) throw new Error(`Could not delete ${failed.join(", ")}`)
}

/**
 * Direct children of a folder, Supabase-style: files carry an id, sub-folders
 * have `id: null`. `limit`/`offset` page over files and folders together.
 */
async function listFolder(
  bucket: StorageBucketName,
  folder: string,
  { limit, offset }: { limit: number; offset: number }
): Promise<{ id: string | null; name: string }[]> {
  const prefix = folder ? `${folder.replace(/\/+$/, "")}/` : ""
  const entries: { id: string | null; name: string }[] = []
  let token: string | undefined
  do {
    const res = await s3().send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: "/", ContinuationToken: token })
    )
    for (const p of res.CommonPrefixes ?? []) {
      if (p.Prefix) entries.push({ id: null, name: p.Prefix.slice(prefix.length).replace(/\/$/, "") })
    }
    for (const obj of res.Contents ?? []) {
      if (obj.Key && obj.Key !== prefix) entries.push({ id: obj.Key, name: obj.Key.slice(prefix.length) })
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined
  } while (token)
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return entries.slice(offset, offset + limit)
}

/**
 * Server-side (service) storage with the slice of the Supabase Storage API
 * that server code uses: `from(bucket).list/remove`, returning `{ data, error }`.
 */
export function createServiceStorage() {
  return {
    from(bucket: StorageBucketName) {
      return {
        async list(
          folder: string,
          options: { limit: number; offset: number } = { limit: 100, offset: 0 }
        ): Promise<Result<{ id: string | null; name: string }[]>> {
          try {
            return { data: await listFolder(bucket, folder, options), error: null }
          } catch (e) {
            return { data: null, error: toError(e) }
          }
        },
        async remove(paths: string[]): Promise<Result<{ name: string }[]>> {
          try {
            await deleteObjects(bucket, paths)
            return { data: paths.map((name) => ({ name })), error: null }
          } catch (e) {
            return { data: null, error: toError(e) }
          }
        },
      }
    },
  }
}
