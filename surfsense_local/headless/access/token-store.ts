// Agent API tokens (Phase 2): scrypt-hashed on the volume, owned by this access
// service alone — the backend never stores token state, it only asks here over
// loopback with a per-boot internal secret (see server.ts management routes).
// Plaintext tokens are shown once at creation; only salt+hash persist.
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  length: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>

// Same OWASP scrypt floor as password-store.ts (N=2^17, r=8, p=1; 128 MiB, so maxmem allows it).
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
const LENGTH = 32

/** Store unreadable or corrupt or lost after first use: the caller fails closed (503). */
export class TokenStoreUnavailable extends Error {}

export type AgentTokenRecord = {
  id: string
  salt: string
  hash: string
  label: string
  createdAt: string
  expiresAt: string | null
  revoked: boolean
}

export type AgentTokenMeta = Omit<AgentTokenRecord, "salt" | "hash">

type Store = { tokens: AgentTokenRecord[] }

const storePath = (dataDir: string): string => join(dataDir, "agent-tokens.json")
const markerPath = (dataDir: string): string => join(dataDir, "agent-tokens.initialized")
const internalPath = (dataDir: string): string => join(dataDir, "agent-tokens-internal.json")

function isRecord(value: unknown): value is AgentTokenRecord {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  // Strict shape: an unparseable timestamp is corruption (503), never "no expiry"
  // (Date.parse of garbage is NaN, and NaN <= now would read as never-expiring).
  const timestamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v))
  return (
    typeof record.id === "string" &&
    /^[0-9a-f]{16}$/.test(record.id) &&
    typeof record.salt === "string" &&
    record.salt.length > 0 &&
    typeof record.hash === "string" &&
    record.hash.length > 0 &&
    typeof record.label === "string" &&
    timestamp(record.createdAt) &&
    (record.expiresAt === null || timestamp(record.expiresAt)) &&
    typeof record.revoked === "boolean"
  )
}

export function loadTokens(dataDir: string): Store {
  let raw: string
  try {
    raw = readFileSync(storePath(dataDir), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // Never created (first boot) is an empty store; created-then-lost fails closed.
      if (existsSync(markerPath(dataDir))) {
        throw new TokenStoreUnavailable("agent token store missing after initialization")
      }
      return { tokens: [] }
    }
    throw new TokenStoreUnavailable("agent token store unreadable")
  }
  try {
    const parsed = JSON.parse(raw) as { tokens?: unknown }
    if (!Array.isArray(parsed.tokens) || !parsed.tokens.every(isRecord)) {
      throw new Error("bad shape")
    }
    return { tokens: parsed.tokens }
  } catch {
    throw new TokenStoreUnavailable("agent token store corrupt")
  }
}

function saveTokens(dataDir: string, store: Store): void {
  // Marker first: a crash between marker and store leaves fail-closed, never silent-empty.
  if (!existsSync(markerPath(dataDir))) {
    writeFileSync(markerPath(dataDir), "", { mode: 0o600 })
  }
  const temporary = `${storePath(dataDir)}.tmp`
  writeFileSync(temporary, JSON.stringify(store), { mode: 0o600 })
  renameSync(temporary, storePath(dataDir))
}

// Create/revoke are load-modify-write turns; run them one at a time like password changes.
let turns: Promise<unknown> = Promise.resolve()
function serialized<T>(run: () => Promise<T>): Promise<T> {
  const turn = turns.then(run, run)
  turns = turn.catch(() => {})
  return turn
}

export async function createAgentToken(
  dataDir: string,
  options: { label: string; expiresAt: string | null },
): Promise<{ token: string; meta: AgentTokenMeta }> {
  return serialized(async () => {
    const store = loadTokens(dataDir)
    const id = randomBytes(8).toString("hex")
    const secret = randomBytes(32).toString("base64url")
    const salt = randomBytes(16)
    const hash = await scrypt(secret, salt, LENGTH, COST)
    const record: AgentTokenRecord = {
      id,
      salt: salt.toString("base64"),
      hash: hash.toString("base64"),
      label: options.label,
      createdAt: new Date().toISOString(),
      expiresAt: options.expiresAt,
      revoked: false,
    }
    store.tokens.push(record)
    saveTokens(dataDir, store)
    const { salt: _salt, hash: _hash, ...meta } = record
    return { token: `ssat_${id}.${secret}`, meta }
  })
}

export async function revokeAgentToken(dataDir: string, id: string): Promise<boolean> {
  return serialized(async () => {
    const store = loadTokens(dataDir)
    const record = store.tokens.find((candidate) => candidate.id === id)
    if (!record) return false
    record.revoked = true
    saveTokens(dataDir, store)
    return true
  })
}

export function listAgentTokens(dataDir: string): AgentTokenMeta[] {
  return loadTokens(dataDir).tokens.map(({ salt: _salt, hash: _hash, ...meta }) => meta)
}

const PRESENTED = /^ssat_([0-9a-f]{16})\.([A-Za-z0-9_-]+)$/

export async function verifyAgentToken(dataDir: string, presented: string, nowMs: number): Promise<boolean> {
  const match = PRESENTED.exec(presented)
  if (!match) return false
  const [, id, secret] = match
  const record = loadTokens(dataDir).tokens.find((candidate) => candidate.id === id)
  if (!record || record.revoked) return false
  if (record.expiresAt !== null && Date.parse(record.expiresAt) <= nowMs) return false
  const hash = await scrypt(secret, Buffer.from(record.salt, "base64"), LENGTH, COST)
  const expected = Buffer.from(record.hash, "base64")
  return hash.length === expected.length && timingSafeEqual(hash, expected)
}

/**
 * The backend's way to reach management: a fresh secret and this process's port,
 * rewritten every boot so yesterday's copy cannot call today's service.
 */
export function publishInternalAccess(dataDir: string, port: number): { secret: string; port: number } {
  const access = { secret: randomBytes(32).toString("hex"), port }
  const temporary = `${internalPath(dataDir)}.tmp`
  writeFileSync(temporary, JSON.stringify(access), { mode: 0o600 })
  renameSync(temporary, internalPath(dataDir))
  return access
}
