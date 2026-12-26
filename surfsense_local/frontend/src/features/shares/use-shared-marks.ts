import { useEffect, useState } from "react"
import {
  isDocumentIncluded,
  type ScopeMarks,
} from "@/features/sources/tree/scope-state"
import { chainOf, type SourceIndex } from "@/features/sources/tree/source-index"
import { getShare, listShares, type ShareDetail } from "./api"

export function sharesChanged() {
  window.dispatchEvent(new Event("notebook-shares-changed"))
}
function marksOf(link: ShareDetail): ScopeMarks {
  return {
    all: false,
    folders: new Map([
      ...link.scope.folder_ids.map((id) => [id, true] as const),
      ...link.scope.excluded_folder_ids.map((id) => [id, false] as const),
    ]),
    documents: new Map([
      ...link.scope.document_ids.map((id) => [id, true] as const),
      ...link.scope.excluded_document_ids.map((id) => [id, false] as const),
    ]),
  }
}
export function useSharedMarks(index: SourceIndex, enabled: boolean) {
  const [links, setLinks] = useState<ShareDetail[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    const refresh = () => {
      void listShares()
        .then((items) => Promise.all(items.map((item) => getShare(item.id))))
        .then((data) => {
          if (live)
            setLinks(
              data.filter(
                (link) =>
                  !link.expires_at || Date.parse(link.expires_at) > Date.now()
              )
            )
        })
        .catch(() => {
          if (live) setLinks([])
        })
    }
    refresh()
    window.addEventListener("notebook-shares-changed", refresh)
    return () => {
      live = false
      window.removeEventListener("notebook-shares-changed", refresh)
    }
  }, [enabled])
  const marked = links
    .filter((link) => link.enabled)
    .map((link) => ({ name: link.name, marks: marksOf(link) }))
  return {
    folders: new Map(
      [...index.folders.keys()].map((id) => [
        id,
        marked
          .filter(({ marks }) => {
            for (const ancestor of chainOf(index, id)) {
              const selected = marks.folders.get(ancestor)
              if (selected !== undefined) return selected
            }
            return false
          })
          .map((item) => item.name)
          .join(", "),
      ])
    ),
    documents: new Map(
      [...index.folderOfDocument.keys()].map((id) => [
        id,
        marked
          .filter(({ marks }) => isDocumentIncluded(marks, index, id))
          .map((item) => item.name)
          .join(", "),
      ])
    ),
  }
}
