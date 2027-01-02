import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ComponentType,
  type ReactNode,
} from "react"
import {
  Streamdown,
  defaultComponents,
  type Components,
  type ExtraProps,
  type LinkSafetyConfig,
  type MermaidErrorComponentProps,
  type StreamdownTranslations,
} from "streamdown"
import type { DiagramPlugin } from "@streamdown/mermaid"

import { Button } from "@/components/ui/button"
import { ChevronDownIcon } from "@/components/ui/icons"
import { codeHighlighter } from "@/features/studio/viewers/code-highlighter"

import {
  createHeadingSlugger,
  formatFileSize,
  hasMermaidFence,
  MARKDOWN_VIEWER_MAX_BYTES,
  MARKDOWN_VIEWER_REHYPE_PLUGINS,
  stripMarkdownFrontmatter,
  DEFAULT_MARKDOWN_VIEWER_STRINGS,
  type MarkdownTocEntry,
  type MarkdownViewerStrings,
} from "./markdown-viewer-utils"

// The read-only Markdown viewer core. It knows nothing about either host
// app: no i18n catalog, no stores, no link dialog. The host passes its
// translated strings and a linkSafety config (ask-first popup); without one,
// Streamdown's built-in ask-first popup is used, so links still never open
// silently. The owner app wires this through MarkdownFileViewer; the guest
// page can import MarkdownViewer directly with its own strings.

export type MarkdownViewerProps = {
  /** Document address, fetched with credentials when load is absent. */
  url: string
  /** Fetches the bytes where a bare URL cannot, as when a header must go with it. */
  load?: (signal: AbortSignal) => Promise<Response>
  /** Known size, when the host has it; oversized files never fetch. */
  sizeBytes?: number | null
  /** Host translations, merged over the English defaults. */
  strings?: Partial<MarkdownViewerStrings>
  /** Ask-first link config; defaults to Streamdown's built-in popup. */
  linkSafety?: LinkSafetyConfig
  /** Labels for Streamdown's own controls (code copy, built-in link popup). */
  streamdownTranslations?: Partial<StreamdownTranslations>
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; content: string }
  | { kind: "error"; status: number | null }
  | { kind: "tooLarge"; sizeBytes: number }

// The diagram chunk loads only when a document actually has a mermaid fence,
// so documents without diagrams — and the PDF path — never pay for it.
let mermaidPluginPromise: Promise<DiagramPlugin> | null = null
function loadMermaidPlugin() {
  mermaidPluginPromise ??= import("@streamdown/mermaid").then((module) =>
    module.createMermaidPlugin({
      config: {
        securityLevel: "strict",
        startOnLoad: false,
        // Grey, as the rest of the page: the default theme is purple.
        theme: "neutral",
      },
    })
  )
  // A failed chunk load must not poison later mounts.
  mermaidPluginPromise.catch(() => {
    mermaidPluginPromise = null
  })
  return mermaidPluginPromise
}

type HeadingProps = ComponentPropsWithoutRef<"h1"> & ExtraProps

// Headings render bare (focusable, with scroll margin); their ids and the
// contents list are assigned from the rendered DOM after commit, so the
// list always names the headings that actually rendered, in order.
function createHeading(
  Default: ComponentType<
    ComponentPropsWithoutRef<"h1"> & {
      tabIndex?: number
      className?: string
      children?: ReactNode
    }
  >
) {
  return function MarkdownHeading({ children, className }: HeadingProps) {
    return (
      <Default
        tabIndex={-1}
        className={className ? `${className} scroll-mt-4` : "scroll-mt-4"}
      >
        {children}
      </Default>
    )
  }
}

function MarkdownImage({ alt }: ComponentPropsWithoutRef<"img"> & ExtraProps) {
  // Remote images never load from an untrusted document. The alt text stays
  // as readable text, carrying whatever the author meant the picture to say.
  if (!alt) return null
  return <span className="text-muted-foreground italic">{alt}</span>
}

function createMermaidErrorComponent(title: string) {
  return function MermaidError({ chart }: MermaidErrorComponentProps) {
    // A diagram that fails to parse shows its source, so the meaning locked
    // in the fence is never lost behind an error box.
    return (
      <div className="my-4">
        <p className="text-sm font-medium">{title}</p>
        <pre className="mt-2 [scrollbar-width:none] overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs leading-5 [&::-webkit-scrollbar]:hidden">
          {chart}
        </pre>
      </div>
    )
  }
}

export function MarkdownViewer({
  url,
  load,
  sizeBytes = null,
  strings: stringOverrides,
  linkSafety,
  streamdownTranslations,
}: MarkdownViewerProps) {
  const strings = useMemo(
    () =>
      stringOverrides
        ? { ...DEFAULT_MARKDOWN_VIEWER_STRINGS, ...stringOverrides }
        : DEFAULT_MARKDOWN_VIEWER_STRINGS,
    [stringOverrides]
  )
  // A finished load, tagged with the request it answers. The visible state
  // is derived below, so the effect never resets state synchronously.
  const [loaded, setLoaded] = useState<{
    request: number
    url: string
    load: MarkdownViewerProps["load"]
    result: LoadState
  } | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [mermaidPlugin, setMermaidPlugin] = useState<DiagramPlugin | null>(null)
  const [tocEntries, setTocEntries] = useState<MarkdownTocEntry[]>([])
  // The reader's open/closed choice belongs to one document; a new document
  // starts expanded again, derived here rather than reset in an effect.
  const [tocChoice, setTocChoice] = useState<{
    content: string
    open: boolean
  }>({
    content: "",
    open: true,
  })
  const rootRef = useRef<HTMLDivElement>(null)
  const tocListId = useId()

  const oversizedKnown =
    sizeBytes !== null && sizeBytes > MARKDOWN_VIEWER_MAX_BYTES

  useEffect(() => {
    if (oversizedKnown) return
    const controller = new AbortController()
    const request = retryKey
    const done = (result: LoadState) => {
      if (!controller.signal.aborted) {
        setLoaded({ request, url, load, result })
      }
    }
    void (async () => {
      const response = load
        ? await load(controller.signal)
        : await fetch(url, {
            credentials: "include",
            signal: controller.signal,
          })
      if (!response.ok) {
        done({ kind: "error", status: response.status })
        return
      }
      const declared = Number(response.headers.get("content-length"))
      if (declared > MARKDOWN_VIEWER_MAX_BYTES) {
        void response.body?.cancel().catch(() => {
          // Already closed; the size message stands either way.
        })
        done({ kind: "tooLarge", sizeBytes: declared })
        return
      }
      const text = await response.text()
      if (controller.signal.aborted) return
      const byteLength = new TextEncoder().encode(text).length
      if (byteLength > MARKDOWN_VIEWER_MAX_BYTES) {
        done({ kind: "tooLarge", sizeBytes: byteLength })
        return
      }
      done({ kind: "ready", content: stripMarkdownFrontmatter(text) })
    })().catch(() => {
      done({ kind: "error", status: null })
    })
    return () => controller.abort()
  }, [url, load, oversizedKnown, retryKey])

  const viewState: LoadState =
    loaded !== null &&
    loaded.request === retryKey &&
    loaded.url === url &&
    loaded.load === load
      ? loaded.result
      : oversizedKnown && sizeBytes !== null
        ? { kind: "tooLarge", sizeBytes }
        : { kind: "loading" }

  const content = viewState.kind === "ready" ? viewState.content : ""
  const toc = tocEntries
  const showToc = toc.length >= 4

  // Assign each rendered heading its slug id and read the contents list
  // back off the DOM. Runs before paint whenever the document (or the
  // arriving diagram plugin, which re-renders blocks) changes the headings.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (viewState.kind !== "ready" || !root) {
      setTocEntries([])
      return
    }
    const slugger = createHeadingSlugger()
    const entries: MarkdownTocEntry[] = []
    root.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((element) => {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim()
      if (!text) return
      const slug = slugger.slug(text)
      element.id = slug
      entries.push({
        level: Number(element.tagName.charAt(1)),
        text,
        slug,
      })
    })
    setTocEntries(entries)
  }, [content, mermaidPlugin, viewState.kind])

  const tocOpen = tocChoice.content === content ? tocChoice.open : true

  useEffect(() => {
    if (!content || !hasMermaidFence(content)) return
    let cancelled = false
    loadMermaidPlugin()
      .then((plugin) => {
        if (!cancelled) setMermaidPlugin(plugin)
      })
      .catch(() => {
        // The error component shows the diagram source instead.
      })
    return () => {
      cancelled = true
    }
  }, [content])

  const components = useMemo<Components>(() => {
    const heading = (level: 1 | 2 | 3 | 4 | 5 | 6) =>
      createHeading(defaultComponents[`h${level}`])
    return {
      h1: heading(1),
      h2: heading(2),
      h3: heading(3),
      h4: heading(4),
      h5: heading(5),
      h6: heading(6),
      img: MarkdownImage,
      // Wide tables scroll sideways inside their own container; the page
      // itself never stretches. No card chrome, no row rules — only the
      // header keeps a line underneath.
      table: ({ children }: ComponentPropsWithoutRef<"table"> & ExtraProps) => (
        <div
          data-streamdown="table-wrapper"
          className="my-4 [scrollbar-width:none] overflow-x-auto [&::-webkit-scrollbar]:hidden"
        >
          <table className="w-full border-collapse text-sm">{children}</table>
        </div>
      ),
      thead: ({ children }: ComponentPropsWithoutRef<"thead"> & ExtraProps) => (
        <thead className="border-b border-border">{children}</thead>
      ),
      tbody: ({ children }: ComponentPropsWithoutRef<"tbody"> & ExtraProps) => (
        <tbody>{children}</tbody>
      ),
      tr: ({ children }: ComponentPropsWithoutRef<"tr"> & ExtraProps) => (
        <tr>{children}</tr>
      ),
      th: ({
        children,
        align,
        style,
      }: ComponentPropsWithoutRef<"th"> & ExtraProps) => (
        <th
          align={align}
          style={style}
          className="px-3 py-2 text-left font-semibold whitespace-nowrap"
        >
          {children}
        </th>
      ),
      td: ({
        children,
        align,
        style,
      }: ComponentPropsWithoutRef<"td"> & ExtraProps) => (
        <td align={align} style={style} className="px-3 py-2 align-top">
          {children}
        </td>
      ),
    }
  }, [])

  const mermaidErrorComponent = useMemo(
    () => createMermaidErrorComponent(strings.mermaidErrorTitle),
    [strings.mermaidErrorTitle]
  )

  const plugins = useMemo(
    () => ({
      code: codeHighlighter,
      ...(mermaidPlugin ? { mermaid: mermaidPlugin } : {}),
    }),
    [mermaidPlugin]
  )

  const resolvedLinkSafety = useMemo<LinkSafetyConfig>(
    () => linkSafety ?? { enabled: true },
    [linkSafety]
  )

  const jumpToHeading = (slug: string) => {
    const root = rootRef.current
    if (!root) return
    const heading = Array.from(
      root.querySelectorAll("h1, h2, h3, h4, h5, h6")
    ).find((element) => element.id === slug)
    if (!heading) return
    if (typeof heading.scrollIntoView === "function") {
      try {
        heading.scrollIntoView({ behavior: "smooth", block: "start" })
      } catch {
        try {
          heading.scrollIntoView()
        } catch {
          // Nothing to scroll in (jsdom); focus below still applies.
        }
      }
    }
    if (heading instanceof HTMLElement) {
      heading.focus({ preventScroll: true })
    }
  }

  const tooLargeBytes =
    oversizedKnown && sizeBytes !== null
      ? sizeBytes
      : viewState.kind === "tooLarge"
        ? viewState.sizeBytes
        : null

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      {viewState.kind === "loading" && tooLargeBytes === null ? (
        <div
          className="flex h-full items-center justify-center p-6"
          role="status"
          aria-label={strings.loading}
        >
          <span
            aria-hidden
            className="size-6 animate-spin rounded-full border-2 border-muted border-t-foreground motion-reduce:animate-none"
          />
        </div>
      ) : viewState.kind === "error" ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm font-medium">{strings.errorTitle}</p>
          <p className="text-xs text-muted-foreground">
            {viewState.status !== null
              ? strings.loadError(viewState.status)
              : strings.unknownError}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setRetryKey((key) => key + 1)}
          >
            {strings.retry}
          </Button>
        </div>
      ) : tooLargeBytes !== null ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm font-medium">{strings.tooLargeTitle}</p>
          <p className="text-xs text-muted-foreground">
            {strings.tooLargeBody(formatFileSize(tooLargeBytes))}
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 [scrollbar-width:none] overflow-y-auto [&::-webkit-scrollbar]:hidden">
          <article className="mx-auto w-full max-w-3xl px-5 py-4 text-sm leading-7">
            {showToc ? (
              <div className="mb-6">
                <Button
                  variant="bare"
                  static
                  type="button"
                  aria-expanded={tocOpen}
                  aria-controls={tocListId}
                  aria-label={
                    tocOpen ? strings.hideContents : strings.showContents
                  }
                  onClick={() => setTocChoice({ content, open: !tocOpen })}
                  className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-medium hover:bg-muted"
                >
                  {strings.contents}
                  <ChevronDownIcon
                    aria-hidden
                    className={
                      tocOpen
                        ? "size-4 rotate-180 transition-transform motion-reduce:transition-none"
                        : "size-4 transition-transform motion-reduce:transition-none"
                    }
                  />
                </Button>
                {tocOpen ? (
                  <ul id={tocListId} className="mt-1 space-y-0.5">
                    {toc.map((entry) => (
                      <li key={entry.slug}>
                        <Button
                          variant="bare"
                          static
                          type="button"
                          onClick={() => jumpToHeading(entry.slug)}
                          className="flex w-full cursor-pointer items-center rounded-md py-1 pr-2 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                          style={{
                            paddingLeft:
                              entry.level <= 2
                                ? "0.5rem"
                                : entry.level === 3
                                  ? "1.25rem"
                                  : "2rem",
                          }}
                        >
                          <span className="truncate">{entry.text}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {content.trim() === "" ? (
              <p className="text-muted-foreground">{strings.empty}</p>
            ) : (
              <Streamdown
                mode="static"
                className="min-w-0"
                plugins={plugins}
                rehypePlugins={MARKDOWN_VIEWER_REHYPE_PLUGINS}
                components={components}
                linkSafety={resolvedLinkSafety}
                controls={{
                  code: true,
                  table: false,
                  mermaid: false,
                  image: false,
                }}
                mermaid={{ errorComponent: mermaidErrorComponent }}
                translations={streamdownTranslations}
              >
                {content}
              </Streamdown>
            )}
          </article>
        </div>
      )}
    </div>
  )
}
