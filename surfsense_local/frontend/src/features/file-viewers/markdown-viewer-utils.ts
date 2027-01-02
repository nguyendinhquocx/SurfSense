import { defaultRehypePlugins } from "streamdown"

// Pure helpers for the read-only Markdown viewer. Nothing here knows about
// the owner app's i18n catalog or stores, so the viewer core built on these
// helpers runs unchanged in the owner app and in the guest bundle; each host
// passes its own strings and link-safety config as props.

/** Files larger than this are not parsed in the browser; the viewer says so
 *  instead of freezing the tab on a multi-megabyte document. */
export const MARKDOWN_VIEWER_MAX_BYTES = 4 * 1024 * 1024

const SIZE_UNITS = ["B", "KB", "MB", "GB"]

/** "512 B", "1.5 MB" — formatted in the reader's own locale. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const formatted = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value)
  return `${formatted} ${SIZE_UNITS[unit]}`
}

/** Drops a leading YAML frontmatter block (`---` … `---`/`...`) so it never
 *  shows as document content. A `---` later in the file is untouched. */
export function stripMarkdownFrontmatter(markdown: string): string {
  const text = markdown.startsWith("\uFEFF") ? markdown.slice(1) : markdown
  const frontmatter =
    /^---[ \t]*\r?\n([\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)
  if (!frontmatter) return text
  // Two rules around prose look the same: only keys, items and comments go.
  const yaml = (frontmatter[1] ?? "")
    .split(/\r?\n/)
    .every((line) => /^(\s*$|\s+\S|#\s|-\s|[\w.-]+\s*:)/.test(line))
  return yaml ? text.slice(frontmatter[0].length) : text
}

export function slugifyHeading(text: string): string {
  const slug = text
    .toLowerCase()
    // \p{L}/\p{N} keep Vietnamese and other scripts; \p{M} keeps the
    // combining marks of decomposed text, so accents survive either form.
    .replace(/[^\p{L}\p{M}\p{N}\-_ ]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  return slug || "section"
}

export type HeadingSlugger = {
  slug(text: string): string
  reset(): void
}

/** GitHub-style heading ids: first "Intro" is `intro`, the next `intro-1`.
 *  The viewer runs one counter over the rendered headings in document
 *  order, so a contents entry names the exact id its heading carries. */
export function createHeadingSlugger(): HeadingSlugger {
  const seen = new Map<string, number>()
  return {
    slug(text) {
      const base = slugifyHeading(text)
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      return count === 0 ? base : `${base}-${count}`
    },
    reset() {
      seen.clear()
    },
  }
}

export type MarkdownTocEntry = { level: number; text: string; slug: string }

/** True when the document has a mermaid fence worth the lazy diagram chunk. */
export function hasMermaidFence(markdown: string): boolean {
  return /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*mermaid\b/im.test(markdown)
}

// The untrusted-content rehype pass for documents: parse raw HTML, sanitize
// it, then harden — no remote or data images, links restricted to
// http/https/mailto. Mirrors UNTRUSTED_REHYPE_PLUGINS in
// studio/viewers/streamdown-config, defined here so the viewer core does not
// pull the owner app's link dialog (and with it the owner catalog) into the
// guest bundle. Hosts that want their own ask-first dialog pass linkSafety.
type RehypePluggable = (typeof defaultRehypePlugins)[string]
const [harden] = defaultRehypePlugins.harden as Extract<
  RehypePluggable,
  readonly unknown[]
>
export const MARKDOWN_VIEWER_REHYPE_PLUGINS: RehypePluggable[] = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  [
    harden,
    {
      allowedLinkPrefixes: ["*"],
      allowedImagePrefixes: [],
      allowedProtocols: ["http", "https", "mailto"],
      allowDataImages: false,
    },
  ] as RehypePluggable,
]

/** Every word the viewer itself shows. Hosts translate these; interpolated
 *  values arrive formatted (HTTP status number, human file size). */
export type MarkdownViewerStrings = {
  loading: string
  errorTitle: string
  loadError: (status: number) => string
  unknownError: string
  retry: string
  tooLargeTitle: string
  tooLargeBody: (size: string) => string
  contents: string
  showContents: string
  hideContents: string
  empty: string
  mermaidErrorTitle: string
}

export const DEFAULT_MARKDOWN_VIEWER_STRINGS: MarkdownViewerStrings = {
  loading: "Loading document…",
  errorTitle: "Failed to load document",
  loadError: (status) =>
    `Server returned ${status} while retrieving the document`,
  unknownError: "Failed to load document",
  retry: "Try again",
  tooLargeTitle: "File too large to preview",
  tooLargeBody: (size) => `This file is ${size} and is too large to show here.`,
  contents: "Contents",
  showContents: "Show table of contents",
  hideContents: "Hide table of contents",
  empty: "This document is empty.",
  mermaidErrorTitle: "Diagram could not be rendered",
}
