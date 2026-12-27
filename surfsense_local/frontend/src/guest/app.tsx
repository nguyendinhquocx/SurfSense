import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

const PdfViewer = lazy(() =>
  import("../features/file-viewers/pdf-viewer").then((module) => ({
    default: module.PdfViewer,
  }))
)
import {
  guestApi,
  GuestError,
  readStream,
  readToken,
  type Citation,
  type Passage,
  type Share,
  type Source,
  type Turn,
} from "./api"
import { Button } from "@/components/ui/button"
import { t } from "./messages"

type Api = ReturnType<typeof guestApi>
function errorText(error: unknown) {
  const code = error instanceof GuestError ? error.code : "unknown"
  if (code === "link_unavailable") return t("unavailable")
  if (code === "wrong_password") return t("wrong")
  if (code === "too_many_attempts") return t("attempts")
  if (code === "quota_exhausted") return t("quota")
  if (code === "busy") return t("busy")
  if (code === "model_unavailable" || code === "invalid") return t("model")
  return t("failure")
}
function Pdf({
  api,
  source,
  actions,
}: {
  api: Api
  source: Source
  actions: HTMLElement | null
}) {
  const load = useCallback(
    (signal: AbortSignal) => api.file(source.id, signal),
    [api, source.id]
  )
  return (
    <Suspense fallback={<p role="status">{t("loading")}</p>}>
      <PdfViewer
        url=""
        mimeType="application/pdf"
        sizeBytes={null}
        title={source.title}
        actionsContainer={actions}
        load={load}
      />
    </Suspense>
  )
}
function Answer({
  turn,
  open,
}: {
  turn: Turn
  open: (id: number, trigger: HTMLElement) => void
}) {
  const pieces = turn.answer.split(/(\[citation:\d+\])/g)
  return (
    <div className="answer">
      {pieces.map((part, i) => {
        const match = /^\[citation:(\d+)\]$/.exec(part)
        if (!match) return <span key={i}>{part}</span>
        const id = Number(match[1])
        const citation = turn.citations.find((c) => c.chunk_id === id)
        return citation ? (
          <Button
            variant="bare"
            static
            className="citation"
            key={i}
            onClick={(e) => open(id, e.currentTarget)}
            aria-label={`${t("citation")}: ${citation.title}`}
          >
            {citation.title}
          </Button>
        ) : null
      })}
    </div>
  )
}
export function App() {
  const [token] = useState(readToken)
  const api = useMemo(() => (token ? guestApi(token) : null), [token])
  const [share, setShare] = useState<Share | null>(null)
  const [phase, setPhase] = useState<
    "loading" | "password" | "ready" | "unavailable" | "failed"
  >("loading")
  const [password, setPassword] = useState("")
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const [sources, setSources] = useState<Source[]>([])
  const [turns, setTurns] = useState<Turn[]>([])
  const [currentConversation, setCurrentConversation] = useState<string | null>(
    null
  )
  const conversations = useMemo(() => {
    const groups = new Map<string, Turn[]>()
    for (const turn of turns) {
      const id = turn.conversation ?? ""
      const group = groups.get(id) ?? []
      group.push(turn)
      groups.delete(id)
      groups.set(id, group)
    }
    return [...groups.entries()].reverse()
  }, [turns])
  const [sourceOpen, setSourceOpen] = useState(false)
  const [panel, setPanel] = useState<{ turn: number; chunk: number } | null>(
    null
  )
  const [passage, setPassage] = useState<Passage | null>(null)
  const [file, setFile] = useState<Source | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const sourceTrigger = useRef<HTMLButtonElement>(null)
  const controller = useRef<AbortController | null>(null)
  const closePanel = () => {
    setPanel(null)
    setFile(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  const fail = (err: unknown) => {
    if (err instanceof GuestError && err.code === "link_unavailable")
      setPhase("unavailable")
    else if (err instanceof GuestError && err.code === "password_required")
      setPhase("password")
    else setError(errorText(err))
  }
  const load = useCallback(async () => {
    if (!api) return
    try {
      const s = await api.share()
      setShare(s)
      if (s.password_required && !s.unlocked) {
        setPhase("password")
        return
      }
      const [a, b] = await Promise.all([api.sources(), api.turns()])
      setSources(a)
      setTurns(b)
      setCurrentConversation(
        b.length ? (b[b.length - 1].conversation ?? "") : null
      )
      setPhase("ready")
    } catch (err) {
      if (err instanceof GuestError && err.code === "link_unavailable")
        setPhase("unavailable")
      else setPhase("failed")
    }
  }, [api])
  useEffect(() => {
    void Promise.resolve().then(load)
    return () => controller.current?.abort()
  }, [load])
  const panelClose = useRef<HTMLButtonElement>(null)
  const [pdfActions, setPdfActions] = useState<HTMLElement | null>(null)
  const conversation = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = conversation.current
    if (box) box.scrollTop = box.scrollHeight
  }, [turns, phase])
  const sourceClose = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (panel || file) panelClose.current?.focus()
  }, [panel, file])
  useEffect(() => {
    if (sourceOpen) sourceClose.current?.focus()
  }, [sourceOpen])
  useEffect(() => {
    if (!api || !panel) return
    const c = new AbortController()
    void api
      .passage(panel.turn, panel.chunk, c.signal)
      .then(setPassage)
      .catch((e) => {
        if (!c.signal.aborted) fail(e)
      })
    return () => c.abort()
  }, [api, panel])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (panel || file) closePanel()
        else if (sourceOpen) {
          setSourceOpen(false)
          requestAnimationFrame(() => sourceTrigger.current?.focus())
        }
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [panel, file, sourceOpen])
  async function unlock(e: React.FormEvent) {
    e.preventDefault()
    if (!api || pending) return
    setPending(true)
    setError("")
    try {
      await api.unlock(password)
      setPassword("")
      await load()
    } catch (err) {
      fail(err)
    } finally {
      setPending(false)
    }
  }
  async function ask(e: React.FormEvent) {
    e.preventDefault()
    const question = text.trim()
    if (!question || !api || pending) return
    setPending(true)
    setError("")
    const abort = new AbortController()
    controller.current = abort
    let turnId: number | null = null
    let completed = false
    let failed = false
    try {
      const response = await api.ask(
        question,
        abort.signal,
        currentConversation || undefined
      )
      await readStream(response, (frame) => {
        if (frame.type === "accepted") {
          turnId = frame.turn_id as number
          setCurrentConversation(String(frame.conversation ?? ""))
          setText("")
          setTurns((prev) => [
            ...prev,
            {
              id: turnId!,
              question,
              answer: "",
              citations: [],
              ending: null,
              created_at: frame.created_at as string,
              conversation: String(frame.conversation ?? ""),
            },
          ])
        }
        if (frame.type === "error") {
          failed = true
          throw new GuestError(String(frame.code))
        }
        if (frame.type === "completed") completed = true
        if (turnId !== null)
          setTurns((prev) =>
            prev.map((turn) =>
              turn.id !== turnId
                ? turn
                : {
                    ...turn,
                    answer:
                      frame.type === "delta"
                        ? turn.answer + String(frame.text)
                        : frame.type === "completed"
                          ? String(frame.text)
                          : turn.answer,
                    citations:
                      frame.type === "citations"
                        ? (frame.items as Citation[])
                        : turn.citations,
                  }
            )
          )
      })
      if (!completed || failed) throw new GuestError("model_unavailable")
    } catch (err) {
      if (!abort.signal.aborted) {
        setText((typed) => typed || question)
        if (turnId !== null)
          setTurns((prev) => prev.filter((turn) => turn.id !== turnId))
        fail(err)
      }
    } finally {
      setPending(false)
      controller.current = null
    }
  }
  async function download(source: Source) {
    if (!api) return
    try {
      const response = await api.file(source.id, new AbortController().signal)
      const url = URL.createObjectURL(await response.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = source.title
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      fail(err)
    }
  }
  if (!token)
    return (
      <main className="center">
        <h1>{t("invite")}</h1>
      </main>
    )
  if (phase === "loading")
    return (
      <main className="center" role="status">
        {t("loading")}
      </main>
    )
  if (phase === "unavailable")
    return (
      <main className="center">
        <h1>{t("unavailable")}</h1>
      </main>
    )
  if (phase === "failed")
    return (
      <main className="center">
        <p>{t("failure")}</p>
        <Button
          variant="bare"
          static
          onClick={() => {
            setPhase("loading")
            void load()
          }}
        >
          {t("retry")}
        </Button>
      </main>
    )
  if (phase === "password")
    return (
      <main className="center">
        <form className="unlock" onSubmit={unlock}>
          <h1>{share?.name}</h1>
          <label htmlFor="password">{t("password")}</label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button
            variant="bare"
            static
            type="submit"
            disabled={pending || !password}
          >
            {pending ? t("loading") : t("unlock")}
          </Button>
          {error && <p role="alert">{error}</p>}
        </form>
      </main>
    )
  return (
    <div className="shell">
      <header>
        <strong>Notebook</strong>
        <span>{share?.name}</span>
        <Button
          variant="bare"
          static
          ref={sourceTrigger}
          className="drawer-toggle"
          onClick={() => setSourceOpen(!sourceOpen)}
          aria-expanded={sourceOpen}
        >
          {t("sources")} ({sources.length})
        </Button>
      </header>
      <div className="layout">
        <aside
          className={sourceOpen ? "sources open" : "sources"}
          aria-label={t("sources")}
        >
          <Button
            variant="bare"
            static
            disabled={pending}
            onClick={() => setCurrentConversation(null)}
          >
            {t("newConversation")}
          </Button>
          {conversations.map(([id, group]) => (
            <Button
              variant="bare"
              static
              key={id}
              disabled={pending}
              onClick={() => setCurrentConversation(id)}
            >
              {group[0].question}
            </Button>
          ))}
          <div className="panel-head">
            <h2>{t("sources")}</h2>
            <Button
              variant="bare"
              static
              ref={sourceClose}
              className="drawer-close"
              onClick={() => {
                setSourceOpen(false)
                sourceTrigger.current?.focus()
              }}
            >
              {t("close")}
            </Button>
          </div>
          {sources.length === 0 ? (
            <p>{t("noSources")}</p>
          ) : (
            sources.map((s) => (
              <div className="source" key={s.id}>
                <span>{s.title}</span>
                {share?.allow_download && (
                  <div>
                    {s.mime_type === "application/pdf" && (
                      <Button
                        variant="bare"
                        static
                        onClick={(e) => {
                          trigger.current = e.currentTarget
                          setFile(s)
                        }}
                      >
                        {t("view")}
                      </Button>
                    )}
                    <Button
                      variant="bare"
                      static
                      onClick={() => void download(s)}
                    >
                      {t("download")}
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </aside>
        <main className="chat">
          <div className="conversation" ref={conversation}>
            {turns
              .filter(
                (turn) =>
                  currentConversation !== null &&
                  (turn.conversation ?? "") === currentConversation
              )
              .map((turn) => (
                <article key={turn.id}>
                  <p className="question">{turn.question}</p>
                  <Answer
                    turn={turn}
                    open={(chunk, element) => {
                      trigger.current = element
                      setPassage(null)
                      setError("")
                      setPanel({ turn: turn.id, chunk })
                    }}
                  />
                </article>
              ))}
            {pending && <p role="status">{t("answering")}</p>}
          </div>
          <form className="composer" onSubmit={ask}>
            <textarea
              aria-label={t("ask")}
              placeholder={t("ask")}
              maxLength={4000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}
            />
            <Button
              variant="bare"
              static
              type="submit"
              disabled={pending || !text.trim()}
            >
              {t("send")}
            </Button>
            {error && <p role="alert">{error}</p>}
          </form>
        </main>
        {(panel || file) && (
          <aside
            className="detail"
            role="dialog"
            aria-label={file?.title ?? t("citation")}
          >
            <div className="panel-head">
              <h2>{file?.title ?? passage?.title ?? t("citation")}</h2>
              <div className="panel-actions">
                {file && <div ref={setPdfActions} />}
                <Button
                  variant="bare"
                  static
                  ref={panelClose}
                  onClick={closePanel}
                >
                  {t("close")}
                </Button>
              </div>
            </div>
            {file && api ? (
              <Pdf api={api} source={file} actions={pdfActions} />
            ) : passage ? (
              passage.chunks.map((chunk) => (
                <p
                  className={chunk.id === panel?.chunk ? "cited" : ""}
                  key={chunk.id}
                >
                  {chunk.content}
                </p>
              ))
            ) : (
              <p>{error || t("loading")}</p>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
