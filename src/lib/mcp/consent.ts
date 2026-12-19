/**
 * Where the authorization code will be sent, as the user should read it on the
 * consent screen: the host of each redirect URI (scheme and host for non-web
 * schemes such as `cursor://`). Anything that is not a URL is dropped.
 */
export function redirectHosts(uris: unknown): string[] {
  if (!Array.isArray(uris)) return []
  const hosts = new Set<string>()
  for (const uri of uris) {
    if (typeof uri !== "string") continue
    try {
      const url = new URL(uri)
      if (url.protocol === "http:" || url.protocol === "https:") hosts.add(url.host)
      else if (url.host) hosts.add(`${url.protocol}//${url.host}`)
    } catch {
      // not a URL: nothing to show
    }
  }
  return [...hosts]
}
