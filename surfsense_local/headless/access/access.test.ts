import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"

import { GuessLimit } from "./guess-limit.ts"
import { applySetupPassword, handOverToApp, readPassword, setPassword } from "./password-store.ts"
import { startAccess } from "./server.ts"
import { verifyAgentToken } from "./token-store.ts"

const GATEWAY = "172.18.0.1"
// Sample passwords; nothing here guards anything real.
const PASSWORD = "correct horse battery" // pragma: allowlist secret
const NEW_PASSWORD = "a new long passphrase" // pragma: allowlist secret

type Ask = {
  method?: string
  path: string
  uri?: string
  host?: string
  client?: string
  cookie?: string
  origin?: string
  body?: unknown
  authorization?: string
  forwardedMethod?: string
  fetchSite?: string
  secret?: string
  signal?: AbortSignal
  /** What Cloudflare's tunnel puts in CF-Connecting-IP. */
  visitor?: string
}

async function serve(
  t: TestContext,
  options: {
    password?: string
    fromSetup?: boolean
    allowedHosts?: string
    signInOff?: boolean
    agentTokenVerifier?: (dataDir: string, presented: string, nowMs: number) => Promise<boolean>
    onTokenSlotQueued?: () => void
    onTokenSlotAborted?: () => void
    clientIpHeader?: string
  } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), "surfsense-access-"))
  if (options.password) await setPassword(dataDir, options.password, options.fromSetup ? "setup" : "app")
  const server = await startAccess({
    dataDir,
    secret: "a".repeat(64),
    allowedHosts: options.allowedHosts ?? "",
    signInOff: options.signInOff ?? false,
    gateway: () => GATEWAY,
    agentTokenVerifier: options.agentTokenVerifier,
    onTokenSlotQueued: options.onTokenSlotQueued,
    onTokenSlotAborted: options.onTokenSlotAborted,
    clientIpHeader: options.clientIpHeader,
  })
  t.after(() => {
    server.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const port = (server.address() as AddressInfo).port

  // As Caddy sends it: the browser's host, cookie and address in X-Forwarded-*.
  // (fetch drops a Host header of its own; Caddy's X-Forwarded-Host is what counts.)
  async function ask(request: Ask) {
    const headers: Record<string, string> = {
      "X-Forwarded-Host": request.host ?? "localhost:4929",
      "X-Forwarded-For": request.client ?? GATEWAY,
      "X-Forwarded-Proto": "http",
    }
    if (request.uri) headers["X-Forwarded-Uri"] = request.uri
    if (request.visitor !== undefined) headers["CF-Connecting-IP"] = request.visitor
    if (request.cookie) headers.Cookie = request.cookie
    if (request.origin) headers.Origin = request.origin
    if (request.authorization) headers.Authorization = request.authorization
    if (request.path === "/verify" && request.forwardedMethod !== "") headers["X-Forwarded-Method"] = request.forwardedMethod ?? "GET"
    if (request.fetchSite) headers["Sec-Fetch-Site"] = request.fetchSite
    if (request.secret) headers["X-SurfSense-Internal-Secret"] = request.secret
    if (request.body !== undefined) headers["Content-Type"] = "application/json"
    const response = await fetch(`http://127.0.0.1:${port}${request.path}`, {
      method: request.method ?? "GET",
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: request.signal,
    })
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? ""
    return { status: response.status, cookie, response }
  }
  const verify = (uri: string, rest: Omit<Ask, "path" | "uri"> = {}) =>
    ask({ path: "/verify", uri, ...rest }).then((r) => r.status)
  return { ask, verify, dataDir }
}

test("CSRF protects owner verify, bearer and access endpoints", async (t) => {
  const { ask, verify } = await serve(t, { signInOff: true })
  for (const origin of ["null", "http://evil.example", "https://localhost:4929", "http://localhost:4929/path"]) {
    assert.equal(await verify("/api/test", { forwardedMethod: "POST", origin }), 403)
    assert.equal((await ask({ path: "/access/sign-out", method: "POST", origin })).status, 403)
  }
  for (const fetchSite of ["same-site", "cross-site"]) {
    assert.equal(await verify("/api/test", { forwardedMethod: "POST", fetchSite }), 403)
    assert.equal((await ask({ path: "/access/sign-out", method: "POST", fetchSite })).status, 403)
  }
  assert.equal(await verify("/api/test", { forwardedMethod: "POST", origin: "http://localhost:4929" }), 200)
  assert.equal(await verify("/api/test", { forwardedMethod: "POST" }), 200)
  assert.equal(await verify("/api/test", { forwardedMethod: "" }), 403)
  assert.equal((await ask({ path: "/access/sign-out", method: "POST", origin: "http://localhost:4929" })).status, 204)
})

const LAN = { host: "surfsense.lan", client: "192.168.1.30" }

test("without a password, only the app's files open, on any machine, so it can be set up", async (t) => {
  const { verify } = await serve(t)

  assert.equal(await verify("/"), 200)
  assert.equal(await verify("/", LAN), 200)
  assert.equal(await verify("/api/documents"), 401)
  assert.equal(await verify("/api/documents", LAN), 401)
})

test("the first password is set from any browser, and signs it in", async (t) => {
  const { ask, verify } = await serve(t)

  const created = await ask({ method: "POST", path: "/access/password", ...LAN, body: { password: PASSWORD } })

  assert.equal(created.status, 204)
  assert.equal(await verify("/api/documents", LAN), 401)
  assert.equal(await verify("/api/documents", { ...LAN, cookie: created.cookie }), 200)
})

test("two browsers setting the first password at once: one sets it, the other must sign in", async (t) => {
  const { ask } = await serve(t)

  const statuses = await Promise.all(
    [PASSWORD, NEW_PASSWORD].map((password) =>
      ask({ method: "POST", path: "/access/password", ...LAN, body: { password } }).then((r) => r.status),
    ),
  )

  assert.deepEqual(statuses.sort(), [204, 403])
})

test("a password set in the server's setup is not changed from the app", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD, fromSetup: true })
  const { cookie } = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })

  const changed = await ask({
    method: "POST",
    path: "/access/password",
    cookie,
    body: { current: PASSWORD, password: NEW_PASSWORD },
  })

  assert.equal(changed.status, 409)
  const { response } = await ask({ path: "/access/state", cookie })
  assert.equal(((await response.json()) as { source: string }).source, "setup")
})

test("with sign-in turned off, an allowed address opens with no password, and any other name is still refused", async (t) => {
  const { verify } = await serve(t, { signInOff: true, allowedHosts: "surfsense.example.com" })

  assert.equal(await verify("/api/documents", { host: "surfsense.example.com", client: "198.51.100.7" }), 200)
  // A page rebinding its own name to this address never names one of ours.
  assert.equal(await verify("/api/documents", { host: "evil.example", client: "198.51.100.7" }), 403)
})

test("with a password, every route but the app's files and health needs a session", async (t) => {
  const { verify } = await serve(t, { password: PASSWORD })

  assert.equal(await verify("/"), 200)
  assert.equal(await verify("/assets/main-abc.js"), 200)
  assert.equal(await verify("/api/health"), 200)
  assert.equal(await verify("/api/documents"), 401)
  // Caddy matches /api/* decoded, case-blind and with slashes merged; so must this.
  for (const uri of ["/%61pi/documents", "/API/documents", "//api/documents", "/x/../api/documents", "/%E0%A4%A"]) {
    assert.equal(await verify(uri), 401, uri)
  }
  // A provider fetches the instance's own client document, with no session.
  assert.equal(await verify("/plugins/oauth/client.json"), 200)
  // Opened beyond the host: another machine reaches the sign-in, not the data.
  assert.equal(await verify("/", { host: "surfsense.lan", client: "192.168.1.30" }), 200)
  assert.equal(await verify("/api/documents", { host: "surfsense.lan", client: "192.168.1.30" }), 401)
})

// The browser may come back on another name than it signed in on, such as
// 127.0.0.1 after localhost, and so without the cookie. The sign-in's own
// state and PKCE guard these, not the session (RFC 9700).
test("a sign-in's callback passes without a session, on any name the host is", async (t) => {
  const { verify } = await serve(t, { password: PASSWORD })

  assert.equal(await verify("/callback?code=c&state=s", { host: "127.0.0.1:4929" }), 200)
  assert.equal(await verify("/plugins/oauth/callback?code=c&state=s", { host: "127.0.0.1:4929" }), 200)
  assert.equal(await verify("/plugins/oauth/callback?code=c&state=s", { host: "surfsense.lan", client: "192.168.1.30" }), 200)
  // Only the callbacks themselves: a path beneath or beside one is still the data's.
  assert.equal(await verify("/callbacks", { host: "127.0.0.1:4929" }), 200)
  assert.equal(await verify("/api/callback"), 401)
})

test("signing in with the password opens every route; a wrong one does not", async (t) => {
  const { ask, verify } = await serve(t, { password: PASSWORD })

  const wrong = await ask({ method: "POST", path: "/access/sign-in", body: { password: "nope" } }) // pragma: allowlist secret
  assert.equal(wrong.status, 401)
  assert.equal(wrong.cookie, "")

  const right = await ask({
    method: "POST",
    path: "/access/sign-in",
    body: { password: PASSWORD },
  })
  assert.equal(right.status, 204)
  const flags = right.response.headers.get("set-cookie") ?? ""
  assert.match(flags, /HttpOnly/)
  // Strict: no other site's page, link or redirect ever carries it; a sign-in's
  // callback needs none.
  assert.match(flags, /SameSite=Strict/)
  assert.equal(await verify("/api/documents", { cookie: right.cookie }), 200)
})

test("the session cookie is Secure when the browser came over HTTPS", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })

  const signedIn = await fetchWithProto(ask, "https")
  assert.match(signedIn, /Secure/)
})

async function fetchWithProto(ask: Awaited<ReturnType<typeof serve>>["ask"], proto: string) {
  // ask() sends http; repeat its request with the scheme Caddy reports.
  const probe = await ask({ path: "/access/state" })
  const port = new URL(probe.response.url).port
  const response = await fetch(`http://127.0.0.1:${port}/access/sign-in`, {
    method: "POST",
    headers: {
      "X-Forwarded-Host": "localhost:4929",
      "X-Forwarded-For": GATEWAY,
      "X-Forwarded-Proto": proto,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: PASSWORD }),
  })
  return response.headers.get("set-cookie") ?? ""
}

test("opening the app renews a signed-in session for another 400 days", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })
  const signedIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })

  const inside = await ask({ path: "/access/state", cookie: signedIn.cookie })
  const outside = await ask({ path: "/access/state" })
  const port = new URL(inside.response.url).port
  const sibling = await fetch(`http://127.0.0.1:${port}/access/state`, {
    headers: {
      "X-Forwarded-Host": "localhost:4929",
      "X-Forwarded-For": GATEWAY,
      "Sec-Fetch-Site": "same-site",
      Cookie: signedIn.cookie,
    },
  })
  assert.equal(sibling.headers.get("set-cookie"), null)

  assert.match(inside.response.headers.get("set-cookie") ?? "", /Max-Age=34560000/)
  assert.equal(outside.response.headers.get("set-cookie"), null)
})

test("five wrong passwords in a minute slow the sixth guess, even a right one", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })
  const guess = (password: string) =>
    ask({ method: "POST", path: "/access/sign-in", client: "192.168.1.30", host: "surfsense.lan", body: { password } })

  for (let i = 0; i < 5; i++) assert.equal((await guess("nope")).status, 401)
  const slowed = await guess(PASSWORD)
  assert.equal(slowed.status, 429)
  assert.ok(Number(slowed.response.headers.get("retry-after")) > 0)
  // Another client is not held up by this one's guesses.
  const other = await ask({
    method: "POST",
    path: "/access/sign-in",
    client: "192.168.1.31",
    host: "surfsense.lan",
    body: { password: PASSWORD },
  })
  assert.equal(other.status, 204)
})

test("guesses sent at once are counted before any is checked", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })

  const statuses = await Promise.all(
    Array.from({ length: 20 }, () =>
      ask({ method: "POST", path: "/access/sign-in", ...LAN, body: { password: "nope" } }).then((r) => r.status), // pragma: allowlist secret
    ),
  )

  assert.equal(statuses.filter((status) => status === 401).length, 5)
  assert.equal(statuses.filter((status) => status === 429).length, 15)
})

test("sign-in and sign-out refuse a request from another site", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })

  const forged = await ask({
    method: "POST",
    path: "/access/sign-in",
    origin: "https://evil.example",
    body: { password: PASSWORD },
  })
  assert.equal(forged.status, 403)
  const sameSite = await ask({
    method: "POST",
    path: "/access/sign-in",
    origin: "http://localhost:4929",
    body: { password: PASSWORD },
  })
  assert.equal(sameSite.status, 204)
})

test("signing out clears the browser's session", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })
  const signedIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })

  const out = await ask({ method: "POST", path: "/access/sign-out", cookie: signedIn.cookie })
  assert.equal(out.status, 204)
  assert.match(out.response.headers.get("set-cookie") ?? "", /Max-Age=0/)
})

test("changing the password needs the current one, and ends every other session", async (t) => {
  const { ask, verify } = await serve(t, { password: PASSWORD })
  const phone = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  const laptop = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })

  const withoutCurrent = await ask({
    method: "POST",
    path: "/access/password",
    cookie: laptop.cookie,
    body: { password: NEW_PASSWORD },
  })
  assert.equal(withoutCurrent.status, 403)

  const changed = await ask({
    method: "POST",
    path: "/access/password",
    cookie: laptop.cookie,
    body: { current: PASSWORD, password: NEW_PASSWORD },
  })
  assert.equal(changed.status, 204)
  assert.equal(await verify("/api/documents", { cookie: phone.cookie }), 401)
  assert.equal(await verify("/api/documents", { cookie: changed.cookie }), 200)
})

test("a password shorter than eight characters is refused", async (t) => {
  const { ask } = await serve(t)

  const short = await ask({ method: "POST", path: "/access/password", body: { password: "short" } }) // pragma: allowlist secret
  assert.equal(short.status, 422)
})

test("with allowed hosts named, any other host is refused before sign-in", async (t) => {
  const { verify } = await serve(t, { password: PASSWORD, allowedHosts: "surfsense.lan, 192.168.1.20" })

  assert.equal(await verify("/", { host: "surfsense.lan", client: "192.168.1.30" }), 200)
  assert.equal(await verify("/", { host: "192.168.1.20:4929", client: "192.168.1.30" }), 200)
  // A name a rebinding page points at this address is not one of them.
  assert.equal(await verify("/", { host: "attacker.example", client: "192.168.1.30" }), 403)
  assert.equal(await verify("/callback?code=c&state=s", { host: "attacker.example", client: "192.168.1.30" }), 403)
})

test("the state tells the app whether to show the sign-in", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })

  const before = await ask({ path: "/access/state" })
  const expected = { password: true, host: true, source: "app", signInOff: false }
  assert.deepEqual(await before.response.json(), { ...expected, signedIn: false })
  const signedIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  const after = await ask({ path: "/access/state", cookie: signedIn.cookie })
  assert.deepEqual(await after.response.json(), { ...expected, signedIn: true })
})

test("the password is stored hashed, readable by its owner only", async (t) => {
  const { dataDir } = await serve(t, { password: PASSWORD })

  const { readFileSync } = await import("node:fs")
  const stored = readFileSync(join(dataDir, "access.json"), "utf8")
  assert.doesNotMatch(stored, /correct horse battery/)
  assert.equal(statSync(join(dataDir, "access.json")).mode & 0o777, 0o600)
})

test("once the setup stops setting it, the password stays and becomes the app's", async (t) => {
  const { ask, dataDir } = await serve(t, { password: PASSWORD, fromSetup: true })

  handOverToApp(dataDir)

  const { response } = await ask({ path: "/access/state" })
  assert.deepEqual(
    (({ password, source }) => ({ password, source }))((await response.json()) as Record<string, unknown>),
    { password: true, source: "app" },
  )
})

async function waitUntil(predicate: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${what}`)
}

function internalSecret(dataDir: string): string {
  return (JSON.parse(readFileSync(join(dataDir, "agent-tokens-internal.json"), "utf8")) as { secret: string }).secret
}

async function createToken(ask: Awaited<ReturnType<typeof serve>>["ask"], dataDir: string) {
  const created = await ask({
    method: "POST",
    path: "/access/agent-tokens",
    secret: internalSecret(dataDir),
    body: { label: "test-agent" },
  })
  assert.equal(created.status, 201)
  const payload = (await created.response.json()) as { token: string; id: string }
  assert.match(payload.token, /^ssat_[0-9a-f]{16}\./)
  return payload
}

test("an agent token passes only the document routes an agent needs", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  const bearer = { authorization: `Bearer ${token}` }

  assert.equal(await verify("/api/workspaces/1/documents", { ...bearer, forwardedMethod: "GET" }), 200)
  assert.equal(await verify("/api/workspaces/1/documents/upload", { ...bearer, forwardedMethod: "POST" }), 200)
  assert.equal(await verify("/api/workspaces/1/folders", { ...bearer, forwardedMethod: "GET" }), 200)
  assert.equal(await verify("/api/workspaces/1/documents/7", { ...bearer, forwardedMethod: "DELETE" }), 200)
  // Everything else stays behind the sign-in session, token or not.
  assert.equal(await verify("/api/settings/instructions", { ...bearer, forwardedMethod: "GET" }), 403)
  assert.equal(await verify("/api/workspaces/1/documents", { ...bearer, forwardedMethod: "POST" }), 403)
  assert.equal(await verify("/api/workspaces/1/documents/7", { ...bearer, forwardedMethod: "GET" }), 403)
  assert.equal(await verify("/api/internal/events", { ...bearer, forwardedMethod: "GET" }), 403)
})

test("a wrong, revoked or expired agent token is refused, and a bad bearer beats a good cookie", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token, id } = await createToken(ask, dataDir)
  const signIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  assert.equal(signIn.status, 204)

  const wrong = `ssat_${id}.wrongsecretwrongsecretwrongsecre1`
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${wrong}`, forwardedMethod: "GET" }), 401)
  // Bearer present decides: even a signed-in cookie does not rescue a bad token.
  assert.equal(
    await verify("/api/workspaces/1/documents", { cookie: signIn.cookie, authorization: `Bearer ${wrong}`, forwardedMethod: "GET" }),
    401,
  )
  assert.equal(await verify("/api/workspaces/1/documents", { cookie: signIn.cookie }), 200)

  const revoked = await ask({ method: "DELETE", path: `/access/agent-tokens/${id}`, secret: internalSecret(dataDir) })
  assert.equal(revoked.status, 204)
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }), 401)
})

test("an expired agent token is refused", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token, id } = await createToken(ask, dataDir)
  const storePath = join(dataDir, "agent-tokens.json")
  const store = JSON.parse(readFileSync(storePath, "utf8")) as { tokens: Array<Record<string, unknown>> }
  for (const record of store.tokens) if (record.id === id) record.expiresAt = "2000-01-01T00:00:00.000Z"
  writeFileSync(storePath, JSON.stringify(store))
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }), 401)
})

test("a corrupt agent token store fails closed for tokens but never breaks password sign-in", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  writeFileSync(join(dataDir, "agent-tokens.json"), "not json")

  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }), 503)
  const signIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  assert.equal(signIn.status, 204)
  assert.equal(await verify("/api/workspaces/1/documents", { cookie: signIn.cookie }), 200)
})

test("a token store lost after first use is 503; never created is simply empty", async (t) => {
  const fresh = await serve(t, { password: PASSWORD })
  assert.equal(
    await fresh.verify("/api/workspaces/1/documents", {
      authorization: "Bearer ssat_0000000000000000.whateverwhateverwtaevervalue1",
      forwardedMethod: "GET",
    }),
    401,
  )

  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  rmSync(join(dataDir, "agent-tokens.json"))
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }), 503)
})

test("token management needs the internal secret: neither a bearer token nor a session earns it", async (t) => {
  const { ask, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)

  const noSecret = await ask({ method: "POST", path: "/access/agent-tokens", body: { label: "x" } })
  assert.equal(noSecret.status, 401)
  const withBearer = await ask({
    method: "POST",
    path: "/access/agent-tokens",
    authorization: `Bearer ${token}`,
    body: { label: "x" },
  })
  assert.equal(withBearer.status, 401)
  const wrongSecret = await ask({ method: "POST", path: "/access/agent-tokens", secret: "0".repeat(64), body: { label: "x" } })
  assert.equal(wrongSecret.status, 401)
})

test("malformed and encoded uris fail closed for agent tokens", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  const bearer = { authorization: `Bearer ${token}` }

  assert.equal(await verify("/api/workspaces/%E0%A4%A/documents", { ...bearer, forwardedMethod: "GET" }), 403)
  assert.equal(await verify("/api/workspaces/1/documents/%2e%2e/settings", { ...bearer, forwardedMethod: "GET" }), 403)
  assert.equal(await verify("/API/WORKSPACES/1/DOCUMENTS", { ...bearer, forwardedMethod: "GET" }), 200)
})

test("token management does not exist on a public (sign-in-off) instance", async (t) => {
  const { ask, dataDir } = await serve(t, { signInOff: true })
  const created = await ask({
    method: "POST",
    path: "/access/agent-tokens",
    secret: internalSecret(dataDir),
    body: { label: "x" },
  })
  assert.equal(created.status, 404)
  const listed = await ask({ path: "/access/agent-tokens", secret: internalSecret(dataDir) })
  assert.equal(listed.status, 404)
})

test("a bearer spray never locks the password sign-in of the same client", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { id } = await createToken(ask, dataDir)
  const wrong = `ssat_${id}.wrongsecretwrongsecretwrongsecre1`
  for (let i = 0; i < 5; i++) {
    assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${wrong}`, forwardedMethod: "GET" }), 401)
  }
  // The password limiter is untouched by bearer failures.
  const signIn = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  assert.equal(signIn.status, 204)
})

test("a concurrent burst of wrong bearer tokens is shed by the limiter, not by scrypting all of them", async (t) => {
  let calls = 0
  let active = 0
  let peak = 0
  let entered = 0
  let releaseLatch!: () => void
  const latch = new Promise<void>((resolve) => {
    releaseLatch = resolve
  })
  const { ask, verify, dataDir } = await serve(t, {
    password: PASSWORD,
    agentTokenVerifier: async (dataDir2, presented, now) => {
      calls++
      entered++
      active++
      peak = Math.max(peak, active)
      if (entered === 2) releaseLatch()
      try {
        await latch
        return await verifyAgentToken(dataDir2, presented, now)
      } finally {
        active--
      }
    },
  })
  const { id } = await createToken(ask, dataDir)
  const wrong = `ssat_${id}.wrongsecretwrongsecretwrongsecre1`
  const results = await Promise.all(
    Array.from({ length: 16 }, () =>
      verify("/api/workspaces/1/documents", { authorization: `Bearer ${wrong}`, forwardedMethod: "GET" }),
    ),
  )
  assert.deepEqual(results, Array(16).fill(401))
  // The latch forces both slots busy at once, so peak must really reach the cap;
  // failures then reach the guess limit (5) and the rest are shed at the slot
  // re-check without ever calling the verifier (calls stays near the limit).
  assert.ok(calls >= 5 && calls <= 7, `verifier calls ${calls} should stay near the guess limit`)
  assert.equal(peak, 2)
})

test("a client disconnecting while queued never reaches the verifier and frees its queue capacity", async (t) => {
  let calls = 0
  let queued = 0
  let aborted = 0
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  let signalQueueFull!: () => void
  const queueFull = new Promise<void>((resolve) => {
    signalQueueFull = resolve
  })
  let signalRefilled!: () => void
  const refilled = new Promise<void>((resolve) => {
    signalRefilled = resolve
  })
  let signalAborted!: () => void
  const abortedSignal = new Promise<void>((resolve) => {
    signalAborted = resolve
  })
  const { ask, verify, dataDir } = await serve(t, {
    password: PASSWORD,
    agentTokenVerifier: async (dataDir2, presented, now) => {
      calls++
      await gate
      return verifyAgentToken(dataDir2, presented, now)
    },
    onTokenSlotQueued: () => {
      queued++
      if (queued === 8) signalQueueFull()
      if (queued === 9) signalRefilled()
    },
    onTokenSlotAborted: () => {
      aborted++
      signalAborted()
    },
  })
  const { token } = await createToken(ask, dataDir)
  const bearer = { authorization: `Bearer ${token}`, forwardedMethod: "GET" }
  const first = verify("/api/workspaces/1/documents", bearer)
  const second = verify("/api/workspaces/1/documents", bearer)
  await waitUntil(() => calls === 2, "both verify slots busy")

  const controller = new AbortController()
  const third = verify("/api/workspaces/1/documents", { ...bearer, signal: controller.signal })
  const thirdOutcome = third.then(
    () => "resolved",
    () => "rejected",
  )
  const fillers = Array.from({ length: 7 }, () => verify("/api/workspaces/1/documents", bearer))
  await queueFull // third + 7 fillers are provably queued (8 of 8 places taken)

  controller.abort()
  await abortedSignal // server-side removal, not a sleep guess
  assert.equal(aborted, 1)

  const eleventh = verify("/api/workspaces/1/documents", bearer)
  await refilled // accepted into the freed place instead of being shed as overload

  releaseGate()
  assert.deepEqual(await Promise.all([first, second, ...fillers, eleventh]), Array(10).fill(200))
  assert.equal(await thirdOutcome, "rejected")
  assert.equal(calls, 10) // the aborted waiter never reached the verifier
})

test("the client is the last forwarded hop, not a client-supplied first one", async (t) => {
  const { verify } = await serve(t, { password: PASSWORD, allowedHosts: "example.com" })
  // Local host, spoofed first entry, gateway last: treated as a host request
  // (401 sign-in), not refused as a foreign host (403).
  assert.equal(await verify("/api/documents", { host: "localhost:4929", client: "9.9.9.9, 172.18.0.1" }), 401)
})

test("a burst of concurrent valid bearer tokens all pass", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }),
    ),
  )
  assert.deepEqual(results, [200, 200, 200, 200, 200, 200])
})

test("a token with a corrupt expiry timestamp fails closed with 503", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token, id } = await createToken(ask, dataDir)
  const storePath = join(dataDir, "agent-tokens.json")
  const store = JSON.parse(readFileSync(storePath, "utf8")) as { tokens: Array<Record<string, unknown>> }
  for (const record of store.tokens) if (record.id === id) record.expiresAt = "not-a-date"
  writeFileSync(storePath, JSON.stringify(store))
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "GET" }), 503)
})

test("a missing or malformed forwarded method fails closed for agent tokens", async (t) => {
  const { ask, verify, dataDir } = await serve(t, { password: PASSWORD })
  const { token } = await createToken(ask, dataDir)
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "" }), 403)
  assert.equal(await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "POST", origin: "http://evil.example" }), 403)
  assert.equal(
    await verify("/api/workspaces/1/documents", { authorization: `Bearer ${token}`, forwardedMethod: "get stuff" }),
    403,
  )
})

test("the workers' internal routes are refused to every browser, signed in or not", async (t) => {
  const { ask, verify } = await serve(t, { password: PASSWORD })
  const { cookie } = await ask({ method: "POST", path: "/access/sign-in", body: { password: PASSWORD } })
  const open = await serve(t, { signInOff: true })

  // Never "sign in first": nothing outside the container reaches them.
  assert.equal(await verify("/api/internal/events"), 403)
  assert.equal(await verify("/api/internal/events", { cookie }), 403)
  assert.equal(await verify("/%61pi/internal/events", { cookie }), 403)
  assert.equal(await open.verify("/api/internal/events"), 403)
})

// Behind a tunnel every visitor reaches Caddy from the Docker gateway, so without
// the tunnel's own header one stranger's failures would lock out everybody.
const TUNNEL = { clientIpHeader: "cf-connecting-ip", password: PASSWORD, allowedHosts: "notebook.example" }
const PUBLIC = { host: "notebook.example", client: GATEWAY }

test("behind a tunnel, one visitor's wrong passwords do not lock out another", async (t) => {
  const { ask } = await serve(t, TUNNEL)
  const signIn = (visitor: string, password: string) =>
    ask({ method: "POST", path: "/access/sign-in", ...PUBLIC, visitor, body: { password } }).then((r) => r.status)

  for (let i = 0; i < 5; i++) assert.equal(await signIn("203.0.113.1", "wrong password"), 401)

  assert.equal(await signIn("203.0.113.1", PASSWORD), 429)
  assert.equal(await signIn("2001:db8::7", PASSWORD), 204)
})

test("behind a tunnel, one visitor's wrong tokens do not lock out another's token", async (t) => {
  const { verify } = await serve(t, { ...TUNNEL, agentTokenVerifier: async (_dir, presented) => presented === "good" })
  const bearer = (visitor: string, token: string) =>
    verify("/api/workspaces/1/documents", { ...PUBLIC, visitor, authorization: `Bearer ${token}`, forwardedMethod: "GET" })

  for (let i = 0; i < 5; i++) assert.equal(await bearer("203.0.113.1", "bad"), 401)

  assert.equal(await bearer("203.0.113.1", "good"), 401)
  assert.equal(await bearer("203.0.113.2", "good"), 200)
})

test("an absent, repeated or junk address never earns fresh guesses", async (t) => {
  const { ask } = await serve(t, TUNNEL)
  const signIn = (visitor: string | undefined, password: string) =>
    ask({ method: "POST", path: "/access/sign-in", ...PUBLIC, visitor, body: { password } }).then((r) => r.status)

  for (const visitor of ["junk-1", "203.0.113.1, 203.0.113.2", "", "junk-2", undefined]) {
    assert.equal(await signIn(visitor, "wrong password"), 401)
  }

  assert.equal(await signIn("junk-3", PASSWORD), 429)
  assert.equal(await signIn(undefined, PASSWORD), 429)
  assert.equal(await signIn("203.0.113.9", PASSWORD), 204)
})

test("without the setting, the header is ignored: it cannot be used to dodge the limit", async (t) => {
  const { ask } = await serve(t, { password: PASSWORD })
  const signIn = (visitor: string, password: string) =>
    ask({ method: "POST", path: "/access/sign-in", visitor, body: { password } }).then((r) => r.status)

  for (let i = 0; i < 5; i++) assert.equal(await signIn(`203.0.113.${i}`, "wrong password"), 401)

  assert.equal(await signIn("203.0.113.99", PASSWORD), 429)
})

test("with the setting, the server itself is still recognised, as the health check needs", async (t) => {
  const { verify } = await serve(t, TUNNEL)

  assert.equal(await verify("/api/health", { host: "localhost", client: GATEWAY }), 200)
  assert.equal(await verify("/api/health", { host: "localhost", client: "127.0.0.1" }), 200)
})

test("one IPv6 subscriber cannot dodge the limit by changing address", async (t) => {
  const { ask } = await serve(t, TUNNEL)
  const signIn = (visitor: string, password: string) =>
    ask({ method: "POST", path: "/access/sign-in", ...PUBLIC, visitor, body: { password } }).then((r) => r.status)

  const sameNetwork = ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:0db8:0001:0002:aaaa::", "2001:DB8:1:2:0:0:0:5", "2001:db8:1:2:ffff:ffff:ffff:ffff"]
  for (const visitor of sameNetwork) assert.equal(await signIn(visitor, "wrong password"), 401)

  assert.equal(await signIn("2001:db8:1:2::99", PASSWORD), 429)
  assert.equal(await signIn("2001:db8:1:3::99", PASSWORD), 204)
  assert.equal(await signIn("::ffff:203.0.113.5", PASSWORD), 204)
})

test("the guess table stays bounded, and newcomers past the bound share one limit", () => {
  const limit = new GuessLimit(3)
  const now = 1_000_000
  for (const client of ["a", "b", "c"]) limit.failed(client, now)

  for (let i = 0; i < 5; i++) limit.failed(`newcomer-${i}`, now)

  assert.equal(limit.size, 4)
  assert.ok(limit.waitSeconds("another-newcomer", now) > 0)
  assert.equal(limit.waitSeconds("a", now), 0)

  // A minute on, the old entries are dropped and newcomers count alone again.
  assert.equal(limit.waitSeconds("another-newcomer", now + 61_000), 0)
  assert.equal(limit.size, 0)
})

test("a restart keeps sessions: the setup's unchanged password keeps its version", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "access-"))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  await applySetupPassword(dataDir, "first password")
  await applySetupPassword(dataDir, "first password")
  assert.equal(readPassword(dataDir)?.version, 1)

  await applySetupPassword(dataDir, "second password")
  assert.equal(readPassword(dataDir)?.version, 2)

  handOverToApp(dataDir)
  await applySetupPassword(dataDir, "second password")
  assert.deepEqual([readPassword(dataDir)?.version, readPassword(dataDir)?.source], [2, "setup"])
})
