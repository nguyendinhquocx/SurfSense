import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { App } from "./app"
import { guestApi, readStream, readToken } from "./api"

vi.mock("../features/file-viewers/pdf-viewer", () => ({
  PdfViewer: () => <div>PDF</div>,
}))
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  })
const share = {
  name: "Shared",
  password_required: false,
  unlocked: true,
  allow_download: false,
}
// The markdown chunk is lazy and slow to transform the first time.
beforeAll(async () => {
  await import("./answer")
}, 60_000)
beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, "", "/s#secret")
  vi.restoreAllMocks()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("guest link", () => {
  it("renders read links without fetching conversations and opens markdown through view", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith("/share"))
        return json({ ...share, kind: "read", modes: [] })
      if (path.endsWith("/sources"))
        return json([
          { id: 3, title: "Read.md", mime_type: "text/markdown" },
          { id: 4, title: "Other.docx", mime_type: null },
        ])
      if (path.endsWith("/documents/3/view"))
        return new Response("# Readable document")
      return json({}, 404)
    })
    vi.stubGlobal("fetch", fetcher)
    render(<App />)
    fireEvent.click(await screen.findByRole("button", { name: "Read.md" }))
    expect(await screen.findByText("Readable document")).toBeTruthy()
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(
      fetcher.mock.calls.some(([path]) => String(path).endsWith("/turns"))
    ).toBe(false)
    expect(
      screen.getByText(/not available to view|không xem trực tiếp/i)
    ).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: /download|tải xuống/i })
    ).toBeNull()
  }, 30_000)
  it("removes fragment and retains token in session only", () => {
    expect(readToken()).toBe("secret")
    expect(location.hash).toBe("")
    expect(sessionStorage.getItem("guest-token")).toBe("secret")
  })
  it("sends token only as header", async () => {
    const fetcher = vi.fn().mockResolvedValue(json(share))
    vi.stubGlobal("fetch", fetcher)
    await guestApi("secret").share()
    expect(fetcher.mock.calls[0][0]).toBe("/api/guest/share")
    expect(
      (fetcher.mock.calls[0][1].headers as Headers).get("X-Share-Token")
    ).toBe("secret")
  })
  it("sends a conversation only when continuing one", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", fetcher)
    const api = guestApi("secret")
    await api.ask("First", new AbortController().signal)
    await api.ask("Next", new AbortController().signal, "conversation_1")
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ text: "First" })
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      text: "Next",
      conversation: "conversation_1",
    })
  })
  it("parses SSE frames across chunks", async () => {
    const bytes = new TextEncoder().encode(
      'data: {"type":"delta","text":"ok"}\n\ndata: [DONE]\n\n'
    )
    const response = new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(bytes.slice(0, 11))
          c.enqueue(bytes.slice(11))
          c.close()
        },
      })
    )
    const frames: unknown[] = []
    await readStream(response, (f) => frames.push(f))
    expect(frames).toEqual([{ type: "delta", text: "ok" }])
  })
  it("shows invite when there is no token", () => {
    history.replaceState(null, "", "/")
    render(<App />)
    expect(screen.getByRole("heading").textContent).toMatch(
      /invitation|link mời/i
    )
  })
  it("shows unavailable for revoked link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ code: "link_unavailable" }, 404))
    )
    render(<App />)
    expect((await screen.findByRole("heading")).textContent).toMatch(
      /no longer|không còn/i
    )
  })
  it("prompts for password and reports wrong password", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((path: string) =>
          Promise.resolve(
            path.endsWith("/share")
              ? json({ ...share, password_required: true, unlocked: false })
              : json({ code: "wrong_password" }, 401)
          )
        )
    )
    render(<App />)
    const input = await screen.findByLabelText(/password|mật khẩu/i)
    fireEvent.change(input, { target: { value: "wrong" } })
    fireEvent.submit(input.closest("form")!)
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /incorrect|không đúng/i
    )
  })
  it.each(["busy", "quota_exhausted", "model_unavailable"])(
    "preserves question after %s",
    async (code) => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockImplementation((path: string, init?: RequestInit) =>
            Promise.resolve(
              path.endsWith("/share")
                ? json(share)
                : path.endsWith("/sources")
                  ? json([])
                  : init?.method === "POST"
                    ? json({ code }, code === "model_unavailable" ? 503 : 429)
                    : json([])
            )
          )
      )
      render(<App />)
      const input = await screen.findByRole("textbox")
      fireEvent.change(input, { target: { value: "Question" } })
      fireEvent.submit(input.closest("form")!)
      await screen.findByRole("alert")
      expect((input as HTMLTextAreaElement).value).toBe("Question")
      expect(screen.getByText(/no sources|chưa có nguồn/i)).toBeTruthy()
    }
  )
  it("switches between conversations and starts an empty one", async () => {
    const turns = [
      {
        id: 1,
        conversation: "first_123",
        question: "First question",
        answer: "First answer",
        citations: [],
        ending: null,
        created_at: "2026-01-01",
      },
      {
        id: 2,
        conversation: "second_12",
        question: "Second question",
        answer: "Second answer",
        citations: [],
        ending: null,
        created_at: "2026-01-02",
      },
    ]
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((path: string) =>
          Promise.resolve(
            path.endsWith("/share")
              ? json(share)
              : path.endsWith("/sources")
                ? json([])
                : json(turns)
          )
        )
    )
    render(<App />)
    expect(await screen.findByText("Second answer")).toBeTruthy()
    expect(screen.queryByText("First answer")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "First question" }))
    expect(screen.getByText("First answer")).toBeTruthy()
    expect(screen.queryByText("Second answer")).toBeNull()
    fireEvent.click(
      screen.getByRole("button", {
        name: /new conversation|cuộc trò chuyện mới/i,
      })
    )
    expect(screen.queryByText("First answer")).toBeNull()
  })
  it("renders markdown without third-party images or links", async () => {
    const turn = {
      id: 1,
      conversation: "first_123",
      question: "Question",
      answer:
        "## Heading\n\n**Bold** and [outside](https://example.com) ![remote](https://example.com/image.png)",
      citations: [],
      ending: null,
      created_at: "now",
    }
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((path: string) =>
          Promise.resolve(
            path.endsWith("/share")
              ? json(share)
              : path.endsWith("/sources")
                ? json([])
                : json([turn])
          )
        )
    )
    render(<App />)
    expect(await screen.findByRole("heading", { name: "Heading" })).toBeTruthy()
    expect(screen.getByText("Bold").getAttribute("data-streamdown")).toBe(
      "strong"
    )
    expect(screen.queryByRole("link", { name: "outside" })).toBeNull()
    expect(screen.queryByRole("img", { name: "remote" })).toBeNull()
  })
  it("streams answer and opens citation", async () => {
    const citation = {
      source_id: 1,
      chunk_id: 7,
      document_id: 1,
      start_line: null,
      end_line: null,
      title: "Source",
    }
    const frames =
      [
        { type: "accepted", turn_id: 2, created_at: "now" },
        { type: "citations", items: [citation] },
        { type: "delta", text: "Answer [citation:7]" },
        { type: "completed", text: "Answer [citation:7]" },
      ]
        .map((x) => `data: ${JSON.stringify(x)}\n\n`)
        .join("") + "data: [DONE]\n\n"
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((path: string, init?: RequestInit) =>
        Promise.resolve(
          path.endsWith("/share")
            ? json(share)
            : path.endsWith("/sources")
              ? json([])
              : path.includes("/citations/")
                ? json({
                    id: 1,
                    title: "Source",
                    chunks: [{ id: 7, content: "Passage" }],
                  })
                : init?.method === "POST"
                  ? new Response(frames)
                  : json([])
        )
      )
    )
    render(<App />)
    const input = await screen.findByRole("textbox")
    fireEvent.change(input, { target: { value: "Question" } })
    fireEvent.submit(input.closest("form")!)
    await waitFor(() => expect(screen.getByText("Answer")).toBeTruthy())
    fireEvent.click(
      screen.getByRole("button", {
        name: /cited chunk 1|trích dẫn.*1/i,
      })
    )
    expect(await screen.findByText("Passage")).toBeTruthy()
  })
})
