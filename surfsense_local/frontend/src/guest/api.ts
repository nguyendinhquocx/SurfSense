import type { DocumentByChunk } from "@/features/sources/api"

export type Source = { id: number; title: string; mime_type: string | null }
export type Citation = {
  source_id: number
  chunk_id: number
  document_id: number
  start_line: number | null
  end_line: number | null
  title: string
}
export type Turn = {
  id: number
  question: string
  answer: string
  citations: Citation[]
  ending: null | "error" | "stopped"
  created_at: string
  conversation: string
}
export type Share = {
  kind?: "ask" | "read" | ""
  name: string
  password_required: boolean
  unlocked: boolean
  allow_download: boolean
  hide_sources: boolean
  modes: AnswerMode[]
}
export type AnswerMode = "basic" | "agentic"
export type Passage = DocumentByChunk

export class GuestError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

export function readToken(): string | null {
  const token = location.hash.slice(1)
  if (token) {
    sessionStorage.setItem("guest-token", token)
    history.replaceState(null, "", location.pathname + location.search)
    return token
  }
  // Only a reload of the share page: the bare domain asks for a link.
  return location.pathname === "/s"
    ? sessionStorage.getItem("guest-token")
    : null
}

export function guestApi(token: string) {
  async function request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set("X-Share-Token", token)
    const response = await fetch(`/api/guest${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
    })
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        code?: string
      }
      throw new GuestError(body.code ?? "unknown")
    }
    return response
  }
  return {
    share: async () => (await request("/share")).json() as Promise<Share>,
    unlock: async (password: string) => {
      await request("/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      })
    },
    sources: async () =>
      (await request("/sources")).json() as Promise<Source[]>,
    turns: async () => (await request("/turns")).json() as Promise<Turn[]>,
    passage: async (turn: number, chunk: number, signal: AbortSignal) =>
      (
        await request(`/turns/${turn}/citations/${chunk}`, { signal })
      ).json() as Promise<Passage>,
    view: (id: number, signal: AbortSignal) =>
      request(`/documents/${id}/view`, { signal }),
    file: (id: number, signal: AbortSignal) =>
      request(`/documents/${id}/original`, { signal }),
    ask: (
      text: string,
      signal: AbortSignal,
      conversation?: string,
      mode?: AnswerMode
    ) =>
      request("/turns", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        // Left out, each takes the server's own default.
        body: JSON.stringify({ text, conversation, mode }),
      }),
  }
}

export async function readStream(
  response: Response,
  onFrame: (frame: Record<string, unknown>) => void
) {
  if (!response.body) throw new GuestError("model_unavailable")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let doneFrame = false
  while (true) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n")
    let boundary: number
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      if (data === "[DONE]") doneFrame = true
      else if (data) onFrame(JSON.parse(data) as Record<string, unknown>)
    }
    if (done) break
  }
  if (!doneFrame) throw new GuestError("model_unavailable")
}
