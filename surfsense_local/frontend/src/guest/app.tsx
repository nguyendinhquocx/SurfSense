import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"

const Answer = lazy(() => import("./answer"))
const CitationPanelView = lazy(() =>
  import("../features/chat/citation-panel-view").then((module) => ({
    default: module.CitationPanelView,
  }))
)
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
import { DetailPanel } from "@/components/ui/detail-panel"
import { ResizeHandle } from "@/components/ui/resize-handle"
import { useTypeAnywhere } from "@/hooks/use-type-anywhere"
import { DownloadIcon, File02Icon, Pdf01Icon } from "@/components/ui/icons"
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
export function App() {
  const [token] = useState(readToken)
  const api = useMemo(() => (token ? guestApi(token) : null), [token])
  const [share, setShare] = useState<Share | null>(null)
  const [phase, setPhase] = useState<
    "loading" | "password" | "ready" | "unavailable" | "failed"
  >("loading")
  const [password, setPassword] = useState("")
  const [text, setText] = useState("")
  const textarea = useRef<HTMLTextAreaElement>(null)
  useTypeAnywhere(() => textarea.current)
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
  const [panelWidth, setPanelWidth] = useState(() => {
    const saved = Number(localStorage.getItem("guest-detail-width"))
    return Number.isFinite(saved) && saved >= 280 ? Math.min(saved, 800) : 380
  })
  const keepPanelWidth = (width: number) => {
    setPanelWidth(width)
    localStorage.setItem("guest-detail-width", String(width))
  }
  const trigger = useRef<HTMLElement | null>(null)
  const sourceTrigger = useRef<HTMLButtonElement>(null)
  const controller = useRef<AbortController | null>(null)
  const historyKey = useRef(`guest-${Math.random().toString(36).slice(2)}`)
  const pushLayer = (layer: "drawer" | "detail") => {
    if (window.innerWidth <= 800)
      history.pushState(
        { ...history.state, guestLayer: layer, guestKey: historyKey.current },
        ""
      )
  }
  const closeDrawer = () => {
    if (
      history.state?.guestKey === historyKey.current &&
      history.state?.guestLayer === "drawer"
    )
      history.back()
    setSourceOpen(false)
    requestAnimationFrame(() => sourceTrigger.current?.focus())
  }
  const closePanel = () => {
    if (
      history.state?.guestKey === historyKey.current &&
      history.state?.guestLayer === "detail"
    )
      history.back()
    setPanel(null)
    setFile(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      const layer =
        event.state?.guestKey === historyKey.current
          ? event.state.guestLayer
          : null
      if (layer !== "detail") {
        setPanel(null)
        setFile(null)
      }
      if (!layer) setSourceOpen(false)
    }
    window.addEventListener("popstate", pop)
    return () => window.removeEventListener("popstate", pop)
  }, [])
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
  const [pdfActions, setPdfActions] = useState<HTMLElement | null>(null)
  const conversation = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = conversation.current
    if (box) box.scrollTop = box.scrollHeight
  }, [turns, phase])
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
        else if (sourceOpen) closeDrawer()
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
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center">
        <h1>{t("invite")}</h1>
      </main>
    )
  if (phase === "loading")
    return (
      <main
        className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center"
        role="status"
      >
        {t("loading")}
      </main>
    )
  if (phase === "unavailable")
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center">
        <h1>{t("unavailable")}</h1>
      </main>
    )
  if (phase === "failed")
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center">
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
      <main className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center">
        <form
          className="grid w-full max-w-xs gap-3 text-left"
          onSubmit={unlock}
        >
          <h1>{share?.name}</h1>
          <label htmlFor="password">{t("password")}</label>
          <input
            id="password"
            className="rounded-xl border bg-card px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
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
    <div className="flex h-dvh min-w-0 flex-col bg-app-shell p-2">
      <header className="flex min-w-0 items-center gap-2 px-2 py-1 min-[801px]:hidden">
        <strong>Notebook</strong>
        <span className="min-w-0 flex-1 truncate">{share?.name}</span>
        <Button
          variant="bare"
          static
          ref={sourceTrigger}
          className="shrink-0"
          onClick={() => {
            if (sourceOpen) closeDrawer()
            else {
              pushLayer("drawer")
              setSourceOpen(true)
            }
          }}
          aria-expanded={sourceOpen}
        >
          {t("sources")} ({sources.length})
        </Button>
      </header>
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-[16px] border bg-background shadow-sm">
        {sourceOpen && (
          <button
            type="button"
            aria-label={t("close")}
            className="absolute inset-0 z-20 bg-black/30 min-[801px]:hidden"
            onClick={closeDrawer}
          />
        )}
        <aside
          className={`flex w-[280px] shrink-0 flex-col gap-1 overflow-y-auto border-r bg-background p-3 max-[800px]:absolute max-[800px]:inset-y-0 max-[800px]:left-0 max-[800px]:z-30 max-[800px]:w-[min(320px,85vw)] max-[800px]:shadow-lg ${sourceOpen ? "max-[800px]:flex" : "max-[800px]:hidden"}`}
          aria-label={t("sources")}
        >
          <div className="mb-3 flex min-w-0 items-center gap-2 px-2 py-2">
            <strong>Notebook</strong>
            <span
              className="min-w-0 truncate text-sm text-muted-foreground"
              title={share?.name}
            >
              {share?.name}
            </span>
          </div>
          <Button
            variant="bare"
            static
            className="w-full justify-start rounded-lg text-sm"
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
              className="w-full justify-start overflow-hidden rounded-lg text-left text-sm"
              title={group[0].question}
              disabled={pending}
              onClick={() => setCurrentConversation(id)}
            >
              <span className="truncate">{group[0].question}</span>
            </Button>
          ))}
          <div className="mt-5 flex items-center justify-between px-2">
            <h2 className="text-sm font-medium text-muted-foreground">
              {t("sources")}
            </h2>
            <Button
              variant="bare"
              static
              className="min-[801px]:hidden"
              onClick={closeDrawer}
            >
              {t("close")}
            </Button>
          </div>
          {sources.length === 0 ? (
            <p>{t("noSources")}</p>
          ) : (
            sources.map((s) => {
              const previewable =
                share?.allow_download && s.mime_type === "application/pdf"
              const Icon =
                s.mime_type === "application/pdf" ? Pdf01Icon : File02Icon
              return (
                <div
                  key={s.id}
                  className="group/source flex h-9 min-w-0 items-center rounded-lg focus-within:bg-muted hover:bg-muted"
                >
                  {previewable ? (
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 text-left text-sm"
                      title={s.title}
                      aria-label={`${t("view")}: ${s.title}`}
                      onClick={(e) => {
                        trigger.current = e.currentTarget
                        if (!panel && !file) pushLayer("detail")
                        setPanel(null)
                        setFile(s)
                      }}
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">{s.title}</span>
                    </button>
                  ) : (
                    <div
                      className="flex min-w-0 flex-1 items-center gap-2 px-2 text-sm"
                      title={s.title}
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">{s.title}</span>
                    </div>
                  )}
                  {share?.allow_download && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 opacity-0 group-hover/source:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                      aria-label={`${t("download")}: ${s.title}`}
                      title={t("download")}
                      onClick={() => void download(s)}
                    >
                      <DownloadIcon />
                    </Button>
                  )}
                </div>
              )
            })
          )}
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className="min-h-0 flex-1 overflow-y-auto py-4"
            ref={conversation}
          >
            {turns
              .filter(
                (turn) =>
                  currentConversation !== null &&
                  (turn.conversation ?? "") === currentConversation
              )
              .map((turn) => (
                <article
                  key={turn.id}
                  className="mx-auto w-full max-w-2xl min-w-0 px-6 max-[800px]:px-4"
                >
                  <div className="flex justify-end py-3">
                    <p className="max-w-[78%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm leading-6 whitespace-pre-wrap text-primary-foreground">
                      {turn.question}
                    </p>
                  </div>
                  <div className="min-w-0 py-4">
                    <Suspense fallback={null}>
                      <Answer
                        turn={turn}
                        streaming={pending && turn.id === turns.at(-1)?.id}
                        open={(chunk, element) => {
                          trigger.current = element
                          if (!panel && !file) pushLayer("detail")
                          setFile(null)
                          setPassage(null)
                          setError("")
                          setPanel({ turn: turn.id, chunk })
                        }}
                      />
                    </Suspense>
                  </div>
                </article>
              ))}
            {pending && (
              <p
                role="status"
                className="mx-auto max-w-2xl px-6 text-sm text-muted-foreground"
              >
                {t("answering")}
              </p>
            )}
          </div>
          <form
            className="relative mx-auto mb-4 flex w-[calc(100%-2rem)] max-w-2xl items-end rounded-2xl border bg-card p-1.5 shadow-sm"
            onSubmit={ask}
          >
            <textarea
              ref={textarea}
              className="min-h-14 min-w-0 flex-1 resize-none bg-transparent px-3 py-3 text-sm outline-none"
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
              variant="default"
              size="sm"
              type="submit"
              disabled={pending || !text.trim()}
            >
              {t("send")}
            </Button>
            {error && (
              <p
                role="alert"
                className="absolute bottom-full left-2 mb-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
          </form>
        </main>
        {(panel || file) && (
          <>
            <ResizeHandle
              side="end"
              value={panelWidth}
              min={280}
              max={Math.max(280, Math.min(800, window.innerWidth - 560))}
              label={t("resizePanel")}
              controls="guest-detail"
              onValueChange={setPanelWidth}
              onValueCommitted={keepPanelWidth}
              onReset={() => keepPanelWidth(380)}
              className="max-[800px]:hidden"
            />
            <div
              id="guest-detail"
              role="dialog"
              aria-label={file?.title ?? t("citation")}
              className="h-full min-w-0 shrink-0 max-[800px]:fixed max-[800px]:inset-0 max-[800px]:z-40 max-[800px]:h-dvh max-[800px]:w-full!"
              style={{ width: `min(${panelWidth}px, calc(100% - 520px))` }}
            >
              {file && api ? (
                <DetailPanel
                  title={file.title}
                  ariaLabel={file.title}
                  closeLabel={t("close")}
                  onClose={closePanel}
                  flush
                  actions={<div ref={setPdfActions} />}
                >
                  <Pdf api={api} source={file} actions={pdfActions} />
                </DetailPanel>
              ) : panel ? (
                <Suspense fallback={<p>{t("loading")}</p>}>
                  <CitationPanelView
                    chunkId={panel.chunk}
                    data={passage ?? undefined}
                    isLoading={!passage && !error}
                    error={error || undefined}
                    onClose={closePanel}
                  />
                </Suspense>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
