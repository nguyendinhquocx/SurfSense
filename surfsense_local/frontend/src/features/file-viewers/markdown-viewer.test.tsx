import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { render } from "@/test-utils"

import { getFileViewer } from "./registry"
import { MarkdownViewer } from "./markdown-viewer"
import { MARKDOWN_VIEWER_MAX_BYTES } from "./markdown-viewer-utils"

// The real mermaid package needs layout APIs jsdom lacks; the fake plugin
// records how it was configured and renders (or fails) on cue.
const mermaidState = vi.hoisted(() => ({
  renderMode: "svg" as "svg" | "error",
  pluginConfigs: [] as { securityLevel?: string }[],
  sources: [] as string[],
}))

vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: (options?: { config?: { securityLevel?: string } }) => {
    mermaidState.pluginConfigs.push(options?.config ?? {})
    return {
      name: "mermaid",
      type: "diagram",
      language: "mermaid",
      getMermaid: () => ({
        initialize: () => {},
        render: async (_id: string, source: string) => {
          mermaidState.sources.push(source)
          if (mermaidState.renderMode === "error") {
            throw new Error("syntax error")
          }
          return {
            svg: '<svg data-testid="mermaid-svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
          }
        },
      }),
    }
  },
}))

// Streamdown defers diagram rendering until the block is seen; jsdom has no
// IntersectionObserver, so report every observed block as visible at once.
class FakeIntersectionObserver {
  callback: (entries: { isIntersecting: boolean; target: Element }[]) => void
  constructor(
    callback: (entries: { isIntersecting: boolean; target: Element }[]) => void
  ) {
    this.callback = callback
  }
  observe(target: Element) {
    this.callback([{ isIntersecting: true, target }])
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}

function stubFetch(markdown: string, status = 200) {
  const fetchMock = vi.fn(async () =>
    status === 200
      ? new Response(markdown, {
          status,
          headers: { "content-type": "text/markdown; charset=utf-8" },
        })
      : new Response("nope", { status })
  )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const DOC_URL = "https://example.test/doc.md"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  mermaidState.renderMode = "svg"
  mermaidState.sources.length = 0
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver)
})

describe("MarkdownViewer", () => {
  it("renders a GFM table inside its own horizontal scroll container", async () => {
    stubFetch("# Report\n\n| Name | Value |\n|---|---|\n| Alpha | 1 |\n")
    render(<MarkdownViewer url={DOC_URL} />)

    expect(await screen.findByText("Alpha")).toBeTruthy()
    const table = screen.getByRole("table")
    const wrapper = table.parentElement
    expect(wrapper?.className).toContain("overflow-x-auto")
    expect(wrapper?.getAttribute("data-streamdown")).toBe("table-wrapper")
    expect(screen.getByRole("columnheader", { name: "Value" })).toBeTruthy()
  })

  it("renders a fenced code block with its language", async () => {
    stubFetch("Before\n\n```ts\nconst answer = 42\n```\n\nAfter\n")
    render(<MarkdownViewer url={DOC_URL} />)

    await screen.findByText("After")
    const block = document.querySelector('[data-streamdown="code-block"]')
    expect(block).not.toBeNull()
    expect(block?.textContent).toContain("const answer = 42")
    expect(block?.textContent).toContain("ts")
  })

  it("renders a mermaid diagram through the strict plugin", async () => {
    stubFetch("```mermaid\ngraph TD\n  A-->B\n```\n")
    render(<MarkdownViewer url={DOC_URL} />)

    await waitFor(() =>
      expect(
        document.querySelector('[data-testid="mermaid-svg"]')
      ).not.toBeNull()
    )
    expect(mermaidState.sources.join("\n")).toContain("graph TD")
    expect(
      mermaidState.pluginConfigs.some(
        (config) => config.securityLevel === "strict"
      )
    ).toBe(true)
  })

  it("shows the mermaid source when the diagram cannot render", async () => {
    mermaidState.renderMode = "error"
    stubFetch("```mermaid\ngraph TD\n  A-->\n```\n")
    render(<MarkdownViewer url={DOC_URL} />)

    expect(
      await screen.findByText("Diagram could not be rendered")
    ).toBeTruthy()
    expect(document.body.textContent).toContain("A-->")
  })

  it("asks before opening a link, through the host link-safety config", async () => {
    stubFetch("See [the docs](https://example.com/start) for details.\n")
    const user = userEvent.setup()
    render(
      <MarkdownViewer
        url={DOC_URL}
        linkSafety={{
          enabled: true,
          renderModal: ({ isOpen, url, onClose }) =>
            isOpen ? (
              <div role="dialog" aria-label="Open link?">
                <span>{url}</span>
                <button type="button" onClick={onClose}>
                  Close dialog
                </button>
              </div>
            ) : null,
        }}
      />
    )

    await user.click(await screen.findByText("the docs"))
    expect(await screen.findByRole("dialog")).toBeTruthy()
    expect(document.body.textContent).toContain("https://example.com/start")
    await user.click(screen.getByRole("button", { name: "Close dialog" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("hides YAML frontmatter but keeps a later rule", async () => {
    stubFetch(
      "---\ntitle: Secret Title\nauthor: Hidden Author\n---\n# Visible\n\nBody.\n\n---\n\nAfter the rule.\n"
    )
    render(<MarkdownViewer url={DOC_URL} />)

    expect(await screen.findByText("Visible")).toBeTruthy()
    expect(screen.queryByText(/Secret Title/)).toBeNull()
    expect(screen.queryByText(/Hidden Author/)).toBeNull()
    expect(await screen.findByText("After the rule.")).toBeTruthy()
  })

  it("neutralises script, remote images and javascript: links", async () => {
    stubFetch(
      [
        "# Safe heading",
        "",
        '<script>alert("xss")</script>',
        "",
        '<img src="https://evil.example/a.png" alt="tracking pixel" onerror="alert(1)">',
        "",
        "![chart](https://evil.example/chart.png)",
        "",
        "[bad link](javascript:alert(1))",
        "",
        '<a href="javascript:alert(2)" onclick="alert(2)">bad html link</a>',
        "",
        "Normal paragraph.",
        "",
      ].join("\n")
    )
    render(<MarkdownViewer url={DOC_URL} />)

    expect(await screen.findByText("Normal paragraph.")).toBeTruthy()
    expect(document.querySelector("script")).toBeNull()
    expect(document.querySelectorAll("img")).toHaveLength(0)
    expect(document.querySelector("[onclick]")).toBeNull()
    const hrefs = Array.from(document.querySelectorAll("a")).map((anchor) =>
      anchor.getAttribute("href")
    )
    expect(
      hrefs.every((href) => !href?.toLowerCase().startsWith("javascript:"))
    ).toBe(true)
    expect(document.body.textContent).not.toContain("evil.example")
  })

  it("offers a collapsible contents list at four headings and jumps on click", async () => {
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      stubFetch(
        "# Alpha\n\n## Bravo\n\nText.\n\n## Charlie\n\n### Delta\n\n## Echo\n"
      )
      const user = userEvent.setup()
      render(<MarkdownViewer url={DOC_URL} />)

      const toggle = await screen.findByRole("button", {
        name: "Hide table of contents",
      })
      await user.click(screen.getByRole("button", { name: "Charlie" }))
      expect(scrollIntoView).toHaveBeenCalled()
      const charlie = document.getElementById("charlie")
      expect(charlie?.tagName).toBe("H2")

      await user.click(toggle)
      expect(
        await screen.findByRole("button", {
          name: "Show table of contents",
        })
      ).toBeTruthy()
      expect(screen.queryByRole("button", { name: "Charlie" })).toBeNull()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it("gives duplicate headings distinct ids the contents can target", async () => {
    stubFetch("## Notes\n\nfirst\n\n## Notes\n\nsecond\n")
    render(<MarkdownViewer url={DOC_URL} />)

    await screen.findByText("second")
    expect(document.getElementById("notes")?.textContent).toBe("Notes")
    expect(document.getElementById("notes-1")?.textContent).toBe("Notes")
  })

  it("shows no contents list below four headings", async () => {
    stubFetch("# One\n\n## Two\n\nText.\n")
    render(<MarkdownViewer url={DOC_URL} />)

    expect(await screen.findByText("Text.")).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: /table of contents/i })
    ).toBeNull()
  })

  it("refuses an oversized file by its known size, without fetching", async () => {
    const fetchMock = stubFetch("# Never fetched\n")
    render(
      <MarkdownViewer url={DOC_URL} sizeBytes={MARKDOWN_VIEWER_MAX_BYTES + 1} />
    )

    expect(await screen.findByText("File too large to preview")).toBeTruthy()
    expect(document.body.textContent).toMatch(/too large to show here/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("names the HTTP status on failure and recovers on retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 500 }))
      .mockResolvedValueOnce(new Response("# Recovered\n", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    const user = userEvent.setup()
    render(<MarkdownViewer url={DOC_URL} />)

    expect(
      await screen.findByText(
        "Server returned 500 while retrieving the document"
      )
    ).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Recovered")).toBeTruthy()
  })

  it("announces loading while the document is in flight", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {}))
    )
    render(<MarkdownViewer url={DOC_URL} />)

    expect(
      screen.getByRole("status", { name: "Loading document…" })
    ).toBeTruthy()
  })

  it("renders through the owner registry adapter with catalog strings", async () => {
    const Viewer = getFileViewer("text/markdown")
    expect(Viewer).not.toBeNull()
    if (!Viewer) return
    stubFetch("# Adapter heading\n\n## Bravo\n\n## Charlie\n\n## Delta\n")
    render(
      <Viewer
        url={DOC_URL}
        mimeType="text/markdown"
        sizeBytes={null}
        title="doc.md"
        actionsContainer={null}
      />
    )

    expect(
      await screen.findByRole("heading", { name: "Adapter heading" })
    ).toBeTruthy()
    expect(
      await screen.findByRole("button", {
        name: "Hide table of contents",
      })
    ).toBeTruthy()
  })
})
