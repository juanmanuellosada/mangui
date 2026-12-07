import "server-only"
import { postgrestClient, signPostgrestToken } from "./postgrest"

/**
 * Service-role client. Bypasses RLS and is the only role the billing trigger
 * on profiles lets write plan / Mercado Pago fields.
 * Use ONLY in server-side code (route handlers, server actions, crons).
 */
export function createAdminClient() {
  return postgrestClient(signPostgrestToken({ role: "service_role" }))
}
