"use client"

import { createAuthClient } from "better-auth/react"
import { inferAdditionalFields } from "better-auth/client/plugins"

/** Browser client for the Better Auth endpoints under /api/auth. */
export const authClient = createAuthClient({
  plugins: [inferAdditionalFields({ user: { isDemo: { type: "boolean", required: false } } })],
})
