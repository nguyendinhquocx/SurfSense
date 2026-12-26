import { Checkbox } from "@/components/ui/checkbox"
import { intl } from "@/i18n/intl"
import {
  isDocumentIncluded,
  markIncluded,
  ticksOf,
  type ScopeMarks,
} from "@/features/sources/tree/scope-state"
import {
  TOP,
  type FolderKey,
  type SourceIndex,
} from "@/features/sources/tree/source-index"

export function ShareScopePicker({
  index,
  marks,
  onChange,
}: {
  index: SourceIndex
  marks: ScopeMarks
  onChange: (marks: ScopeMarks) => void
}) {
  const ticks = ticksOf(marks, index)
  function rows(parent: FolderKey, depth: number): React.ReactNode {
    return (
      <>
        {(index.childFolders.get(parent) ?? []).map((id) => {
          const folder = index.folders.get(id)!
          const tick = ticks.get(id) ?? "unchecked"
          return (
            <div key={`f${id}`}>
              <label
                className="flex min-h-9 items-center gap-2"
                style={{ paddingInlineStart: depth * 16 }}
              >
                <Checkbox
                  aria-labelledby={`share-folder-${id}`}
                  checked={tick === "checked"}
                  indeterminate={tick === "mixed"}
                  onCheckedChange={() =>
                    onChange(
                      markIncluded(
                        marks,
                        index,
                        { kind: "folder", id },
                        tick !== "checked"
                      )
                    )
                  }
                />
                <span id={`share-folder-${id}`}>{folder.name}</span>
              </label>
              {rows(id, depth + 1)}
            </div>
          )
        })}
        {(index.childDocuments.get(parent) ?? [])
          .filter((doc) => doc.status === "ready")
          .map((doc) => (
            <label
              key={`d${doc.id}`}
              className="flex min-h-9 items-center gap-2"
              style={{ paddingInlineStart: depth * 16 }}
            >
              <Checkbox
                aria-labelledby={`share-document-${doc.id}`}
                checked={isDocumentIncluded(marks, index, doc.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    markIncluded(
                      marks,
                      index,
                      { kind: "document", id: doc.id },
                      checked
                    )
                  )
                }
              />
              <span id={`share-document-${doc.id}`}>{doc.title}</span>
            </label>
          ))}
      </>
    )
  }
  const selected = [...marks.folders]
    .filter(([, included]) => included)
    .map(([id]) => index.folders.get(id)?.name)
    .filter(Boolean)
  const documents = [...marks.documents.values()].filter(Boolean).length
  const excluded = [
    ...marks.documents.values(),
    ...marks.folders.values(),
  ].filter((x) => !x).length
  return (
    <div>
      <div className="max-h-52 overflow-y-auto">{rows(TOP, 0)}</div>
      {selected.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {selected.join(", ")} ·{" "}
          {intl.formatMessage({
            id: "share_dynamic_folder_body",
            defaultMessage: "Files added later are shared too.",
          })}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {selected.length === 0 && documents === 0
          ? intl.formatMessage({
              id: "share_scope_empty",
              defaultMessage: "No sources selected yet.",
            })
          : intl.formatMessage(
              {
                id: "share_scope_summary_body",
                defaultMessage:
                  "{documents} individual files · {excluded} exclusions",
              },
              { documents, excluded }
            )}
      </p>
    </div>
  )
}
