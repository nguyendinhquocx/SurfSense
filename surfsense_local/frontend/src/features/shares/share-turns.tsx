import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { intl } from "@/i18n/intl"
import { getShareTurns, type ShareTurn } from "./api"

export function ShareTurns({ shareId }: { shareId: number }) {
  const [turns, setTurns] = useState<ShareTurn[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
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
  return (
    <div className="space-y-4">
      {turns.map((turn) => (
        <article key={turn.id} className="space-y-2 text-sm break-words">
          <div className="text-muted-foreground">
            {turn.visitor} · {new Date(turn.created_at).toLocaleString()}
          </div>
          <p className="font-medium whitespace-pre-wrap">{turn.question}</p>
          <p className="whitespace-pre-wrap">{turn.answer}</p>
          {turn.hidden && (
            <p className="text-muted-foreground">
              {intl.formatMessage({
                id: "share_turn_hidden_status",
                defaultMessage: "Hidden from guest",
              })}
            </p>
          )}
        </article>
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
        <p role="status">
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
