import type { ScopeMarks } from "@/features/sources/tree/scope-state"
import type { SourceIndex } from "@/features/sources/tree/source-index"

/** What a link is called when the owner types nothing: what it shares. */
export function suggestedName(marks: ScopeMarks, index: SourceIndex): string {
  const folders = [...marks.folders]
    .filter(([, included]) => included)
    .map(([id]) => index.folders.get(id)?.name)
  const titles = new Map(
    [...index.childDocuments.values()]
      .flat()
      .map((document) => [document.id, document.title])
  )
  const files = [...marks.documents]
    .filter(([, included]) => included)
    .map(([id]) => titles.get(id)?.replace(/\.[^.]{1,5}$/, ""))
  const names = [...folders, ...files].filter((name): name is string => !!name)
  if (names.length === 0) return ""
  const rest = names.length > 1 ? ` +${names.length - 1}` : ""
  return names[0].slice(0, 80 - rest.length) + rest
}
