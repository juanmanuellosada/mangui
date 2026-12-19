import "server-only"
import { auth } from "@/lib/auth/better-auth"
import type { GrantCheck } from "./auth"

/**
 * Is the authorization behind an access token still alive? Looked up on every
 * request (see `auth.ts`): the consent row the user granted must exist, the
 * OAuth client must exist and not be disabled, and the user must still exist.
 * Deleting the consent (`POST /api/auth/oauth2/delete-consent`), disabling or
 * deleting the client, or deleting the user stops the very next request.
 */
export const checkMcpGrant: GrantCheck = async (userId, clientId) => {
  const context = await auth.$context
  const consent = await context.adapter.findOne({
    model: "oauthConsent",
    where: [
      { field: "userId", value: userId },
      { field: "clientId", value: clientId },
    ],
  })
  if (!consent) return null

  const client = await context.adapter.findOne<{ disabled?: boolean | null }>({
    model: "oauthClient",
    where: [{ field: "clientId", value: clientId }],
  })
  if (!client || client.disabled) return null

  const user = (await context.internalAdapter.findUserById(userId)) as { isDemo?: boolean | null } | null
  if (!user) return null
  return { isDemo: user.isDemo === true }
}
