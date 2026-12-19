import type { Metadata } from "next"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { auth } from "@/lib/auth/better-auth"
import { getSessionUser } from "@/lib/auth/session"
import { redirectHosts } from "@/lib/mcp/consent"
import { ConsentActions } from "./consent-actions"

export const metadata: Metadata = { title: "Autorizar conexión" }
export const dynamic = "force-dynamic"

type SearchParams = Promise<{ client_id?: string; scope?: string; redirect_uri?: string }>

/**
 * Consent screen of mangui's OAuth server (the `consentPage` of the `mcp`
 * plugin). It lives under /api/mcp/ so the MCP feature stays in one place.
 * The authorization endpoint sends the browser here, with a signed query,
 * only after the user is signed in.
 */
export default async function ConsentPage({ searchParams }: { searchParams: SearchParams }) {
  const { client_id: clientId, scope, redirect_uri: requestedRedirect } = await searchParams
  const requestHeaders = await headers()
  const user = await getSessionUser(requestHeaders)
  if (!user) redirect("/login")
  if (!clientId) redirect("/inicio")

  const client = await auth.api
    .getOAuthClientPublic({ headers: requestHeaders, query: { client_id: clientId } })
    .catch(() => null)
  const name = (client as { client_name?: string; name?: string } | null)?.client_name ??
    (client as { name?: string } | null)?.name ??
    "Una aplicación"

  // Where the code goes: the redirect of this very request (part of the signed
  // query), else the ones the client registered.
  let uris: unknown = requestedRedirect ? [requestedRedirect] : []
  if (redirectHosts(uris).length === 0) {
    const context = await auth.$context
    const registered = await context.adapter
      .findOne<{ redirectUris?: unknown }>({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] })
      .catch(() => null)
    uris = registered?.redirectUris
  }
  const hosts = redirectHosts(uris)

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4 py-10">
      <div className="space-y-2">
        <h1 className="text-2xl tracking-tight" style={{ fontFamily: "var(--font-display)" }}>
          Conectar {name} a mangui
        </h1>
        <p className="text-sm text-muted-foreground">
          Vas a darle acceso a tu cuenta ({user.email}). Podés revocarlo cuando quieras.
        </p>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>Podrá leer tus cuentas, saldos, categorías, movimientos y transferencias.</li>
        <li>Podrá registrar movimientos y transferencias, y corregir una fila puntual.</li>
        <li>No podrá borrar nada ni tocar tu plan o tus datos de pago.</li>
      </ul>
      {hosts.length > 0 ? (
        <div className="space-y-1 rounded-md border px-3 py-2 text-sm">
          <p>
            Te va a devolver a: <strong>{hosts.join(", ")}</strong>
          </p>
          <p className="text-xs text-muted-foreground">
            Solo autorizá si reconocés esta dirección (para Claude: claude.ai).
          </p>
        </div>
      ) : null}
      {scope ? <p className="text-xs text-muted-foreground">Permisos pedidos: {scope}</p> : null}
      <ConsentActions />
    </main>
  )
}
