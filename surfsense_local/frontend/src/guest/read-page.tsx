import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { DownloadIcon } from "@/components/ui/icons"
import type { MarkdownViewerStrings } from "@/features/file-viewers/markdown-viewer-utils"
import { intl } from "./intl"
import { t } from "./messages"
import { type guestApi, type Share, type Source } from "./api"

const MarkdownViewer = lazy(() =>
  import("@/features/file-viewers/markdown-viewer").then((m) => ({
    default: m.MarkdownViewer,
  }))
)
const PdfViewer = lazy(() =>
  import("@/features/file-viewers/pdf-viewer").then((m) => ({
    default: m.PdfViewer,
  }))
)
const strings: MarkdownViewerStrings = {
  loading: intl.formatMessage({
    id: "file_viewers_markdown_loading_status",
    defaultMessage: "Loading document…",
  }),
  errorTitle: intl.formatMessage({
    id: "file_viewers_markdown_error_title",
    defaultMessage: "Failed to load document",
  }),
  loadError: (status) =>
    intl.formatMessage(
      {
        id: "file_viewers_markdown_load_error",
        defaultMessage:
          "Server returned {status} while retrieving the document",
      },
      { status: String(status) }
    ),
  unknownError: intl.formatMessage({
    id: "file_viewers_markdown_unknown_error",
    defaultMessage: "Failed to load document",
  }),
  retry: intl.formatMessage({
    id: "file_viewers_markdown_retry_button",
    defaultMessage: "Try again",
  }),
  tooLargeTitle: intl.formatMessage({
    id: "file_viewers_markdown_too_large_title",
    defaultMessage: "File too large to preview",
  }),
  tooLargeBody: (size) =>
    intl.formatMessage(
      {
        id: "file_viewers_markdown_too_large_body",
        defaultMessage: "This file is {size} and is too large to show here.",
      },
      { size }
    ),
  contents: intl.formatMessage({
    id: "file_viewers_markdown_contents_label",
    defaultMessage: "Contents",
  }),
  showContents: intl.formatMessage({
    id: "file_viewers_markdown_show_contents_aria",
    defaultMessage: "Show table of contents",
  }),
  hideContents: intl.formatMessage({
    id: "file_viewers_markdown_hide_contents_aria",
    defaultMessage: "Hide table of contents",
  }),
  empty: intl.formatMessage({
    id: "file_viewers_markdown_empty_body",
    defaultMessage: "This document is empty.",
  }),
  mermaidErrorTitle: intl.formatMessage({
    id: "file_viewers_markdown_mermaid_error_title",
    defaultMessage: "Diagram could not be rendered",
  }),
}
type Api = ReturnType<typeof guestApi>
function Document({
  api,
  source,
  onError,
}: {
  api: Api
  source: Source
  onError: (error: unknown) => void
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await api.view(source.id, signal)
      } catch (error) {
        if (signal.aborted) throw error
        onError(error)
        throw new Error(t("failure"), { cause: error })
      }
    },
    [api, source.id, onError]
  )
  return (
    <Suspense fallback={<p role="status">{t("loading")}</p>}>
      {source.mime_type === "application/pdf" ? (
        <PdfViewer
          url=""
          mimeType="application/pdf"
          sizeBytes={null}
          title={source.title}
          actionsContainer={null}
          load={load}
        />
      ) : (
        <MarkdownViewer
          url=""
          load={load}
          strings={strings}
          linkSafety={{ enabled: false }}
        />
      )}
    </Suspense>
  )
}
export function ReadPage({
  api,
  share,
  sources,
  onError,
}: {
  api: Api
  share: Share
  sources: Source[]
  onError: (error: unknown) => void
}) {
  const [selected, setSelected] = useState<Source | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    // Back clears it; Forward brings back the document the entry names.
    const pop = (event: PopStateEvent) =>
      setSelected(
        sources.find((source) => source.id === event.state?.guestRead) ?? null
      )
    window.addEventListener("popstate", pop)
    return () => window.removeEventListener("popstate", pop)
  }, [sources])
  async function download(source: Source) {
    setError(false)
    try {
      const response = await api.file(source.id, new AbortController().signal)
      const url = URL.createObjectURL(await response.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = source.title
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      setError(true)
      onError(e)
    }
  }
  return (
    <main className="flex h-dvh min-w-0 bg-background">
      <aside
        className={`${selected ? "hidden min-[801px]:block" : "block"} w-full shrink-0 overflow-y-auto p-5 min-[801px]:w-72`}
      >
        <h1 className="mb-5 text-lg font-semibold break-words">{share.name}</h1>
        <h2 className="mb-3 text-sm font-medium">{t("sources")}</h2>
        {sources.length === 0 && <p>{t("noSources")}</p>}
        {error && <p role="alert">{t("failure")}</p>}
        <ul className="space-y-2">
          {sources.map((source) => {
            const supported =
              source.mime_type === "text/markdown" ||
              source.mime_type === "application/pdf"
            return (
              <li key={source.id} className="flex min-w-0 items-center gap-1">
                <div className="min-w-0 flex-1">
                  {supported ? (
                    <Button
                      variant="bare"
                      static
                      className="w-full rounded-md px-2 py-2 text-left break-words hover:bg-muted focus-visible:bg-muted"
                      onClick={() => {
                        if (window.innerWidth <= 800 && !selected)
                          history.pushState({ guestRead: source.id }, "")
                        setSelected(source)
                      }}
                    >
                      {source.title}
                    </Button>
                  ) : (
                    <div className="px-2 py-2 break-words">
                      {source.title}
                      <span className="block text-xs text-muted-foreground">
                        {t("notPreviewable")}
                      </span>
                    </div>
                  )}
                </div>
                {share.allow_download && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void download(source)}
                    aria-label={`${t("download")}: ${source.title}`}
                    title={t("download")}
                  >
                    <DownloadIcon />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      </aside>
      <section
        className={`${selected ? "flex" : "hidden min-[801px]:flex"} min-w-0 flex-1 flex-col overflow-hidden`}
      >
        {selected && (
          <>
            <header className="flex items-center gap-2 px-4 py-3">
              <Button
                className="min-[801px]:hidden"
                variant="ghost"
                onClick={() => {
                  if (history.state?.guestRead) history.back()
                  else setSelected(null)
                }}
              >
                {t("back")}
              </Button>
              <h2 className="min-w-0 truncate font-medium">{selected.title}</h2>
            </header>
            <div className="min-h-0 min-w-0 flex-1 overflow-auto">
              <Document
                key={selected.id}
                api={api}
                source={selected}
                onError={onError}
              />
            </div>
          </>
        )}
      </section>
    </main>
  )
}
