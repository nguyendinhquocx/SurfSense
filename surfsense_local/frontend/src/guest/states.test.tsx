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

vi.mock("../features/file-viewers/pdf-viewer", () => ({
  PdfViewer: () => <div>PDF viewer</div>,
}))
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
const source = { id: 1, title: "Guide.pdf", mime_type: "application/pdf" }
const citation = {
  source_id: 1,
  chunk_id: 2,
  document_id: 1,
  title: "Guide.pdf",
  start_line: 1,
  end_line: 2,
}
const turn = {
  id: 1,
  question: "Question",
  answer: "Answer [citation:2]",
  citations: [citation],
  ending: null,
  created_at: "now",
}
function mockApi(
  allow: boolean,
  onPost?: () => Response | Promise<Response>,
  hidden = false
) {
  return vi.fn().mockImplementation((path: string, init?: RequestInit) => {
    if (path.endsWith("/share"))
      return Promise.resolve(
        json({
          name: "Shared",
          password_required: false,
          unlocked: true,
          allow_download: allow,
          hide_sources: hidden,
        })
      )
    if (path.endsWith("/sources")) return Promise.resolve(json([source]))
    if (path.includes("/citations/"))
      return Promise.resolve(
        json({
          id: 1,
          title: "Guide.pdf",
          chunks: [{ id: 2, content: "Passage" }],
        })
      )
    if (path.endsWith("/original")) return Promise.resolve(new Response("pdf"))
    if (init?.method === "POST")
      return Promise.resolve(onPost?.() ?? new Response("data: [DONE]\n\n"))
    return Promise.resolve(json([turn]))
  })
}
// The markdown chunk is lazy and slow to transform the first time.
beforeAll(async () => {
  await import("./answer")
}, 60_000)
beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, "", "/s#test")
  vi.restoreAllMocks()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
describe("guest states and controls", () => {
  it("shows loading while share is pending", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {}))
    )
    render(<App />)
    expect(screen.getByRole("status").textContent).toMatch(/loading|đang tải/i)
  })
  it("shows answering while stream remains open", async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(
            'data: {"type":"accepted","turn_id":2,"created_at":"now"}\n\n'
          )
        )
      },
    })
    vi.stubGlobal(
      "fetch",
      mockApi(true, () => new Response(stream))
    )
    render(<App />)
    const input = await screen.findByRole("textbox")
    fireEvent.change(input, { target: { value: "Hello" } })
    fireEvent.submit(input.closest("form")!)
    expect((await screen.findByRole("status")).textContent).toMatch(
      /answering|đang trả lời/i
    )
  })
  it("restores the question when the stream fails after it was accepted", async () => {
    const frames =
      'data: {"type":"accepted","turn_id":2,"created_at":"now"}' +
      "\n" +
      "\n" +
      'data: {"type":"error","code":"model_unavailable"}' +
      "\n" +
      "\n"
    vi.stubGlobal(
      "fetch",
      mockApi(false, () => new Response(frames))
    )
    render(<App />)
    const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "Hello" } })
    fireEvent.submit(input.closest("form")!)
    await screen.findByRole("alert")
    expect(input.value).toBe("Hello")
    expect(screen.queryByText("Hello", { selector: "p" })).toBeNull()
  })
  it("sends by clicking the button", async () => {
    const fetcher = mockApi(false)
    vi.stubGlobal("fetch", fetcher)
    render(<App />)
    const input = await screen.findByRole("textbox")
    fireEvent.change(input, { target: { value: "Hello" } })
    fireEvent.click(screen.getByRole("button", { name: /^(send|gửi)$/i }))
    await waitFor(() =>
      expect(
        fetcher.mock.calls.filter(([, init]) => init?.method === "POST")
      ).toHaveLength(1)
    )
  })
  it.each([true, false])(
    "only exposes download and PDF when allowed=%s",
    async (allowed) => {
      vi.stubGlobal("fetch", mockApi(allowed))
      render(<App />)
      await screen.findByRole("textbox")
      expect(
        screen.queryByRole("button", { name: /download|tải xuống/i }) !== null
      ).toBe(allowed)
      const view = screen.queryByRole("button", { name: /view pdf|xem pdf/i })
      expect(view !== null).toBe(allowed)
      if (view) {
        fireEvent.click(view)
        expect(await screen.findByText("PDF viewer")).toBeTruthy()
      }
    }
  )
  it.each(["scrim", "escape", "back"])(
    "closes the mobile drawer with %s",
    async (method) => {
      vi.stubGlobal("innerWidth", 375)
      vi.stubGlobal("fetch", mockApi(false))
      render(<App />)
      const toggle = await screen.findByRole("button", {
        name: /sources \(1\)|nguồn \(1\)/i,
      })
      fireEvent.click(toggle)
      expect(toggle.getAttribute("aria-expanded")).toBe("true")
      if (method === "scrim")
        fireEvent.click(
          screen.getAllByRole("button", { name: /^(close|đóng)$/i })[0]
        )
      if (method === "escape") fireEvent.keyDown(window, { key: "Escape" })
      if (method === "back") history.back()
      await waitFor(() =>
        expect(toggle.getAttribute("aria-expanded")).toBe("false")
      )
    }
  )
  it("moves typing focus to the composer without focusing it on load", async () => {
    vi.stubGlobal("fetch", mockApi(false))
    render(<App />)
    const input = await screen.findByRole("textbox")
    expect(document.activeElement).not.toBe(input)
    fireEvent.keyDown(document.body, { key: "a" })
    expect(document.activeElement).toBe(input)
  })
  it("closes the mobile drawer when a conversation is picked", async () => {
    vi.stubGlobal("innerWidth", 375)
    vi.stubGlobal("fetch", mockApi(false))
    render(<App />)
    const toggle = await screen.findByRole("button", {
      name: /sources \(1\)|nguồn \(1\)/i,
    })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole("button", { name: "Question" }))
    await waitFor(() =>
      expect(toggle.getAttribute("aria-expanded")).toBe("false")
    )
  })
  it("keeps typing in the composer while a passage is open beside it", async () => {
    vi.stubGlobal("fetch", mockApi(false))
    render(<App />)
    const chip = await screen.findByRole("button", {
      name: /cited chunk 1|trích dẫn.*1/i,
    })
    fireEvent.click(chip)
    await screen.findByText("Passage")
    fireEvent.keyDown(document.activeElement!, { key: "a" })
    expect(document.activeElement).toBe(screen.getByRole("textbox"))
  })
  it("submits Enter but not Shift+Enter", async () => {
    const fetcher = mockApi(false)
    vi.stubGlobal("fetch", fetcher)
    render(<App />)
    const input = await screen.findByRole("textbox")
    fireEvent.change(input, { target: { value: "Hello" } })
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true })
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(0)
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() =>
      expect(
        fetcher.mock.calls.filter(([, init]) => init?.method === "POST")
      ).toHaveLength(1)
    )
  })
  it("restores focus to citation trigger on close", async () => {
    vi.stubGlobal("fetch", mockApi(false))
    render(<App />)
    const trigger = await screen.findByRole("button", {
      name: /cited chunk 1|trích dẫn.*1/i,
    })
    trigger.focus()
    fireEvent.click(trigger)
    await screen.findByText("Passage")
    fireEvent.click(
      screen.getByRole("button", { name: /close citation|đóng trích dẫn/i })
    )
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})

describe("a link that hides its sources", () => {
  it("lists no sources and opens a passage without a file name", async () => {
    vi.stubGlobal("fetch", mockApi(false, undefined, true))
    render(<App />)

    const cited = await screen.findByRole("button", {
      name: /cited chunk 1|trích dẫn.*1/i,
    })
    expect(screen.queryByRole("heading", { name: /sources|nguồn/i })).toBeNull()
    expect(screen.queryByText("Guide.pdf")).toBeNull()

    fireEvent.click(cited)

    await screen.findAllByText("Passage", undefined, { timeout: 5000 })
    expect(screen.queryByText("Guide.pdf")).toBeNull()
  })
})

describe("a link offering both ways of answering", () => {
  it("sends the one picked and says when it is looking further", async () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(
            'data: {"type":"accepted","turn_id":2,"created_at":"now"}\n\n' +
              'data: {"type":"progress","stage":"research"}\n\n'
          )
        )
      },
    })
    const base = mockApi(false, () => new Response(stream))
    const fetcher = vi.fn((path: string, init?: RequestInit) =>
      path.endsWith("/share")
        ? Promise.resolve(
            json({
              name: "Shared",
              password_required: false,
              unlocked: true,
              allow_download: false,
              hide_sources: false,
              modes: ["basic", "agentic"],
            })
          )
        : base(path, init)
    )
    vi.stubGlobal("fetch", fetcher)
    render(<App />)

    fireEvent.click(await screen.findByRole("button", { name: "Agentic" }))
    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Hello" } })
    fireEvent.submit(input.closest("form")!)

    expect(await screen.findByText(/looking into|đang tra cứu/i)).toBeTruthy()
    const sent = fetcher.mock.calls.find(([, init]) => init?.method === "POST")
    expect(JSON.parse(String(sent?.[1]?.body)).mode).toBe("agentic")
  })
})
