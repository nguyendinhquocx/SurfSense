import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { SettingsSection } from "@/features/settings/settings-section"
import { intl } from "@/i18n/intl"
import { deleteShare, listShares, updateShare, type ShareRead } from "./api"
import { ShareTurns } from "./share-turns"
import { ShareDialog } from "./share-dialog"
import { sharesChanged } from "./use-shared-marks"
import { listDocuments } from "@/features/sources/api"
import { listFolders } from "@/features/sources/tree/folders-api"
import {
  indexSources,
  type SourceIndex,
} from "@/features/sources/tree/source-index"

export function ShareSettings({
  workspaceId = 1,
  onOpenModels = () => undefined,
}: {
  workspaceId?: number
  onOpenModels?: () => void
}) {
  const [links, setLinks] = useState<ShareRead[] | null>(null)
  const [error, setError] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [revoke, setRevoke] = useState<ShareRead | null>(null)
  const [view, setView] = useState<ShareRead | null>(null)
  const [copied, setCopied] = useState<number | null>(null)
  const [reload, setReload] = useState(0)
  const [editId, setEditId] = useState<number | null>(null)
  const [index, setIndex] = useState<SourceIndex | null>(null)
  useEffect(() => {
    let active = true
    Promise.all([listFolders(workspaceId), listDocuments(workspaceId)])
      .then(([folders, documents]) => {
        if (active) setIndex(indexSources(folders, documents))
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [workspaceId])
  useEffect(() => {
    let active = true
    listShares()
      .then((result) => {
        if (active) setLinks(result)
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [reload])
  async function toggle(link: ShareRead) {
    if (pending) return
    setPending(true)
    setError(false)
    try {
      const next = await updateShare(link.id, { enabled: !link.enabled })
      setLinks(
        (items) =>
          items?.map((item) => (item.id === link.id ? next : item)) ?? null
      )
      sharesChanged()
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  async function remove() {
    if (!revoke || pending) return
    setPending(true)
    setError(false)
    try {
      await deleteShare(revoke.id)
      setLinks(
        (items) => items?.filter((item) => item.id !== revoke.id) ?? null
      )
      setRevoke(null)
      sharesChanged()
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  async function copy(link: ShareRead) {
    if (!link.link) return
    try {
      await navigator.clipboard.writeText(link.link)
      setCopyFailed(false)
      setCopied(link.id)
      window.setTimeout(
        () => setCopied((current) => (current === link.id ? null : current)),
        2000
      )
    } catch {
      setCopyFailed(true)
    }
  }
  const title = intl.formatMessage({
    id: "share_settings_title",
    defaultMessage: "Links",
  })
  return (
    <SettingsSection
      title={view?.name ?? title}
      back={view ? { label: title, onClick: () => setView(null) } : undefined}
    >
      {view ? (
        <ShareTurns key={view.id} shareId={view.id} />
      ) : (
        <div className="space-y-5">
          {error && (
            <p role="alert">
              {intl.formatMessage({
                id: "share_error",
                defaultMessage: "Something went wrong. Try again.",
              })}{" "}
              <Button
                variant="ghost"
                onClick={() => {
                  setError(false)
                  setReload((n) => n + 1)
                }}
              >
                {intl.formatMessage({
                  id: "share_retry_button",
                  defaultMessage: "Try again",
                })}
              </Button>
            </p>
          )}
          {copyFailed && (
            <p role="alert">
              {intl.formatMessage({
                id: "share_copy_error",
                defaultMessage:
                  "Could not copy. Select the link and copy it manually.",
              })}
            </p>
          )}
          {!links && !error && (
            <p role="status">
              {intl.formatMessage({
                id: "share_loading_status",
                defaultMessage: "Loading…",
              })}
            </p>
          )}
          {links?.length === 0 && (
            <p>
              {intl.formatMessage({
                id: "share_empty",
                defaultMessage: "No links yet.",
              })}
            </p>
          )}
          {links?.map((link) => (
            <article key={link.id} className="space-y-2 text-sm">
              <h3 className="font-medium break-words">{link.name}</h3>
              <p className="text-muted-foreground">
                {link.kind === "read"
                  ? intl.formatMessage({
                      id: "share_kind_read_label",
                      defaultMessage: "Read only",
                    })
                  : intl.formatMessage(
                      {
                        id: "share_usage_status",
                        defaultMessage:
                          "{sources} sources · {used}/{limit} questions today",
                      },
                      {
                        sources: link.source_count,
                        used: link.used_today,
                        limit: link.daily_limit,
                      }
                    )}
                {link.kind !== "read" &&
                  link.answer_mode === "agentic" &&
                  ` · ${intl.formatMessage({
                    id: "share_mode_agentic_status",
                    defaultMessage: "Agentic",
                  })}`}
                {link.kind !== "read" &&
                  link.answer_mode === "both" &&
                  ` · ${intl.formatMessage({
                    id: "share_mode_both_status",
                    defaultMessage: "Q&A and Agentic",
                  })}`}
                {link.hide_sources &&
                  ` · ${intl.formatMessage({
                    id: "share_sources_hidden_status",
                    defaultMessage: "Sources hidden",
                  })}`}
              </p>
              {link.kind !== "read" && !link.model_available && (
                <p>
                  {intl.formatMessage({
                    id: "share_model_unavailable_status",
                    defaultMessage: "Model unavailable",
                  })}
                </p>
              )}
              {link.link ? (
                <p className="break-all select-text">{link.link}</p>
              ) : (
                <p>
                  {intl.formatMessage({
                    id: "share_secret_lost_error",
                    defaultMessage:
                      "This link cannot be copied because the installation secret was lost.",
                  })}
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                {link.link && (
                  <Button variant="ghost" onClick={() => void copy(link)}>
                    {copied === link.id
                      ? "✓"
                      : intl.formatMessage({
                          id: "share_copy_button",
                          defaultMessage: "Copy",
                        })}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() => void toggle(link)}
                >
                  {link.enabled
                    ? intl.formatMessage({
                        id: "share_pause_button",
                        defaultMessage: "Pause",
                      })
                    : intl.formatMessage({
                        id: "share_enable_button",
                        defaultMessage: "Enable",
                      })}
                </Button>
                <Button
                  variant="ghost"
                  disabled={!index}
                  onClick={() => setEditId(link.id)}
                >
                  {intl.formatMessage({
                    id: "share_edit_button",
                    defaultMessage: "Edit",
                  })}
                </Button>
                {link.kind !== "read" && (
                  <Button variant="ghost" onClick={() => setView(link)}>
                    {intl.formatMessage({
                      id: "share_view_turns_button",
                      defaultMessage: "View conversations",
                    })}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setRevoke(link)}
                >
                  {intl.formatMessage({
                    id: "share_revoke_button",
                    defaultMessage: "Revoke",
                  })}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      {editId !== null && index && (
        <ShareDialog
          open
          index={index}
          shareId={editId}
          onClose={() => setEditId(null)}
          onOpenModels={onOpenModels}
          onSaved={() => {
            sharesChanged()
            setReload((n) => n + 1)
          }}
        />
      )}
      <AlertDialog
        open={revoke !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setRevoke(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {intl.formatMessage({
                id: "share_revoke_title",
                defaultMessage: "Revoke link?",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {intl.formatMessage({
                id: "share_revoke_body",
                defaultMessage:
                  "The link and its conversation history will be deleted.",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>
              {intl.formatMessage({
                id: "share_cancel_button",
                defaultMessage: "Cancel",
              })}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault()
                void remove()
              }}
            >
              {intl.formatMessage({
                id: "share_revoke_button",
                defaultMessage: "Revoke",
              })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}
