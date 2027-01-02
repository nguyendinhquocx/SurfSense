import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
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
  type AnswerMode,
} from "./api"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { DetailPanel } from "@/components/ui/detail-panel"
import { ResizeHandle } from "@/components/ui/resize-handle"
import { useTypeAnywhere } from "@/hooks/use-type-anywhere"
import {
  LayoutAlignLeftIcon,
  ArrowUp02Icon,
  DownloadIcon,
  File02Icon,
  Pdf01Icon,
  XIcon,
} from "@/components/ui/icons"
import { OverflowTooltip } from "@/components/ui/overflow-tooltip"
import {
  ComposerBox,
  ComposerColumn,
  ComposerControls,
  ComposerText,
} from "@/features/chat/composer-surface"
import { t } from "./messages"
import { ReadPage } from "./read-page"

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
// Below this the side columns become layers over the chat.
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 800)
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth <= 800)
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [])
  return narrow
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
  const [researching, setResearching] = useState(false)
  // Only a link offering both asks; otherwise the server takes its one.
  const [picked, setPicked] = useState<AnswerMode>("basic")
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
  const visibleTurns = turns.filter(
    (turn) =>
      currentConversation !== null &&
      (turn.conversation ?? "") === currentConversation
  )
  // As the owner's chat: centred until the conversation has something.
  const placement = visibleTurns.length === 0 && !pending ? "center" : "bottom"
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
  const narrow = useNarrow()
  // Two modes beside the text leave a phone no room to type: stack them under it.
  const layout = narrow && share?.modes?.length === 2 ? "center" : placement
  const drawer = useRef<HTMLElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const historyKey = useId()
  const pushLayer = (layer: "drawer" | "detail") => {
    if (window.innerWidth <= 800)
      history.pushState(
        { ...history.state, guestLayer: layer, guestKey: historyKey },
        ""
      )
  }
  const closeDrawer = useCallback(() => {
    if (
      history.state?.guestKey === historyKey &&
      history.state?.guestLayer === "drawer"
    )
      history.back()
    setSourceOpen(false)
    requestAnimationFrame(() => sourceTrigger.current?.focus())
  }, [historyKey])
  const closePanel = useCallback(() => {
    if (
      history.state?.guestKey === historyKey &&
      history.state?.guestLayer === "detail"
    )
      history.back()
    setPanel(null)
    setFile(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }, [historyKey])
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      const layer =
        event.state?.guestKey === historyKey ? event.state.guestLayer : null
      if (layer !== "detail") {
        setPanel(null)
        setFile(null)
      }
      if (!layer) setSourceOpen(false)
    }
    window.addEventListener("popstate", pop)
    return () => window.removeEventListener("popstate", pop)
  }, [historyKey])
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
      const [a, b] = await Promise.all([
        api.sources(),
        s.kind === "read" ? Promise.resolve([]) : api.turns(),
      ])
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
  const toLatest = useCallback(() => {
    requestAnimationFrame(() => {
      const box = conversation.current
      if (box) box.scrollTop = box.scrollHeight
    })
  }, [])
  useEffect(toLatest, [toLatest, turns, currentConversation, phase])
  useEffect(() => {
    if (sourceOpen) drawer.current?.focus()
  }, [sourceOpen])
  useEffect(() => {
    if (panel || file) detail.current?.focus({ preventScroll: true })
  }, [panel, file])
  function showConversation(id: string | null) {
    setCurrentConversation(id)
    if (sourceOpen) closeDrawer()
  }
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
      // A dialog over the panel takes its own Escape.
      const inDialog =
        e.target instanceof Element &&
        e.target.closest('[data-slot="dialog-content"]')
      if (e.key === "Escape" && !inDialog) {
        if (panel || file) closePanel()
        else if (sourceOpen) closeDrawer()
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [panel, file, sourceOpen, closeDrawer, closePanel])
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
        currentConversation || undefined,
        share && share.modes?.length > 1 ? picked : undefined
      )
      await readStream(response, (frame) => {
        if (frame.type === "accepted") {
          turnId = frame.turn_id as number
          setCurrentConversation(String(frame.conversation ?? ""))
          // Keep what was typed while the question was on its way.
          setText((typed) => (typed.trim() === question ? "" : typed))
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
        if (frame.type === "progress") setResearching(true)
        if (frame.type === "delta" || frame.type === "completed")
          setResearching(false)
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
      setResearching(false)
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
          <h1 className="text-lg font-semibold">{share?.name}</h1>
          <label className="text-sm font-medium" htmlFor="password">
            {t("password")}
          </label>
          <input
            id="password"
            className="rounded-xl border bg-card px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button
            variant="default"
            type="submit"
            disabled={pending || !password}
          >
            {pending ? t("loading") : t("unlock")}
          </Button>
          {error && <p role="alert">{error}</p>}
        </form>
      </main>
    )
  if (share?.kind === "read" && api)
    return <ReadPage api={api} share={share} sources={sources} onError={fail} />
  const widest = Math.max(280, Math.min(800, window.innerWidth - 640))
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
          aria-label={
            share?.hide_sources
              ? t("conversations")
              : `${t("sources")} (${sources.length})`
          }
          onClick={() => {
            if (sourceOpen) closeDrawer()
            else {
              pushLayer("drawer")
              setSourceOpen(true)
            }
          }}
          aria-expanded={sourceOpen}
        >
          {/* The drawer holds the conversations as well as the sources. */}
          <LayoutAlignLeftIcon />
        </Button>
      </header>
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-clip rounded-[16px] border bg-background shadow-sm">
        {sourceOpen && (
          <Button
            variant="bare"
            static
            type="button"
            aria-label={t("close")}
            className="absolute inset-0 z-20 bg-black/30 min-[801px]:hidden"
            onClick={closeDrawer}
          />
        )}
        <aside
          ref={drawer}
          tabIndex={-1}
          role={narrow && sourceOpen ? "dialog" : undefined}
          aria-modal={narrow && sourceOpen ? true : undefined}
          className={`flex w-[280px] shrink-0 flex-col gap-1 overflow-y-auto border-r bg-background p-3 outline-none max-[800px]:absolute max-[800px]:inset-y-0 max-[800px]:left-0 max-[800px]:z-30 max-[800px]:w-[min(320px,85vw)] max-[800px]:shadow-lg ${sourceOpen ? "max-[800px]:flex" : "max-[800px]:hidden"}`}
          aria-label={t("sources")}
        >
          {/* On a phone the header above the drawer already says where this is. */}
          <div className="mb-3 flex min-w-0 items-center gap-2 px-2 py-2 max-[800px]:mb-0 max-[800px]:py-0">
            <strong className="max-[800px]:hidden">Notebook</strong>
            <span
              className="min-w-0 truncate text-sm text-muted-foreground max-[800px]:hidden"
              title={share?.name}
            >
              {share?.name}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto shrink-0 min-[801px]:hidden"
              aria-label={t("close")}
              onClick={closeDrawer}
            >
              <XIcon />
            </Button>
          </div>
          <Button
            variant="ghost"
            className="w-full justify-start rounded-lg text-sm"
            disabled={pending}
            onClick={() => showConversation(null)}
          >
            {t("newConversation")}
          </Button>
          {conversations.map(([id, group]) => (
            <Button
              variant="ghost"
              key={id}
              className={`w-full justify-start overflow-hidden rounded-lg text-left text-sm ${currentConversation === id ? "bg-muted" : ""}`}
              aria-current={currentConversation === id ? "true" : undefined}
              disabled={pending}
              onClick={() => showConversation(id)}
            >
              <OverflowTooltip
                label={group[0].question}
                side="right"
                focusOwner="button"
                render={<span className="truncate">{group[0].question}</span>}
              />
            </Button>
          ))}
          {!share?.hide_sources && (
            <>
              <h2 className="mt-5 px-2 text-sm font-medium text-muted-foreground">
                {t("sources")}
              </h2>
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
                        <Button
                          variant="bare"
                          static
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 text-left text-sm"
                          aria-label={`${t("view")}: ${s.title}`}
                          onClick={(e) => {
                            trigger.current = e.currentTarget
                            if (!panel && !file) pushLayer("detail")
                            setPanel(null)
                            setFile(s)
                          }}
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <OverflowTooltip
                            label={s.title}
                            focusOwner="button"
                            render={
                              <span className="min-w-0 truncate">
                                {s.title}
                              </span>
                            }
                          />
                        </Button>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center gap-2 px-2 text-sm">
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <OverflowTooltip
                            label={s.title}
                            render={
                              <span className="min-w-0 truncate">
                                {s.title}
                              </span>
                            }
                          />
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
            </>
          )}
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className="min-h-0 flex-1 overflow-y-auto py-4"
            ref={conversation}
          >
            {visibleTurns.map((turn) => (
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
                      onRender={toLatest}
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
                {t(researching ? "researching" : "answering")}
              </p>
            )}
          </div>
          <ComposerColumn className="mb-4 w-[calc(100%-2rem)]">
            {error && (
              <p role="alert" className="mb-2 px-2 text-sm text-destructive">
                {error}
              </p>
            )}
            <ComposerBox placement={layout} render={<form onSubmit={ask} />}>
              <ComposerText
                ref={textarea}
                placement={layout}
                aria-label={t(share?.hide_sources ? "askHidden" : "ask")}
                placeholder={t(share?.hide_sources ? "askHidden" : "ask")}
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
              <ComposerControls
                className={cn(
                  layout === "center" ? "justify-end" : "shrink-0",
                  share?.modes?.length === 2 && "justify-between"
                )}
              >
                {share?.modes?.length === 2 && (
                  <div
                    role="group"
                    aria-label={t("modeLabel")}
                    className="flex gap-1"
                  >
                    {share.modes.map((mode) => (
                      <Button
                        key={mode}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn(
                          "rounded-lg",
                          picked === mode && "bg-muted"
                        )}
                        aria-pressed={picked === mode}
                        disabled={pending}
                        onClick={() => setPicked(mode)}
                      >
                        {t(mode)}
                      </Button>
                    ))}
                  </div>
                )}
                <Button
                  size="icon-lg"
                  className="rounded-xl"
                  type="submit"
                  aria-label={t("send")}
                  disabled={pending || !text.trim()}
                >
                  <ArrowUp02Icon />
                </Button>
              </ComposerControls>
            </ComposerBox>
          </ComposerColumn>
          {visibleTurns.length === 0 && !pending && (
            <div className="flex-1" aria-hidden="true" />
          )}
        </main>
        {(panel || file) && (
          <>
            <ResizeHandle
              side="end"
              value={Math.min(panelWidth, widest)}
              min={280}
              max={widest}
              label={t("resizePanel")}
              controls="guest-detail"
              onValueChange={setPanelWidth}
              onValueCommitted={keepPanelWidth}
              onReset={() => keepPanelWidth(380)}
              className="max-[800px]:hidden"
            />
            <div
              id="guest-detail"
              ref={detail}
              tabIndex={-1}
              role={narrow ? "dialog" : "region"}
              aria-modal={narrow ? true : undefined}
              aria-label={file?.title ?? t("citation")}
              className="h-full min-w-0 shrink-0 outline-none max-[800px]:fixed max-[800px]:inset-0 max-[800px]:z-40 max-[800px]:h-dvh max-[800px]:w-full!"
              style={{
                width: `min(${panelWidth}px, max(280px, calc(100% - 640px)))`,
              }}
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
                    data={
                      passage && share?.hide_sources
                        ? { ...passage, title: t("excerpt") }
                        : (passage ?? undefined)
                    }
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
