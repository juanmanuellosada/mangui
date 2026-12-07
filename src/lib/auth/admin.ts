import "server-only"
import { auth } from "@/lib/auth/better-auth"

/**
 * Server-only user operations that used supabase.auth.admin / updateUser.
 */

/** Deletes the user; every user_id FK to auth.users cascades. */
export async function deleteAuthUser(userId: string): Promise<void> {
  const ctx = await auth.$context
  await ctx.internalAdapter.deleteUser(userId)
}

/**
 * Sets the signed-in user's password without asking for the current one,
 * as supabase.auth.updateUser({ password }) did. A Google-only user gets a
 * password login added.
 */
export async function setUserPassword(userId: string, password: string): Promise<void> {
  const ctx = await auth.$context
  const hash = await ctx.password.hash(password)
  const accounts = await ctx.internalAdapter.findAccounts(userId)
  if (accounts.some((a) => a.providerId === "credential")) {
    await ctx.internalAdapter.updatePassword(userId, hash)
  } else {
    await ctx.internalAdapter.linkAccount({
      userId,
      providerId: "credential",
      accountId: userId,
      password: hash,
    })
  }
}
