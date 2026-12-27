import { useEffect, useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  everySource,
  scopeOf,
  type ScopeMarks,
} from "@/features/sources/tree/scope-state"
import { listDocuments } from "@/features/sources/api"
import { listFolders } from "@/features/sources/tree/folders-api"
import {
  indexSources,
  type SourceIndex,
} from "@/features/sources/tree/source-index"
import { intl } from "@/i18n/intl"
import {
  createShare,
  getShare,
  listModels,
  updateShare,
  type ShareDetail,
  type ShareModel,
  type ShareScope,
} from "./api"
import { ShareScopePicker } from "./share-scope"

type Target = { kind: "folder" | "document"; id: number }
type Draft = {
  name: string
  marks: ScopeMarks
  connection: string
  model: string
  passwordMode: "none" | "keep" | "set"
  password: string
  expiry: string
  download: boolean
  limit: string
  instructions: string
}
// A link's input, kept while the owner goes to add a model connection.
let stashed: { shareId: number | undefined; draft: Draft } | undefined

function marksFrom(scope: ShareScope): ScopeMarks {
  return {
    all: false,
    folders: new Map([
      ...scope.folder_ids.map((id) => [id, true] as const),
      ...scope.excluded_folder_ids.map((id) => [id, false] as const),
    ]),
    documents: new Map([
      ...scope.document_ids.map((id) => [id, true] as const),
      ...scope.excluded_document_ids.map((id) => [id, false] as const),
    ]),
  }
}
function snapshot(d: Draft) {
  return JSON.stringify({
    ...d,
    marks: { folders: [...d.marks.folders], documents: [...d.marks.documents] },
  })
}
function blank(target?: Target, index?: SourceIndex): Draft {
  if (
    target?.kind === "folder" &&
    (!index?.folders.has(target.id) || target.id === index.rootFolderId)
  )
    target = undefined
  const marks = everySource(false)
  if (target?.kind === "folder") marks.folders = new Map([[target.id, true]])
  if (target?.kind === "document")
    marks.documents = new Map([[target.id, true]])
  return {
    name: "",
    marks,
    connection: "",
    model: "",
    passwordMode: "none",
    password: "",
    expiry: "",
    download: false,
    limit: "50",
    instructions: "",
  }
}
function fromDetail(d: ShareDetail): Draft {
  const expiry = d.expires_at
    ? new Date(
        new Date(d.expires_at).getTime() -
          new Date(d.expires_at).getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 16)
    : ""
  return {
    name: d.name,
    marks: marksFrom(d.scope),
    connection: String(d.connection_id ?? ""),
    model: d.model_name,
    passwordMode: d.has_password ? "keep" : "none",
    password: "",
    expiry,
    download: d.allow_download,
    limit: String(d.daily_limit),
    instructions: d.instructions,
  }
}
export function ShareDialog({
  open,
  index: current,
  target,
  shareId,
  onClose,
  onOpenModels,
  onSaved,
}: {
  open: boolean
  index: SourceIndex
  target?: Target
  shareId?: number
  onClose: () => void
  onOpenModels: () => void
  onSaved?: () => void
}) {
  const [draft, setDraft] = useState<Draft>(
    () =>
      (shareId === undefined && stashed && stashed.shareId === undefined
        ? stashed.draft
        : undefined) ?? blank(target, current)
  )
  const [baseline, setBaseline] = useState(() =>
    snapshot(blank(target, current))
  )
  // An existing link is drawn from its own workspace, as it is now.
  const [own, setOwn] = useState<SourceIndex | null>(null)
  const index = own ?? current
  const [models, setModels] = useState<ShareModel[] | null>(null)
  const [detailLoading, setDetailLoading] = useState(shareId !== undefined)
  const [detailFailed, setDetailFailed] = useState(false)
  const [error, setError] = useState(false)
  const [loadingModels, setLoadingModels] = useState(true)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [created, setCreated] = useState<ShareDetail | null>(null)
  const [copied, setCopied] = useState(false)
  const opener = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  )
  useEffect(() => {
    let active = true
    listModels()
      .then((items) => {
        if (!active) return
        setModels(items)
        if (shareId === undefined && items.length) {
          const connection = String(items[0].connection_id)
          const model = items[0].models[0] ?? ""
          setDraft((d) => ({ ...d, connection, model }))
          setBaseline((value) =>
            JSON.stringify({ ...JSON.parse(value), connection, model })
          )
        }
      })
      .catch(() => {
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoadingModels(false)
      })
    if (shareId !== undefined)
      getShare(shareId)
        .then(async (detail) => {
          const [folders, documents] = await Promise.all([
            listFolders(detail.workspace_id),
            listDocuments(detail.workspace_id),
          ])
          if (!active) return
          setOwn(indexSources(folders, documents))
          const next = fromDetail(detail)
          setDraft(stashed?.shareId === shareId ? stashed.draft : next)
          setBaseline(snapshot(next))
        })
        .catch(() => {
          if (active) {
            setError(true)
            setDetailFailed(true)
          }
        })
        .finally(() => {
          if (active) setDetailLoading(false)
        })
    return () => {
      active = false
    }
  }, [shareId])
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))
  const dirty = snapshot(draft) !== baseline
  const scope = scopeOf(draft.marks, index)
  for (const [id, included] of draft.marks.folders) {
    if (!index.folders.has(id) && id !== index.rootFolderId)
      (included ? scope.folder_ids : scope.excluded_folder_ids).push(id)
  }
  for (const [id, included] of draft.marks.documents) {
    if (!index.folderOfDocument.has(id))
      (included ? scope.document_ids : scope.excluded_document_ids).push(id)
  }
  const hasScope = scope.folder_ids.length + scope.document_ids.length > 0
  const modelGroup = models?.find(
    (m) => String(m.connection_id) === draft.connection
  )
  const valid =
    hasScope &&
    draft.name.trim().length > 0 &&
    draft.name.length <= 80 &&
    draft.connection !== "" &&
    modelGroup !== undefined &&
    draft.model.trim().length > 0 &&
    Number.isInteger(Number(draft.limit)) &&
    Number(draft.limit) >= 1 &&
    Number(draft.limit) <= 10000 &&
    draft.instructions.length <= 4000 &&
    (draft.passwordMode !== "set" ||
      (draft.password.length >= 4 && draft.password.length <= 128))
  function close(force = false) {
    if (savingRef.current || (!force && dirty && !created)) return
    if (stashed?.shareId === shareId) stashed = undefined
    onClose()
    window.setTimeout(() => opener.current?.focus(), 0)
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError(false)
    try {
      const payload = {
        name: draft.name.trim(),
        scope: {
          folder_ids: scope.folder_ids,
          excluded_folder_ids: scope.excluded_folder_ids,
          document_ids: scope.document_ids,
          excluded_document_ids: scope.excluded_document_ids,
        },
        connection_id: Number(draft.connection),
        model_name: draft.model.trim(),
        expires_at: draft.expiry ? new Date(draft.expiry).toISOString() : null,
        allow_download: draft.download,
        daily_limit: Number(draft.limit),
        instructions: draft.instructions,
      }
      const password = draft.passwordMode === "set" ? draft.password : null
      const result =
        shareId === undefined
          ? await createShare({ ...payload, password })
          : await updateShare(
              shareId,
              draft.passwordMode === "keep" ? payload : { ...payload, password }
            )
      onSaved?.()
      if (stashed?.shareId === shareId) stashed = undefined
      if (shareId === undefined) setCreated(result)
      else closeAfterSave()
    } catch {
      setError(true)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  function closeAfterSave() {
    onClose()
    window.setTimeout(() => opener.current?.focus(), 0)
  }
  async function copy() {
    if (!created?.link) return
    try {
      await navigator.clipboard.writeText(created.link)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(true)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>
            {shareId === undefined
              ? intl.formatMessage({
                  id: "share_create_title",
                  defaultMessage: "Share sources",
                })
              : intl.formatMessage({
                  id: "share_edit_title",
                  defaultMessage: "Edit link",
                })}
          </DialogTitle>
          {!created && (
            <DialogDescription>
              {intl.formatMessage({
                id: "share_dialog_body",
                defaultMessage: "Choose what this link can access.",
              })}
            </DialogDescription>
          )}
        </DialogHeader>
        {created ? (
          <div className="space-y-3">
            {created.link ? (
              <>
                <p className="break-all select-text">{created.link}</p>
                <Button
                  onClick={() => void copy()}
                  aria-label={intl.formatMessage({
                    id: "share_copy_button",
                    defaultMessage: "Copy",
                  })}
                >
                  {copied
                    ? "✓"
                    : intl.formatMessage({
                        id: "share_copy_button",
                        defaultMessage: "Copy",
                      })}
                </Button>
              </>
            ) : (
              <p>
                {intl.formatMessage({
                  id: "share_secret_lost_error",
                  defaultMessage:
                    "This link cannot be copied because the installation secret was lost.",
                })}
              </p>
            )}
            {error && (
              <p role="alert">
                {intl.formatMessage({
                  id: "share_copy_error",
                  defaultMessage:
                    "Could not copy. Select the link and copy it manually.",
                })}
              </p>
            )}
            <Button variant="ghost" onClick={() => close(true)}>
              {intl.formatMessage({
                id: "share_done_button",
                defaultMessage: "Done",
              })}
            </Button>
          </div>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            {error && (
              <p role="alert">
                {intl.formatMessage({
                  id: "share_error",
                  defaultMessage: "Something went wrong. Try again.",
                })}
              </p>
            )}
            {(detailLoading || loadingModels) && (
              <p role="status">
                {intl.formatMessage({
                  id: "share_loading_status",
                  defaultMessage: "Loading…",
                })}
              </p>
            )}
            {!detailLoading && !detailFailed && (
              <>
                <ShareScopePicker
                  index={index}
                  marks={draft.marks}
                  onChange={(value) => set("marks", value)}
                />
                <label className="block">
                  {intl.formatMessage({
                    id: "share_name_label",
                    defaultMessage: "Name",
                  })}
                  <input
                    className="mt-1 w-full rounded-lg bg-muted p-2"
                    aria-label={intl.formatMessage({
                      id: "share_name_label",
                      defaultMessage: "Name",
                    })}
                    maxLength={80}
                    value={draft.name}
                    onChange={(e) => set("name", e.target.value)}
                  />
                </label>
                {models?.length === 0 && (
                  <p>
                    {intl.formatMessage({
                      id: "share_models_empty",
                      defaultMessage:
                        "Add an API-key connection in Text gen settings first.",
                    })}{" "}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        stashed = { shareId, draft }
                        onOpenModels()
                      }}
                    >
                      {intl.formatMessage({
                        id: "share_open_models_button",
                        defaultMessage: "Open Text gen settings",
                      })}
                    </Button>
                  </p>
                )}
                {models && models.length > 0 && (
                  <>
                    <label className="block">
                      {intl.formatMessage({
                        id: "share_connection_label",
                        defaultMessage: "Connection",
                      })}
                      <select
                        className="mt-1 w-full rounded-lg bg-muted p-2"
                        value={draft.connection}
                        onChange={(e) => {
                          const group = models.find(
                            (m) => String(m.connection_id) === e.target.value
                          )
                          setDraft((d) => ({
                            ...d,
                            connection: e.target.value,
                            model: group?.models[0] ?? "",
                          }))
                        }}
                      >
                        <option value="" disabled>
                          {intl.formatMessage({
                            id: "share_connection_placeholder",
                            defaultMessage: "Choose a connection",
                          })}
                        </option>
                        {models.map((m) => (
                          <option key={m.connection_id} value={m.connection_id}>
                            {m.connection_label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      {intl.formatMessage({
                        id: "share_model_label",
                        defaultMessage: "Model",
                      })}
                      {modelGroup && modelGroup.models.length > 0 ? (
                        <select
                          className="mt-1 w-full rounded-lg bg-muted p-2"
                          value={draft.model}
                          onChange={(e) => set("model", e.target.value)}
                        >
                          {!modelGroup.models.includes(draft.model) && (
                            <option value={draft.model}>{draft.model}</option>
                          )}
                          {modelGroup.models.map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="mt-1 w-full rounded-lg bg-muted p-2"
                          value={draft.model}
                          onChange={(e) => set("model", e.target.value)}
                        />
                      )}
                    </label>
                  </>
                )}
                <label className="flex gap-2">
                  <Checkbox
                    aria-labelledby="share-password-label"
                    checked={draft.passwordMode !== "none"}
                    onCheckedChange={(checked) =>
                      set("passwordMode", checked ? "set" : "none")
                    }
                  />
                  <span id="share-password-label">
                    {intl.formatMessage({
                      id: "share_password_enabled_label",
                      defaultMessage: "Password",
                    })}
                  </span>
                </label>
                {draft.passwordMode === "keep" && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => set("passwordMode", "set")}
                  >
                    {intl.formatMessage({
                      id: "share_change_password_button",
                      defaultMessage: "Change password",
                    })}
                  </Button>
                )}
                {draft.passwordMode === "set" && (
                  <label className="block">
                    {intl.formatMessage({
                      id: "share_password_label",
                      defaultMessage: "Password (4–128 characters)",
                    })}
                    <input
                      className="mt-1 w-full rounded-lg bg-muted p-2"
                      type="password"
                      minLength={4}
                      maxLength={128}
                      value={draft.password}
                      onChange={(e) => set("password", e.target.value)}
                    />
                  </label>
                )}
                <label className="flex gap-2">
                  <Checkbox
                    aria-labelledby="share-download-label"
                    checked={draft.download}
                    onCheckedChange={(checked) => set("download", checked)}
                  />
                  <span id="share-download-label">
                    {intl.formatMessage({
                      id: "share_allow_download_label",
                      defaultMessage: "Allow file downloads",
                    })}
                  </span>
                </label>
                <label className="block">
                  {intl.formatMessage({
                    id: "share_expiry_label",
                    defaultMessage: "Expires (optional)",
                  })}
                  <input
                    className="mt-1 w-full rounded-lg bg-muted p-2"
                    type="datetime-local"
                    value={draft.expiry}
                    onChange={(e) => set("expiry", e.target.value)}
                  />
                </label>
                <label className="block">
                  {intl.formatMessage({
                    id: "share_daily_limit_label",
                    defaultMessage: "Questions per day",
                  })}
                  <input
                    className="mt-1 w-full rounded-lg bg-muted p-2"
                    type="number"
                    min="1"
                    max="10000"
                    value={draft.limit}
                    onChange={(e) => set("limit", e.target.value)}
                  />
                </label>
                <label className="block">
                  {intl.formatMessage({
                    id: "share_instructions_label",
                    defaultMessage: "Answering instructions",
                  })}
                  <textarea
                    className="mt-1 w-full resize-none rounded-lg bg-muted p-2"
                    maxLength={4000}
                    value={draft.instructions}
                    onChange={(e) => set("instructions", e.target.value)}
                  />
                </label>
              </>
            )}
            <div className="sticky -bottom-4 -mx-4 -mb-4 flex justify-end gap-2 bg-popover p-4">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => close(true)}
              >
                {intl.formatMessage({
                  id: "share_cancel_button",
                  defaultMessage: "Cancel",
                })}
              </Button>
              <Button
                type="submit"
                disabled={
                  !valid ||
                  saving ||
                  detailLoading ||
                  detailFailed ||
                  loadingModels
                }
                aria-busy={saving}
              >
                {saving
                  ? intl.formatMessage({
                      id: "share_saving_status",
                      defaultMessage: "Saving…",
                    })
                  : shareId === undefined
                    ? intl.formatMessage({
                        id: "share_create_button",
                        defaultMessage: "Create link",
                      })
                    : intl.formatMessage({
                        id: "share_save_button",
                        defaultMessage: "Save",
                      })}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
