// Slows password guessing: five failures from one client within a minute, and
// that client waits out the minute (ADR 0074). Held in memory; a restart forgets.
const LIMIT = 5
const WINDOW_MS = 60_000
// Behind a tunnel a stranger chooses how many addresses to fail from, so the
// table is bounded. Past the bound newcomers share one bucket instead of going
// unlimited; anyone already signed in is not affected.
const MAX_CLIENTS = 10_000
const SWEEP_EVERY_MS = 1_000
const OVERFLOW = "overflow"

export class GuessLimit {
  private failures = new Map<string, number[]>()
  private sweptAt = 0
  private readonly maxClients: number

  constructor(maxClients = MAX_CLIENTS) {
    this.maxClients = maxClients
  }

  /** How many clients are being remembered. */
  get size(): number {
    return this.failures.size
  }

  /** Seconds the client must wait before guessing again, or 0. */
  waitSeconds(client: string, now: number): number {
    const recent = this.recent(this.bucket(client, now), now)
    if (recent.length < LIMIT) return 0
    return Math.ceil((recent[0] + WINDOW_MS - now) / 1000)
  }

  failed(client: string, now: number): void {
    const bucket = this.bucket(client, now)
    this.failures.set(bucket, [...this.recent(bucket, now), now])
  }

  succeeded(client: string): void {
    this.failures.delete(client)
  }

  private bucket(client: string, now: number): string {
    if (this.failures.has(client) || this.failures.size < this.maxClients) return client
    this.sweep(now)
    return this.failures.size < this.maxClients ? client : OVERFLOW
  }

  private sweep(now: number): void {
    if (now - this.sweptAt < SWEEP_EVERY_MS) return
    this.sweptAt = now
    for (const [client, failed] of this.failures) {
      if (failed.every((at) => now - at >= WINDOW_MS)) this.failures.delete(client)
    }
  }

  private recent(client: string, now: number): number[] {
    return (this.failures.get(client) ?? []).filter((at) => now - at < WINDOW_MS)
  }
}
