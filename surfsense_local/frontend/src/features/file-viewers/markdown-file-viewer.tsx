import { lazy, Suspense, useMemo } from "react"

import { Spinner } from "@/components/ui/spinner"
import { intl } from "@/i18n/intl"
import { STREAMDOWN_LINK_SAFETY } from "@/features/studio/viewers/streamdown-config"

import type { MarkdownViewerStrings } from "./markdown-viewer-utils"
import type { FileViewerProps } from "./registry"

// The owner app's Markdown viewer: the bundle-agnostic core fed with this
// app's translated strings and its ask-first link popup. The core loads
// lazily, so neither the PDF path nor the initial bundle carries it.
const LazyMarkdownViewer = lazy(() =>
  import("./markdown-viewer").then((module) => ({
    default: module.MarkdownViewer,
  }))
)

export function MarkdownFileViewer(props: FileViewerProps) {
  const { url, sizeBytes, load } = props

  // intl is one instance for the page's life (a language change reloads the
  // window), so the strings are built once.
  const strings = useMemo<MarkdownViewerStrings>(
    () => ({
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
            defaultMessage:
              "This file is {size} and is too large to show here.",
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
    }),
    []
  )

  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <Spinner className="size-6" />
        </div>
      }
    >
      <LazyMarkdownViewer
        url={url}
        load={load}
        sizeBytes={sizeBytes}
        strings={strings}
        linkSafety={STREAMDOWN_LINK_SAFETY}
      />
    </Suspense>
  )
}
