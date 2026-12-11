import "server-only"
import { createServiceStorage } from "@/lib/storage/s3"
import { postgrestClient, signPostgrestToken } from "./postgrest"

/**
 * Service-role client. Bypasses RLS and is the only role the billing trigger
 * on profiles lets write plan / Mercado Pago fields.
 * Use ONLY in server-side code (route handlers, server actions, crons).
 *
 * `.storage` is replaced at runtime by RustFS (only `from(bucket).list/remove`,
 * which is all server code uses); its static type stays supabase-js's.
 */
export function createAdminClient() {
  const client = postgrestClient(signPostgrestToken({ role: "service_role" }))
  Object.defineProperty(client, "storage", { value: createServiceStorage() })
  return client
}
