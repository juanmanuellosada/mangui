"use client"

import { createAuthClient } from "better-auth/react"
import { inferAdditionalFields } from "better-auth/client/plugins"
import { oauthProviderClient } from "@better-auth/oauth-provider/client"

/** Browser client for the Better Auth endpoints under /api/auth. */
export const authClient = createAuthClient({
  plugins: [
    inferAdditionalFields({ user: { isDemo: { type: "boolean", required: false } } }),
    // Forwards the signed OAuth query of the current page (MCP connector flow)
    // with sign-in and consent calls. Inert on pages without that query.
    oauthProviderClient(),
  ],
})
