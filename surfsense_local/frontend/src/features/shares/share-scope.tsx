import { Checkbox } from "@/components/ui/checkbox"
import { File02Icon, Folder01Icon } from "@/components/ui/icons"
import { intl } from "@/i18n/intl"
import {
  isDocumentIncluded,
  markIncluded,
  ticksOf,
  type ScopeMarks,
} from "@/features/sources/tree/scope-state"
import {
  TOP,
  chainOf,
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
  // A folder left out stays out whole: a subfolder ticked back inside it could
  // only be stored as today's files plus everything added to the outer folder.
  function locked(id: number): boolean {
    const above = chainOf(index, index.parentOf.get(id) ?? TOP)
    const nearest = above.findIndex((folder) => marks.folders.has(folder))
    return (
      nearest >= 0 &&
      marks.folders.get(above[nearest]) === false &&
      above.slice(nearest + 1).some((f) => marks.folders.get(f) === true)
    )
  }
  function rows(parent: FolderKey, depth: number): React.ReactNode {
    return (
      <>
        {(index.childFolders.get(parent) ?? []).map((id) => {
          const folder = index.folders.get(id)!
          const tick = ticks.get(id) ?? "unchecked"
          const disabled = locked(id)
          return (
            <div key={`f${id}`}>
              <label
                className="flex min-h-8 min-w-0 items-center gap-2"
                style={{ paddingInlineStart: depth * 16 }}
              >
                <Checkbox
                  aria-labelledby={`share-folder-${id}`}
                  disabled={disabled}
                  checked={tick === "checked" && !disabled}
                  indeterminate={
                    tick === "mixed" || (disabled && tick === "checked")
                  }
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
                <Folder01Icon className="size-4 shrink-0 text-muted-foreground" />
                <span
                  id={`share-folder-${id}`}
                  title={folder.name}
                  className="min-w-0 truncate"
                >
                  {folder.name}
                </span>
              </label>
              {rows(id, depth + 1)}
            </div>
          )
        })}
        {(index.childDocuments.get(parent) ?? []).map((doc) => (
          <label
            key={`d${doc.id}`}
            className="flex min-h-8 min-w-0 items-center gap-2"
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
            <File02Icon className="size-4 shrink-0 text-muted-foreground" />
            <span
              id={`share-document-${doc.id}`}
              title={doc.title}
              className="min-w-0 truncate"
            >
              {doc.title}
            </span>
            {/* Shown all the same: a ticked folder shares it once ready. */}
            {doc.status !== "ready" && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: "share_not_ready_status",
                  defaultMessage: "Not ready",
                })}
              </span>
            )}
          </label>
        ))}
      </>
    )
  }
  const folderChosen = [...marks.folders.values()].some(Boolean)
  const chosen = folderChosen || [...marks.documents.values()].some(Boolean)
  return (
    <div className="space-y-1.5">
      <div className="max-h-56 min-w-0 overflow-x-hidden overflow-y-auto rounded-lg bg-muted/50 p-2">
        {rows(TOP, 0)}
      </div>
      {(folderChosen || !chosen) && (
        <p className="text-xs text-muted-foreground">
          {folderChosen
            ? intl.formatMessage({
                id: "share_dynamic_folder_body",
                defaultMessage: "Files added later are shared too.",
              })
            : intl.formatMessage({
                id: "share_scope_empty",
                defaultMessage: "No sources selected yet.",
              })}
        </p>
      )}
    </div>
  )
}
