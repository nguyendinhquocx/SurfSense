import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { ArrowLeftIcon } from "@/components/ui/icons"
import { CitationChunkText } from "@/features/chat/citation-chunk-text"
import { intl } from "@/i18n/intl"
import { getShareTurns, type ShareTurn } from "./api"
import { groupByGuest, type Conversation } from "./guest-conversations"

const when = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })

const guestLabel = (number: number) =>
  intl.formatMessage(
    { id: "share_guest_number_title", defaultMessage: "Guest {number}" },
    { number }
  )

export function ShareTurns({ shareId }: { shareId: number }) {
  const [turns, setTurns] = useState<ShareTurn[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    getShareTurns(shareId)
      .then((page) => {
        if (active) {
          setTurns(page.turns)
          setMore(page.has_more)
        }
      })
      .catch(() => {
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [shareId, retry])
  async function loadMore() {
    if (loading || turns.length === 0) return
    setLoading(true)
    setError(false)
    try {
      const page = await getShareTurns(shareId, turns[turns.length - 1].id)
      setTurns((current) => [...current, ...page.turns])
      setMore(page.has_more)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }
  const guests = groupByGuest(turns)
  const thread = guests
    .flatMap((guest) => guest.conversations)
    .find((conversation) => conversation.key === open)

  if (thread)
    return <Thread conversation={thread} onBack={() => setOpen(null)} />

  return (
    <div className="space-y-5 text-sm">
      {guests.map((guest) => (
        <section key={guest.number} className="space-y-1">
          <h3 className="font-medium">{guestLabel(guest.number)}</h3>
          {guest.conversations.map((conversation) => (
            <Button
              key={conversation.key}
              type="button"
              variant="ghost"
              className="-mx-2 flex h-auto w-[calc(100%+1rem)] min-w-0 flex-col items-start gap-0.5 px-2 py-1.5 font-normal"
              onClick={() => setOpen(conversation.key)}
            >
              <span className="w-full truncate text-left">
                {conversation.turns[0].question}
              </span>
              <span className="text-xs text-muted-foreground">
                {intl.formatMessage(
                  {
                    id: "share_questions_status",
                    defaultMessage: "{count} questions",
                  },
                  { count: conversation.turns.length }
                )}
                {" · "}
                {when(conversation.lastAt)}
              </span>
            </Button>
          ))}
        </section>
      ))}
      {!loading && !error && turns.length === 0 && (
        <p>
          {intl.formatMessage({
            id: "share_turn_empty",
            defaultMessage: "No conversations yet.",
          })}
        </p>
      )}
      {error && (
        <div role="alert">
          {intl.formatMessage({
            id: "share_turn_error",
            defaultMessage: "Could not load conversations.",
          })}{" "}
          <Button
            variant="ghost"
            onClick={() => {
              if (turns.length) return void loadMore()
              setLoading(true)
              setError(false)
              setRetry((n) => n + 1)
            }}
          >
            {intl.formatMessage({
              id: "share_retry_button",
              defaultMessage: "Try again",
            })}
          </Button>
        </div>
      )}
      {loading && (
        <p role="status" className="text-muted-foreground">
          {intl.formatMessage({
            id: "share_loading_status",
            defaultMessage: "Loading…",
          })}
        </p>
      )}
      {more && (
        <Button
          variant="ghost"
          disabled={loading}
          onClick={() => void loadMore()}
        >
          {intl.formatMessage({
            id: "share_load_more_button",
            defaultMessage: "Load more",
          })}
        </Button>
      )}
    </div>
  )
}

function Thread({
  conversation,
  onBack,
}: {
  conversation: Conversation
  onBack: () => void
}) {
  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeftIcon data-icon="inline-start" />
          {intl.formatMessage({
            id: "share_guests_back_button",
            defaultMessage: "All guests",
          })}
        </Button>
        <span className="text-muted-foreground">
          {guestLabel(conversation.guest)}
        </span>
      </div>
      {conversation.turns.map((turn) => (
        <article key={turn.id} className="min-w-0 space-y-2">
          <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">
            {turn.question}
          </p>
          {/* The passage numbers point into the guest's page, not this one. */}
          <CitationChunkText
            content={turn.answer.replace(/\s*\[citation:\d+\]/g, "")}
          />
          <p className="text-xs text-muted-foreground">
            {when(turn.created_at)}
            {turn.hidden &&
              ` · ${intl.formatMessage({
                id: "share_turn_hidden_status",
                defaultMessage: "Hidden from guest",
              })}`}
          </p>
        </article>
      ))}
    </div>
  )
}
