import type { ComponentType } from "react"

import { PdfViewer } from "./pdf-viewer"

export type FileViewerProps = {
  url: string
  mimeType: string
  sizeBytes: number | null
  title: string
  actionsContainer: HTMLElement | null
  /** Fetches the bytes where a bare URL cannot, as when a header must go with it. */
  load?: (signal: AbortSignal) => Promise<Response>
}

const FILE_VIEWERS: Record<string, ComponentType<FileViewerProps>> = {
  "application/pdf": PdfViewer,
}

export function getFileViewer(
  mimeType: string | null
): ComponentType<FileViewerProps> | null {
  return mimeType ? (FILE_VIEWERS[mimeType] ?? null) : null
}
