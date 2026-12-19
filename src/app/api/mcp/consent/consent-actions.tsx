"use client"

import { useState } from "react"
import { authClient } from "@/lib/auth/auth-client"
import { Button } from "@/components/ui/button"

type Decision = "approve" | "deny"

/**
 * The two buttons of the consent screen. `oauthProviderClient` (see
 * auth-client.ts) forwards the signed query of this page, so the server knows
 * which authorization request is being decided. On success the server answers
 * with the URL to return to the connecting app.
 */
export function ConsentActions() {
  const [pending, setPending] = useState<Decision | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function decide(decision: Decision) {
    setError(null)
    setPending(decision)
    const { data, error: failure } = await authClient.oauth2.consent({ accept: decision === "approve" })
    if (failure || !data?.url) {
      setError(
        "No pudimos registrar tu decisión porque falló la comunicación con el servidor. Revisá tu conexión y volvé a intentar."
      )
      setPending(null)
      return
    }
    window.location.href = data.url
  }

  return (
    <div className="space-y-3">
      {error ? (
        <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" className="h-11 flex-1 text-base" onClick={() => decide("approve")} disabled={pending !== null}>
          {pending === "approve" ? "Aprobando…" : "Aprobar"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 flex-1 text-base"
          onClick={() => decide("deny")}
          disabled={pending !== null}
        >
          {pending === "deny" ? "Rechazando…" : "Rechazar"}
        </Button>
      </div>
    </div>
  )
}
