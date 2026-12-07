import { toNextJsHandler } from "better-auth/next-js"
import { auth } from "@/lib/auth/better-auth"

// Better Auth endpoints: sign-in, sign-up, Google OAuth callback,
// email verification and password reset links land here.
export const { GET, POST } = toNextJsHandler(auth)
