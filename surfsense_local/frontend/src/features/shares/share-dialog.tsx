import { useEffect, useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { ChevronDownIcon } from "@/components/ui/icons"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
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
  type ShareAnswerMode,
  type ShareDetail,
  type ShareModel,
  type ShareScope,
} from "./api"
import { ShareScopePicker } from "./share-scope"
import { suggestedName } from "./suggested-name"

type Target = { kind: "folder" | "document"; id: number }
type Draft = {
  kind: "ask" | "read"
  name: string
  marks: ScopeMarks
  connection: string
  model: string
  passwordMode: "none" | "keep" | "set"
  password: string
  expiry: string
  download: boolean
  hide: boolean
  answers: ShareAnswerMode
  limit: string
  instructions: string
}
// A link's input, kept while the owner goes to add a model connection.
let stashed: { shareId: number | undefined; draft: Draft } | undefined
function keepDraft(shareId: number | undefined, draft: Draft) {
  stashed = { shareId, draft }
}
function dropDraft(shareId: number | undefined) {
  if (stashed?.shareId === shareId) stashed = undefined
}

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
    kind: "ask",
    name: "",
    marks,
    connection: "",
    model: "",
    passwordMode: "none",
    password: "",
    expiry: "",
    download: false,
    hide: false,
    answers: "basic",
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
    kind: d.kind ?? "ask",
    name: d.name,
    marks: marksFrom(d.scope),
    connection: String(d.connection_id ?? ""),
    model: d.model_name,
    passwordMode: d.has_password ? "keep" : "none",
    password: "",
    expiry,
    download: d.allow_download,
    hide: d.hide_sources,
    answers: d.answer_mode,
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
  // Only a link that answers needs the model list.
  const [modelsFailed, setModelsFailed] = useState(false)
  const [more, setMore] = useState(false)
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
          // A draft kept while adding a connection keeps the model it chose.
          setDraft((d) =>
            items.some((item) => String(item.connection_id) === d.connection)
              ? d
              : { ...d, connection, model }
          )
          setBaseline((value) =>
            JSON.stringify({ ...JSON.parse(value), connection, model })
          )
        }
      })
      .catch(() => {
        if (active) setModelsFailed(true)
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
          setMore(
            next.passwordMode !== "none" ||
              next.download ||
              next.expiry !== "" ||
              next.limit !== "50" ||
              next.instructions !== ""
          )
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
  const fallbackName = suggestedName(draft.marks, index)
  const name = draft.name.trim() || fallbackName
  const valid =
    hasScope &&
    name.length > 0 &&
    draft.name.length <= 80 &&
    (draft.kind === "read" ||
      (draft.connection !== "" &&
        modelGroup !== undefined &&
        draft.model.trim().length > 0 &&
        Number.isInteger(Number(draft.limit)) &&
        Number(draft.limit) >= 1 &&
        Number(draft.limit) <= 10000 &&
        draft.instructions.length <= 4000)) &&
    (draft.passwordMode !== "set" ||
      (draft.password.length >= 4 && draft.password.length <= 128))
  function close(force = false) {
    if (savingRef.current || (!force && dirty && !created)) return
    dropDraft(shareId)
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
        name,
        scope: {
          folder_ids: scope.folder_ids,
          excluded_folder_ids: scope.excluded_folder_ids,
          document_ids: scope.document_ids,
          excluded_document_ids: scope.excluded_document_ids,
        },
        ...(draft.kind === "ask"
          ? {
              connection_id: Number(draft.connection),
              model_name: draft.model.trim(),
            }
          : {}),
        expires_at: draft.expiry ? new Date(draft.expiry).toISOString() : null,
        // A file carries its own name, so hidden sources are not handed out.
        allow_download:
          draft.download && (draft.kind === "read" || !draft.hide),
        ...(draft.kind === "ask"
          ? {
              hide_sources: draft.hide,
              answer_mode: draft.answers,
              daily_limit: Number(draft.limit),
              instructions: draft.instructions,
            }
          : {}),
      }
      const password = draft.passwordMode === "set" ? draft.password : null
      const result =
        shareId === undefined
          ? await createShare({
              ...payload,
              ...(draft.kind === "read" ? { kind: "read" as const } : {}),
              password,
            })
          : await updateShare(
              shareId,
              draft.passwordMode === "keep" ? payload : { ...payload, password }
            )
      onSaved?.()
      dropDraft(shareId)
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
  const choice = draft.connection
    ? `${draft.connection}:${modelGroup?.models.includes(draft.model) ? draft.model : ""}`
    : ""
  // A connection that lists no models takes a typed name.
  const typed = modelGroup !== undefined && modelGroup.models.length === 0
  const passwordLabel = intl.formatMessage({
    id: "share_password_enabled_label",
    defaultMessage: "Password",
  })
  const passwordHint = intl.formatMessage({
    id: "share_password_label",
    defaultMessage: "Password (4–128 characters)",
  })
  const downloadLabel = intl.formatMessage({
    id: "share_allow_download_label",
    defaultMessage: "Allow file downloads",
  })
  const hideLabel = intl.formatMessage({
    id: "share_hide_sources_label",
    defaultMessage: "Hide sources",
  })
  const answersLabel = intl.formatMessage({
    id: "share_answer_mode_label",
    defaultMessage: "Answer mode",
  })
  const nameLabel = intl.formatMessage({
    id: "share_name_label",
    defaultMessage: "Name",
  })
  const modelLabel = intl.formatMessage({
    id: "share_model_label",
    defaultMessage: "Model",
  })
  const modelNameLabel = intl.formatMessage({
    id: "share_model_name_label",
    defaultMessage: "Model name",
  })
  const copyLabel = intl.formatMessage({
    id: "share_copy_button",
    defaultMessage: "Copy",
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-lg"
      >
        <DialogTitle className="px-5 pt-5 pb-3">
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
        {created ? (
          <div className="space-y-4 px-5 pb-5">
            {created.link ? (
              <p className="rounded-lg bg-muted px-3 py-2 break-all select-text">
                {created.link}
              </p>
            ) : (
              <p>
                {intl.formatMessage({
                  id: "share_secret_lost_error",
                  defaultMessage:
                    "This link cannot be copied because the installation secret was lost.",
                })}
              </p>
            )}
            {(error || (modelsFailed && draft.kind === "ask")) && (
              <p role="alert">
                {intl.formatMessage({
                  id: "share_copy_error",
                  defaultMessage:
                    "Could not copy. Select the link and copy it manually.",
                })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => close(true)}>
                {intl.formatMessage({
                  id: "share_done_button",
                  defaultMessage: "Done",
                })}
              </Button>
              {created.link && (
                <Button onClick={() => void copy()} aria-label={copyLabel}>
                  {copied ? "✓" : copyLabel}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <form
            onSubmit={(event) => void submit(event)}
            className="flex min-h-0 flex-col"
          >
            <div className="min-h-0 space-y-4 overflow-x-hidden overflow-y-auto px-5 pb-1">
              {error && (
                <p role="alert">
                  {intl.formatMessage({
                    id: "share_error",
                    defaultMessage: "Something went wrong. Try again.",
                  })}
                </p>
              )}
              {(detailLoading || loadingModels) && (
                <p role="status" className="text-muted-foreground">
                  {intl.formatMessage({
                    id: "share_loading_status",
                    defaultMessage: "Loading…",
                  })}
                </p>
              )}
              {!detailLoading && !detailFailed && (
                <>
                  {shareId === undefined ? (
                    <fieldset className="flex gap-4">
                      <legend className="sr-only">
                        {intl.formatMessage({
                          id: "share_kind_label",
                          defaultMessage: "Link type",
                        })}
                      </legend>
                      {(["ask", "read"] as const).map((kind) => (
                        <label key={kind} className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="share-kind"
                            className="accent-foreground"
                            checked={draft.kind === kind}
                            onChange={() => set("kind", kind)}
                          />
                          {kind === "ask"
                            ? intl.formatMessage({
                                id: "share_kind_ask_label",
                                defaultMessage: "Q&A",
                              })
                            : intl.formatMessage({
                                id: "share_kind_read_label",
                                defaultMessage: "Read only",
                              })}
                        </label>
                      ))}
                    </fieldset>
                  ) : (
                    <p>
                      {draft.kind === "read"
                        ? intl.formatMessage({
                            id: "share_kind_read_label",
                            defaultMessage: "Read only",
                          })
                        : intl.formatMessage({
                            id: "share_kind_ask_label",
                            defaultMessage: "Q&A",
                          })}
                    </p>
                  )}
                  <ShareScopePicker
                    index={index}
                    marks={draft.marks}
                    onChange={(value) => set("marks", value)}
                  />
                  <label className="block space-y-1.5">
                    <span className="font-medium">{nameLabel}</span>
                    <Input
                      aria-label={nameLabel}
                      maxLength={80}
                      // Left empty, the link takes the name of what it shares.
                      placeholder={fallbackName}
                      value={draft.name}
                      onChange={(e) => set("name", e.target.value)}
                    />
                  </label>
                  {draft.kind === "ask" && models?.length === 0 && (
                    <p className="text-muted-foreground">
                      {intl.formatMessage({
                        id: "share_models_empty",
                        defaultMessage:
                          "Add a model connection in Text gen settings first.",
                      })}{" "}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          keepDraft(shareId, draft)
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
                  {draft.kind === "ask" && models && models.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="font-medium">{modelLabel}</span>
                      <Select
                        aria-label={modelLabel}
                        value={choice}
                        onChange={(e) => {
                          const at = e.target.value.indexOf(":")
                          setDraft((d) => ({
                            ...d,
                            connection: e.target.value.slice(0, at),
                            model: e.target.value.slice(at + 1),
                          }))
                        }}
                      >
                        <option value="" disabled>
                          {intl.formatMessage({
                            id: "share_connection_placeholder",
                            defaultMessage: "Choose a connection",
                          })}
                        </option>
                        {models.map((group) => (
                          <optgroup
                            key={group.connection_id}
                            label={group.connection_label}
                          >
                            {group.models.map((model) => (
                              <option
                                key={model}
                                value={`${group.connection_id}:${model}`}
                              >
                                {model}
                              </option>
                            ))}
                            {group.models.length === 0 && (
                              <option value={`${group.connection_id}:`}>
                                {group.connection_label}
                              </option>
                            )}
                          </optgroup>
                        ))}
                      </Select>
                      {typed && (
                        <Input
                          aria-label={modelNameLabel}
                          placeholder={modelNameLabel}
                          value={draft.model}
                          onChange={(e) => set("model", e.target.value)}
                        />
                      )}
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2 text-muted-foreground"
                    aria-expanded={more}
                    onClick={() => setMore(!more)}
                  >
                    {intl.formatMessage({
                      id: "share_more_options_button",
                      defaultMessage: "Options",
                    })}
                    <ChevronDownIcon
                      data-icon="inline-end"
                      className={more ? "rotate-180" : undefined}
                    />
                  </Button>
                  {more && (
                    <div className="space-y-4">
                      {draft.kind === "ask" && (
                        <>
                          <label className="flex items-center justify-between gap-3">
                            <span className="min-w-0">
                              {hideLabel}
                              <span className="block text-xs text-muted-foreground">
                                {intl.formatMessage({
                                  id: "share_hide_sources_body",
                                  defaultMessage:
                                    "No source list, file names or downloads. Cited passages still open.",
                                })}
                              </span>
                            </span>
                            <Switch
                              aria-label={hideLabel}
                              checked={draft.hide}
                              onCheckedChange={(checked) =>
                                set("hide", checked)
                              }
                            />
                          </label>
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-3">
                              <span>{answersLabel}</span>
                              <div className="w-44">
                                <Select
                                  aria-label={answersLabel}
                                  value={draft.answers}
                                  onChange={(e) =>
                                    set(
                                      "answers",
                                      e.target.value as ShareAnswerMode
                                    )
                                  }
                                >
                                  <option value="basic">
                                    {intl.formatMessage({
                                      id: "share_answer_mode_basic_label",
                                      defaultMessage: "Q&A",
                                    })}
                                  </option>
                                  <option value="agentic">
                                    {intl.formatMessage({
                                      id: "share_answer_mode_agentic_label",
                                      defaultMessage: "Agentic",
                                    })}
                                  </option>
                                  <option value="both">
                                    {intl.formatMessage({
                                      id: "share_answer_mode_both_label",
                                      defaultMessage: "Both",
                                    })}
                                  </option>
                                </Select>
                              </div>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {intl.formatMessage({
                                id: "share_answer_mode_body",
                                defaultMessage:
                                  "Agentic searches several times within these sources. It runs no code and creates no files.",
                              })}
                            </p>
                          </div>
                        </>
                      )}
                      <label className="flex items-center justify-between gap-3">
                        <span>{passwordLabel}</span>
                        <Switch
                          aria-label={passwordLabel}
                          checked={draft.passwordMode !== "none"}
                          onCheckedChange={(checked) =>
                            set("passwordMode", checked ? "set" : "none")
                          }
                        />
                      </label>
                      {draft.passwordMode === "keep" && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="-ml-2"
                          onClick={() => set("passwordMode", "set")}
                        >
                          {intl.formatMessage({
                            id: "share_change_password_button",
                            defaultMessage: "Change password",
                          })}
                        </Button>
                      )}
                      {draft.passwordMode === "set" && (
                        <Input
                          type="password"
                          autoComplete="new-password"
                          aria-label={passwordHint}
                          placeholder={passwordHint}
                          minLength={4}
                          maxLength={128}
                          value={draft.password}
                          onChange={(e) => set("password", e.target.value)}
                        />
                      )}
                      <label className="flex items-center justify-between gap-3">
                        <span>{downloadLabel}</span>
                        <Switch
                          aria-label={downloadLabel}
                          checked={
                            draft.download &&
                            (draft.kind === "read" || !draft.hide)
                          }
                          disabled={draft.kind === "ask" && draft.hide}
                          onCheckedChange={(checked) =>
                            set("download", checked)
                          }
                        />
                      </label>
                      {draft.kind === "read" && (
                        <p className="text-xs text-muted-foreground">
                          {intl.formatMessage({
                            id: "share_read_copy_body",
                            defaultMessage:
                              "Turning off downloads hides the button; readers can still copy text.",
                          })}
                        </p>
                      )}
                      <ExpiryField
                        value={draft.expiry}
                        onChange={(value) => set("expiry", value)}
                      />
                      {draft.kind === "ask" && (
                        <>
                          <label className="flex items-center justify-between gap-3">
                            <span>
                              {intl.formatMessage({
                                id: "share_daily_limit_label",
                                defaultMessage: "Questions per day",
                              })}
                            </span>
                            <Input
                              type="number"
                              min="1"
                              max="10000"
                              className="w-24 text-right"
                              value={draft.limit}
                              onChange={(e) => set("limit", e.target.value)}
                            />
                          </label>
                          <label className="block space-y-1.5">
                            <span>
                              {intl.formatMessage({
                                id: "share_instructions_label",
                                defaultMessage: "Answering instructions",
                              })}
                            </span>
                            <Textarea
                              className="max-h-32 resize-none"
                              maxLength={4000}
                              value={draft.instructions}
                              onChange={(e) =>
                                set("instructions", e.target.value)
                              }
                            />
                          </label>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 px-5 py-4">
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
                  (draft.kind === "ask" && loadingModels)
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

/** A date as a `datetime-local` field writes it, in the owner's time. */
function localInput(at: Date): string {
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16)
}

function ExpiryField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const label = intl.formatMessage({
    id: "share_expiry_label",
    defaultMessage: "Expires (optional)",
  })
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <span>{label}</span>
        <div className="w-44">
          <Select
            aria-label={label}
            value={value ? "date" : "never"}
            onChange={(e) => {
              const days = Number(e.target.value)
              if (e.target.value === "never") onChange("")
              else if (days > 0)
                onChange(localInput(new Date(Date.now() + days * 86_400_000)))
            }}
          >
            <option value="never">
              {intl.formatMessage({
                id: "share_expiry_never_label",
                defaultMessage: "Never",
              })}
            </option>
            {value && (
              <option value="date">
                {intl.formatMessage({
                  id: "share_expiry_date_label",
                  defaultMessage: "On a date",
                })}
              </option>
            )}
            {[1, 7, 30].map((days) => (
              <option key={days} value={days}>
                {intl.formatMessage(
                  {
                    id: "share_expiry_after_label",
                    defaultMessage:
                      "{days, plural, one {In # day} other {In # days}}",
                  },
                  { days }
                )}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {value && (
        <Input
          type="datetime-local"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  )
}
