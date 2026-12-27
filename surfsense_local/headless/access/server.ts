// The access service on loopback: Caddy's forward_auth asks /verify about every
// request, and the app reaches /access/* for its sign-in screen (ADR 0074).
import { timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { isIP, type AddressInfo } from "node:net"

import { agentRouteAllowed } from "./agent-gate.ts"
import { csrfAllowed } from "./csrf.ts"
import { GuessLimit } from "./guess-limit.ts"
import { hostName, isHostRequest } from "./host-request.ts"
import { checkPassword, MIN_LENGTH, readPassword, setPassword } from "./password-store.ts"
import { clearedCookieHeader, cookieHeader, issue, readCookie, sessionKey, valid } from "./session.ts"
import {
  createAgentToken,
  listAgentTokens,
  publishInternalAccess,
  revokeAgentToken,
  TokenStoreUnavailable,
  verifyAgentToken,
} from "./token-store.ts"
import { allowedHost, routedPath, verify } from "./verify.ts"

const MAX_BODY_BYTES = 4096

export type AccessOptions = {
  dataDir: string
  secret: string
  /** Comma-separated, from SURFSENSE_ALLOWED_HOSTS; empty allows any. */
  allowedHosts: string
  /** SURFSENSE_AUTH=none: the server's own proxy or VPN signs people in, so this never asks. */
  signInOff: boolean
  gateway: () => string | null
  port?: number
  /**
   * The header a proxy in front sets to the visitor's address, lowercase, such as
   * `cf-connecting-ip`. Only guess limiting reads it. Unset: the address Caddy saw.
   */
  clientIpHeader?: string
  /** Test seam: wraps agent token verification (counting/delaying in tests). */
  agentTokenVerifier?: (dataDir: string, presented: string, nowMs: number) => Promise<boolean>
  /** Test seam: notified when a bearer verify actually joins/leaves the slot queue. */
  onTokenSlotQueued?: () => void
  onTokenSlotAborted?: () => void
}

type Request = {
  host: string | undefined
  client: string
  /** Whom failed guesses count against. */
  guesser: string
  secure: boolean
  token: string | undefined
  authorization: string | undefined
}

// A tunnel or load balancer in front makes every visitor arrive from one address,
// and one stranger's wrong passwords would then lock everybody out. Its own header
// tells them apart. Anything but one address (absent, sent twice, junk) shares a
// bucket, so a bad value never earns a fresh set of guesses.
function namedGuesser(value: string | string[] | undefined): string {
  const address = typeof value === "string" ? value.trim() : ""
  const family = isIP(address)
  if (family === 4) return address
  return family === 6 ? network64(address) : "unverified"
}

// One IPv6 subscriber holds at least a /64, so counting whole addresses would
// hand them unlimited guesses. An IPv4 written inside IPv6 counts as itself.
function network64(address: string): string {
  const bare = address.split("%")[0].toLowerCase()
  if (bare.includes(".")) return bare.slice(bare.lastIndexOf(":") + 1)
  const [head, tail] = bare.split("::")
  const left = head ? head.split(":") : []
  const right = tail ? tail.split(":") : []
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0")
  const groups = [...left, ...zeros, ...right].slice(0, 4).map((group) => parseInt(group, 16).toString(16))
  return `${groups.join(":")}::/64`
}

function describe(request: IncomingMessage, clientIpHeader?: string): Request {
  // Only Caddy reaches this loopback port, and it sets these from the browser's request.
  // The client is the LAST forwarded hop — the address the nearest trusted proxy
  // actually saw; earlier entries arrived from whoever sent them and can be invented.
  const forwardedFor = String(request.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
  const forwarded = forwardedFor[forwardedFor.length - 1] ?? ""
  const client = forwarded || request.socket.remoteAddress || ""
  return {
    host: request.headers["x-forwarded-host"]?.toString() ?? request.headers.host,
    client,
    guesser: clientIpHeader ? namedGuesser(request.headers[clientIpHeader]) : client,
    secure: request.headers["x-forwarded-proto"] === "https",
    token: readCookie(request.headers.cookie),
    authorization: request.headers.authorization,
  }
}

/** The presented bearer credential, or undefined when no Bearer header arrived. Malformed-but-present counts as presented (empty). */
function parseBearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined
  const trimmed = header.trim()
  const match = /^Bearer[ \t]+(\S+)$/i.exec(trimmed)
  if (match) return match[1]
  return /^Bearer[ \t]*$/i.test(trimmed) ? "" : undefined
}

/** Management calls from our own backend carry the per-boot internal secret; nothing else may manage tokens. */
function internalAuthorized(raw: IncomingMessage, secret: string): boolean {
  if (!secret) return false
  const presented = Buffer.from(raw.headers["x-surfsense-internal-secret"]?.toString() ?? "")
  const expected = Buffer.from(secret)
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) throw new Error("body too large")
    chunks.push(chunk as Buffer)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
    return typeof value === "object" && value !== null ? value : {}
  } catch {
    return {}
  }
}

function end(response: ServerResponse, status: number, headers: Record<string, string> = {}, body?: unknown) {
  if (body !== undefined) headers["Content-Type"] = "application/json"
  response.writeHead(status, { "Cache-Control": "no-store", ...headers })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

export function startAccess(options: AccessOptions): Promise<Server> {
  const key = sessionKey(options.secret)
  const guesses = new GuessLimit()
  // Bearer guesses have their own limiter: a token spray must never lock the
  // password sign-in of the same client (and vice versa).
  const tokenGuesses = new GuessLimit()
  // Scrypt is deliberately expensive; cap bearer verifies in flight so a burst
  // of valid tokens queues instead of false-failing or melting the CPU. The
  // queue itself is bounded (overload sheds as 401) and entries whose client
  // went away are dropped instead of burning a slot.
  const TOKEN_VERIFY_CONCURRENCY = 2
  const TOKEN_VERIFY_QUEUE = 8
  let tokenVerifyActive = 0
  type TokenWaiter = { grant: () => void }
  const tokenVerifyWaiters: TokenWaiter[] = []
  function acquireTokenSlot(raw: IncomingMessage, response: ServerResponse): Promise<boolean> {
    // Disconnect is a RESPONSE lifecycle event: the request's close fires once
    // its body is consumed, long before the client decides to go away.
    if (response.writableEnded || raw.destroyed) return Promise.resolve(false)
    if (tokenVerifyActive < TOKEN_VERIFY_CONCURRENCY) {
      tokenVerifyActive++
      return Promise.resolve(true)
    }
    if (tokenVerifyWaiters.length >= TOKEN_VERIFY_QUEUE) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const cleanup = () => response.off("close", onClose)
      const waiter: TokenWaiter = {
        grant: () => {
          cleanup()
          resolve(true) // slot handed over by the releaser: active count unchanged
        },
      }
      const onClose = () => {
        const index = tokenVerifyWaiters.indexOf(waiter)
        if (index >= 0) {
          tokenVerifyWaiters.splice(index, 1)
          cleanup()
          options.onTokenSlotAborted?.()
          resolve(false)
        }
      }
      tokenVerifyWaiters.push(waiter)
      response.once("close", onClose)
      options.onTokenSlotQueued?.()
    })
  }
  function releaseTokenSlot(): void {
    const next = tokenVerifyWaiters.shift()
    if (next) next.grant()
    else tokenVerifyActive--
  }
  const allowedHosts = options.allowedHosts
    .split(",")
    .map((host) => hostName(host))
    .filter(Boolean)
  // Set once listening (publishInternalAccess); empty until then, so management stays shut.
  let internalSecret = ""

  const signedIn = (request: Request) => {
    const record = readPassword(options.dataDir)
    return record !== null && valid(key, request.token, record.version, Date.now())
  }

  // A presented Bearer token is judged here alone: the session cookie neither
  // helps nor hurts, and the token store is touched only on this path, so its
  // failure can never take the password sign-in down with it.
  async function agentGate(raw: IncomingMessage, response: ServerResponse, request: Request, presented: string) {
    const uri = raw.headers["x-forwarded-uri"]?.toString() ?? "/"
    const path = routedPath(uri)
    // A path we cannot canonicalize, and every internal worker route, never pass.
    if (path === null || /^\/api\/internal(\/|$)/.test(path)) return end(response, 403)
    const fromHost = isHostRequest(request.host, request.client, options.gateway())
    if (!fromHost && !allowedHost(request.host, allowedHosts)) return end(response, 403)
    // The original method is the whole point of the allowlist match: without a
    // well-formed X-Forwarded-Method there is nothing safe to match (the /verify
    // subrequest's own method would misread the original request).
    const method = raw.headers["x-forwarded-method"]?.toString() ?? ""
    if (!/^[A-Z]+$/.test(method)) return end(response, 403)
    if (tokenGuesses.waitSeconds(request.guesser, Date.now()) > 0) return end(response, 401)
    if (!(await acquireTokenSlot(raw, response))) {
      return response.writableEnded ? undefined : end(response, 401)
    }
    let validToken: boolean
    try {
      // Re-check after any queue wait: failures recorded meanwhile must shed
      // this request before it burns a scrypt.
      if (tokenGuesses.waitSeconds(request.guesser, Date.now()) > 0) return end(response, 401)
      validToken = await (options.agentTokenVerifier ?? verifyAgentToken)(
        options.dataDir,
        presented,
        Date.now(),
      )
    } catch (error) {
      if (error instanceof TokenStoreUnavailable) return end(response, 503)
      throw error
    } finally {
      releaseTokenSlot()
    }
    // Only completed failures count, so concurrent valid tokens never lock each other out.
    if (!validToken) {
      tokenGuesses.failed(request.guesser, Date.now())
      return end(response, 401)
    }
    tokenGuesses.succeeded(request.guesser)
    return end(response, agentRouteAllowed(method, uri) ? 200 : 403)
  }

  async function signIn(raw: IncomingMessage, response: ServerResponse, request: Request) {
    const record = readPassword(options.dataDir)
    if (record === null) return end(response, 409)
    const now = Date.now()
    const wait = guesses.waitSeconds(request.guesser, now)
    if (wait > 0) return end(response, 429, { "Retry-After": String(wait) })
    // Counted before the hash, or guesses sent at once all pass the check above.
    guesses.failed(request.guesser, now)
    const { password } = await readJson(raw)
    if (typeof password !== "string" || !(await checkPassword(record, password))) return end(response, 401) // pragma: allowlist secret
    guesses.succeeded(request.guesser)
    end(response, 204, { "Set-Cookie": cookieHeader(issue(key, record.version, now), request.secure) })
  }

  // One change at a time, each reading the record afresh: otherwise two first
  // setups both find none, and a change can overwrite one made during its hash.
  let changing: Promise<unknown> = Promise.resolve()

  async function changePassword(raw: IncomingMessage, response: ServerResponse, request: Request) {
    const body = await readJson(raw)
    const turn = changing.then(() => changeInTurn(body, response, request))
    changing = turn.catch(() => {})
    return turn
  }

  async function changeInTurn(body: Record<string, unknown>, response: ServerResponse, request: Request) {
    const record = readPassword(options.dataDir)
    // SURFSENSE_PASSWORD would set it back at the next start.
    if (record?.source === "setup") return end(response, 409)
    // Changing it needs the current one. The first is whoever opens SurfSense
    // first, as Immich and Open WebUI have it; one reachable from the internet
    // presets SURFSENSE_PASSWORD instead.
    if (record !== null) {
      const now = Date.now()
      const wait = guesses.waitSeconds(request.guesser, now)
      if (wait > 0) return end(response, 429, { "Retry-After": String(wait) })
      guesses.failed(request.guesser, now)
      const current = typeof body.current === "string" ? body.current : ""
      if (!signedIn(request) || !(await checkPassword(record, current))) return end(response, 403)
      guesses.succeeded(request.guesser)
    }
    const password = body.password
    if (typeof password !== "string" || password.length < MIN_LENGTH) return end(response, 422) // pragma: allowlist secret
    const changed = await setPassword(options.dataDir, password)
    end(response, 204, { "Set-Cookie": cookieHeader(issue(key, changed.version, Date.now()), request.secure) })
  }

  const server = createServer(async (raw, response) => {
    const request = describe(raw, options.clientIpHeader)
    const url = new URL(raw.url ?? "/", "http://access")
    try {
      if (url.pathname === "/verify") {
        if (!csrfAllowed(raw.headers["x-forwarded-method"]?.toString() ?? "", raw.headers.origin, raw.headers["sec-fetch-site"]?.toString(), raw.headers["x-forwarded-proto"]?.toString(), raw.headers["x-forwarded-host"]?.toString())) return end(response, 403)
        const bearer = parseBearer(request.authorization)
        if (bearer !== undefined && !options.signInOff) {
          return await agentGate(raw, response, request, bearer)
        }
        const verdict = verify({
          uri: raw.headers["x-forwarded-uri"]?.toString() ?? "/",
          host: request.host,
          client: request.client,
          gateway: options.gateway(),
          allowedHosts,
          signedIn: signedIn(request),
          signInOff: options.signInOff,
        })
        if (verdict !== 403) return end(response, verdict)
        // Caddy hands this answer to the browser as it is.
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
        return response.end("SurfSense does not answer on this address. Add it to SURFSENSE_ALLOWED_HOSTS.\n")
      }
      if (url.pathname.startsWith("/access/") && !csrfAllowed(raw.method ?? "", raw.headers.origin, raw.headers["sec-fetch-site"]?.toString(), raw.headers["x-forwarded-proto"]?.toString() ?? (request.secure ? "https" : "http"), request.host)) return end(response, 403)
      if (url.pathname === "/access/state" && raw.method === "GET") {
        const record = readPassword(options.dataDir)
        const inside = signedIn(request)
        // The app asks this each time it opens: the session starts over from now.
        // Only the app's own page: a sibling subdomain can send the cookie too.
        const site = raw.headers["sec-fetch-site"]?.toString()
        const ours = site === undefined || site === "same-origin" || site === "none"
        const renewed: Record<string, string> =
          inside && ours && record !== null
            ? { "Set-Cookie": cookieHeader(issue(key, record.version, Date.now()), request.secure) }
            : {}
        return end(response, 200, renewed, {
          password: record !== null,
          signedIn: inside,
          host: isHostRequest(request.host, request.client, options.gateway()),
          // Who may change it: "setup" means only the server's setup.
          source: record?.source ?? null,
          signInOff: options.signInOff,
        })
      }
      // Token management: only the backend, carrying the per-boot internal secret.
      // Checked before the sign-in-shaped guards below; a bearer token or a
      // session cookie earns nothing here.
      if (url.pathname === "/access/agent-tokens" || url.pathname.startsWith("/access/agent-tokens/")) {
        // On a public (sign-in-off) instance this management surface does not exist:
        // anyone could otherwise mint tokens and burn scrypt/store space for free.
        if (options.signInOff) return end(response, 404)
        if (!internalAuthorized(raw, internalSecret)) return end(response, 401)
        try {
          if (url.pathname === "/access/agent-tokens" && raw.method === "GET") {
            return end(response, 200, {}, { tokens: listAgentTokens(options.dataDir) })
          }
          if (url.pathname === "/access/agent-tokens" && raw.method === "POST") {
            const body = await readJson(raw)
            const label = typeof body.label === "string" ? body.label.slice(0, 80) : ""
            const days = body.expiresInDays
            if (
              days !== null &&
              days !== undefined &&
              (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650)
            ) {
              return end(response, 422)
            }
            const expiresAt =
              typeof days === "number" ? new Date(Date.now() + days * 86400000).toISOString() : null
            const created = await createAgentToken(options.dataDir, { label, expiresAt })
            return end(response, 201, {}, { token: created.token, ...created.meta })
          }
          const id = url.pathname.slice("/access/agent-tokens/".length)
          if (raw.method === "DELETE" && /^[0-9a-f]{16}$/.test(id)) {
            return (await revokeAgentToken(options.dataDir, id)) ? end(response, 204) : end(response, 404)
          }
          return end(response, 405)
        } catch (error) {
          if (error instanceof TokenStoreUnavailable) return end(response, 503)
          throw error
        }
      }
      if (raw.method !== "POST") return end(response, 405)
      const fromHost = isHostRequest(request.host, request.client, options.gateway())
      if (!fromHost && !allowedHost(request.host, allowedHosts)) return end(response, 403)
      if (url.pathname === "/access/sign-in") return await signIn(raw, response, request)
      if (url.pathname === "/access/sign-out") {
        return end(response, 204, { "Set-Cookie": clearedCookieHeader(request.secure) })
      }
      if (url.pathname === "/access/password") return await changePassword(raw, response, request)
      end(response, 404)
    } catch (error) {
      console.error(`[access] ${String(error)}`)
      if (!response.headersSent) end(response, 400)
    }
  })

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      try {
        const port = (server.address() as AddressInfo).port
        internalSecret = publishInternalAccess(options.dataDir, port).secret
      } catch (error) {
        console.error(`[access] agent token management unavailable: ${String(error)}`)
      }
      resolve(server)
    })
  })
}
