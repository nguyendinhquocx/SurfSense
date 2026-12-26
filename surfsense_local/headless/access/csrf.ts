// Reject browser-initiated unsafe requests from other origins, including same-site siblings.
export function csrfAllowed(method: string, origin: string | undefined, fetchSite: string | undefined, proto: string | undefined, host: string | undefined): boolean {
  if (!/^[A-Z]+$/.test(method)) return false
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return true
  if (origin !== undefined) {
    try {
      if (!proto || !host || !/^(http|https)$/.test(proto)) return false
      const target = new URL(`${proto}://${host}`)
      const source = new URL(origin)
      return target.origin !== "null" && source.origin === origin && source.origin === target.origin && target.host === host
    } catch {
      return false
    }
  }
  return fetchSite !== "cross-site" && fetchSite !== "same-site"
}
