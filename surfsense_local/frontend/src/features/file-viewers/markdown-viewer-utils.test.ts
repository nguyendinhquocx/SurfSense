import { describe, expect, it } from "vitest"

import {
  createHeadingSlugger,
  formatFileSize,
  hasMermaidFence,
  MARKDOWN_VIEWER_MAX_BYTES,
  slugifyHeading,
  stripMarkdownFrontmatter,
} from "./markdown-viewer-utils"

describe("stripMarkdownFrontmatter", () => {
  it("removes a leading YAML block and keeps the body", () => {
    const source = "---\ntitle: Secret\nauthor: Someone\n---\n# Hello\n"
    expect(stripMarkdownFrontmatter(source)).toBe("# Hello\n")
  })

  it("removes an empty block and a block closed by ...", () => {
    expect(stripMarkdownFrontmatter("---\n---\nBody")).toBe("Body")
    expect(stripMarkdownFrontmatter("---\nx: 1\n...\nBody")).toBe("Body")
  })

  it("leaves a document without frontmatter untouched, rule included", () => {
    const source = "# Hello\n\n---\n\nAfter the rule.\n"
    expect(stripMarkdownFrontmatter(source)).toBe(source)
  })

  it("keeps an unclosed opening marker as content", () => {
    const source = "---\nnot frontmatter, just a rule\n"
    expect(stripMarkdownFrontmatter(source)).toBe(source)
  })

  it("ignores a BOM before the block", () => {
    expect(stripMarkdownFrontmatter("\uFEFF---\nx: 1\n---\nBody")).toBe("Body")
  })
})

describe("slugifyHeading", () => {
  it("keeps Vietnamese letters and dashes the spaces", () => {
    expect(slugifyHeading("Tiêu đề chính")).toBe("tiêu-đề-chính")
    expect(slugifyHeading("Mục một: phần 2!")).toBe("mục-một-phần-2")
  })

  it("falls back to section for a heading with no letters", () => {
    expect(slugifyHeading("!!!")).toBe("section")
  })

  it("suffixes duplicates through the shared slugger", () => {
    const slugger = createHeadingSlugger()
    expect(slugger.slug("Notes")).toBe("notes")
    expect(slugger.slug("Notes")).toBe("notes-1")
    expect(slugger.slug("Notes")).toBe("notes-2")
    slugger.reset()
    expect(slugger.slug("Notes")).toBe("notes")
  })
})

describe("formatFileSize", () => {
  it("formats bytes through gigabytes", () => {
    expect(formatFileSize(0)).toBe("0 B")
    expect(formatFileSize(512)).toBe("512 B")
    expect(formatFileSize(1024)).toBe("1 KB")
    expect(formatFileSize(1536)).toMatch(/^1[.,]5 KB$/)
    expect(formatFileSize(MARKDOWN_VIEWER_MAX_BYTES)).toMatch(/^4 MB$/)
  })
})

describe("hasMermaidFence", () => {
  it("detects backtick and tilde mermaid fences only", () => {
    expect(hasMermaidFence("```mermaid\ngraph TD\n```")).toBe(true)
    expect(hasMermaidFence("~~~ mermaid\ngraph TD\n~~~")).toBe(true)
    expect(hasMermaidFence("```ts\nconst x = 1\n```")).toBe(false)
    expect(hasMermaidFence("the word mermaid in prose")).toBe(false)
  })
})

it("keeps prose set between two rules", () => {
  const prose = "---\nIntro paragraph.\n---\nBody"
  expect(stripMarkdownFrontmatter(prose)).toBe(prose)
})
