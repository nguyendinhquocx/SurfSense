// The agent-token allowlist, matched on the PUBLIC uri Caddy hands to
// forward_auth (before it strips /api): a token may only list, upload and
// delete documents — every other route stays behind the sign-in session.
import { routedPath } from "./verify.ts"

const AGENT_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ["POST", /^\/api\/workspaces\/\d+\/documents\/upload$/],
  ["GET", /^\/api\/workspaces\/\d+\/documents$/],
  ["GET", /^\/api\/workspaces\/\d+\/folders$/],
  ["DELETE", /^\/api\/workspaces\/\d+\/documents\/\d+$/],
]

export function agentRouteAllowed(method: string, uri: string): boolean {
  const path = routedPath(uri)
  if (path === null) return false
  const upper = method.toUpperCase()
  return AGENT_ROUTES.some(([routeMethod, pattern]) => routeMethod === upper && pattern.test(path))
}
