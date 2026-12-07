import { betterAuth } from "better-auth"
import { nextCookies } from "better-auth/next-js"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import bcrypt from "bcryptjs"
import { Pool } from "pg"
import { sendEmail } from "@/lib/email"

/**
 * Better Auth replaces Supabase Auth (same pattern as wapy).
 *
 * Its tables live in the `auth` schema and the user table keeps Supabase's
 * name (`auth.users`) and uuid ids, so every `user_id REFERENCES auth.users`
 * FK and the `on_auth_user_created` trigger keep working. Users imported from
 * Supabase keep their bcrypt hash; new passwords use Better Auth's scrypt.
 *
 * Google accounts are relinked by email: a Google sign-in whose email matches
 * an existing user attaches to that user instead of creating a new one.
 */

const appUrl = process.env.BETTER_AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL

/**
 * Sends an auth email without awaiting it (avoids timing leaks). Without
 * RESEND_API_KEY (local copy) the link is logged instead of emailed.
 */
function deliver(to: string, subject: string, intro: string, url: string) {
  if (!process.env.RESEND_API_KEY) {
    console.info(`[auth email] to=${to} subject="${subject}" url=${url}`)
    return
  }
  const html = `<p>${intro}</p><p><a href="${url}">${url}</a></p><p>Si no fuiste vos, ignorá este mail.</p>`
  void sendEmail({ to, subject, html }).catch((err) =>
    console.error("[auth email] send failed", err)
  )
}

const google =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          prompt: "select_account" as const,
        },
      }
    : undefined

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  options: "-c search_path=auth",
})

export const auth = betterAuth({
  baseURL: appUrl,
  secret: process.env.BETTER_AUTH_SECRET,
  database: pool,
  user: {
    modelName: "users",
    additionalFields: {
      // Read-only demo account (was user_metadata.is_demo in Supabase).
      isDemo: { type: "boolean", required: false, defaultValue: false, input: false },
    },
  },
  advanced: {
    database: { generateId: "uuid" },
  },
  session: {
    // Every browser data request goes through /rest/v1 and reads the session:
    // a short signed cookie cache avoids a database round trip each time.
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  account: {
    accountLinking: { enabled: true, trustedProviders: ["google"] },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    password: {
      hash: (password) => hashPassword(password),
      verify: ({ hash, password }) =>
        hash.startsWith("$2")
          ? bcrypt.compare(password, hash)
          : verifyPassword({ hash, password }),
    },
    sendResetPassword: async ({ user, url }) => {
      deliver(
        user.email,
        "Restablecé tu contraseña de mangui",
        "Para elegir una contraseña nueva, entrá a este enlace:",
        url
      )
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      deliver(
        user.email,
        "Confirmá tu cuenta de mangui",
        "Para confirmar tu cuenta, entrá a este enlace:",
        url
      )
    },
  },
  socialProviders: google,
  databaseHooks: {
    account: {
      create: {
        // Was in /auth/callback: copy the Google photo into profiles.avatar_url,
        // only when the profile has none (never overwrite an uploaded photo).
        after: async (account) => {
          if (account.providerId !== "google") return
          await pool
            .query(
              `UPDATE public.profiles p SET avatar_url = u.image
                 FROM auth.users u
                WHERE p.id = $1 AND u.id = p.id AND p.avatar_url IS NULL AND u.image IS NOT NULL`,
              [account.userId]
            )
            .catch((err) => console.error("[auth] avatar sync failed", err))
        },
      },
    },
  },
  plugins: [nextCookies()],
})

export type Session = typeof auth.$Infer.Session
