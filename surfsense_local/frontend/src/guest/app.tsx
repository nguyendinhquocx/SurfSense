import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PdfViewer } from '../features/file-viewers/pdf-viewer'
import { guestApi, GuestError, readStream, readToken, type Citation, type Passage, type Share, type Source, type Turn } from './api'
import { t } from './messages'

type Api = ReturnType<typeof guestApi>
function errorText(error: unknown) {
  const code = error instanceof GuestError ? error.code : 'unknown'
  if (code === 'link_unavailable') return t('unavailable')
  if (code === 'wrong_password') return t('wrong')
  if (code === 'too_many_attempts') return t('attempts')
  if (code === 'quota_exhausted') return t('quota')
  if (code === 'busy') return t('busy')
  return t('model')
}
function Pdf({ api, source }: { api: Api; source: Source }) {
  const load = useCallback((signal: AbortSignal) => api.file(source.id, signal), [api, source.id])
  return <PdfViewer url="" mimeType="application/pdf" sizeBytes={null} title={source.title} actionsContainer={null} load={load} />
}
function Answer({ turn, open }: { turn: Turn; open: (id: number, trigger: HTMLElement) => void }) {
  const pieces = turn.answer.split(/(\[citation:\d+\])/g)
  return <div className="answer">{pieces.map((part, i) => {
    const match = /^\[citation:(\d+)\]$/.exec(part)
    if (!match) return <span key={i}>{part}</span>
    const id = Number(match[1]); const citation = turn.citations.find(c => c.chunk_id === id)
    return citation ? <button className="citation" key={i} onClick={e => open(id, e.currentTarget)} aria-label={`${t('citation')}: ${citation.title}`}>{citation.title}</button> : null
  })}</div>
}
export function App() {
  const [token] = useState(readToken)
  const api = useMemo(() => token ? guestApi(token) : null, [token])
  const [share, setShare] = useState<Share | null>(null)
  const [phase, setPhase] = useState<'loading' | 'password' | 'ready' | 'unavailable' | 'failed'>('loading')
  const [password, setPassword] = useState(''); const [text, setText] = useState('')
  const [error, setError] = useState(''); const [pending, setPending] = useState(false)
  const [sources, setSources] = useState<Source[]>([]); const [turns, setTurns] = useState<Turn[]>([])
  const [sourceOpen, setSourceOpen] = useState(false)
  const [panel, setPanel] = useState<{ turn: number; chunk: number } | null>(null)
  const [passage, setPassage] = useState<Passage | null>(null)
  const [file, setFile] = useState<Source | null>(null)
  const trigger = useRef<HTMLElement | null>(null); const sourceTrigger = useRef<HTMLButtonElement>(null)
  const controller = useRef<AbortController | null>(null)
  const closePanel = () => { setPanel(null); setFile(null); requestAnimationFrame(() => trigger.current?.focus()) }
  const fail = (err: unknown) => { if (err instanceof GuestError && err.code === 'link_unavailable') setPhase('unavailable'); else if (err instanceof GuestError && err.code === 'password_required') setPhase('password'); else setError(errorText(err)) }
  const load = useCallback(async () => {
    if (!api) return
    setPhase('loading'); setError('')
    try {
      const s = await api.share(); setShare(s)
      if (s.password_required && !s.unlocked) { setPhase('password'); return }
      const [a, b] = await Promise.all([api.sources(), api.turns()]); setSources(a); setTurns(b); setPhase('ready')
    } catch (err) { if (err instanceof GuestError && err.code === 'link_unavailable') setPhase('unavailable'); else setPhase('failed') }
  }, [api])
  useEffect(() => { void load(); return () => controller.current?.abort() }, [load])
  useEffect(() => {
    if (!api || !panel) return
    const c = new AbortController(); setPassage(null); setError('')
    void api.passage(panel.turn, panel.chunk, c.signal).then(setPassage).catch(e => { if (!c.signal.aborted) fail(e) })
    return () => c.abort()
  }, [api, panel])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (panel || file) closePanel(); else if (sourceOpen) { setSourceOpen(false); requestAnimationFrame(() => sourceTrigger.current?.focus()) } } }
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key)
  }, [panel, file, sourceOpen])
  async function unlock(e: React.FormEvent) { e.preventDefault(); if (!api || pending) return; setPending(true); setError(''); try { await api.unlock(password); setPassword(''); await load() } catch (err) { fail(err) } finally { setPending(false) } }
  async function ask(e: React.FormEvent) {
    e.preventDefault(); const question = text.trim(); if (!question || !api || pending) return
    setPending(true); setError(''); const abort = new AbortController(); controller.current = abort
    let turnId: number | null = null; let completed = false; let failed = false
    try {
      const response = await api.ask(question, abort.signal)
      await readStream(response, frame => {
        if (frame.type === 'accepted') { turnId = frame.turn_id as number; setTurns(prev => [...prev, { id: turnId!, question, answer: '', citations: [], ending: null, created_at: frame.created_at as string }]) }
        if (frame.type === 'error') { failed = true; throw new GuestError(String(frame.code)) }
        if (frame.type === 'completed') completed = true
        if (turnId !== null) setTurns(prev => prev.map(turn => turn.id !== turnId ? turn : { ...turn, answer: frame.type === 'delta' ? turn.answer + String(frame.text) : frame.type === 'completed' ? String(frame.text) : turn.answer, citations: frame.type === 'citations' || frame.type === 'citation-catalog' ? frame.items as Citation[] : turn.citations }))
      })
      if (!completed || failed) throw new GuestError('model_unavailable')
      setText('')
    } catch (err) { if (!abort.signal.aborted) { if (turnId !== null) setTurns(prev => prev.filter(turn => turn.id !== turnId)); fail(err) } } finally { setPending(false); controller.current = null }
  }
  async function download(source: Source) {
    if (!api) return
    try { const response = await api.file(source.id, new AbortController().signal); const url = URL.createObjectURL(await response.blob()); const a = document.createElement('a'); a.href = url; a.download = source.title; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) } catch (err) { fail(err) }
  }
  if (!token) return <main className="center"><h1>{t('invite')}</h1></main>
  if (phase === 'loading') return <main className="center" role="status">{t('loading')}</main>
  if (phase === 'unavailable') return <main className="center"><h1>{t('unavailable')}</h1></main>
  if (phase === 'failed') return <main className="center"><p>{t('failure')}</p><button onClick={() => void load()}>{t('retry')}</button></main>
  if (phase === 'password') return <main className="center"><form className="unlock" onSubmit={unlock}><h1>{share?.name}</h1><label htmlFor="password">{t('password')}</label><input id="password" type="password" value={password} onChange={e => setPassword(e.target.value)} /><button disabled={pending || !password}>{pending ? t('loading') : t('unlock')}</button>{error && <p role="alert">{error}</p>}</form></main>
  return <div className="shell"><header><strong>Notebook</strong><span>{share?.name}</span><button ref={sourceTrigger} onClick={() => setSourceOpen(!sourceOpen)} aria-expanded={sourceOpen}>{t('sources')} ({sources.length})</button></header>
    <div className="layout"><aside className={sourceOpen ? 'sources open' : 'sources'} aria-label={t('sources')}><div className="panel-head"><h2>{t('sources')}</h2><button onClick={() => { setSourceOpen(false); sourceTrigger.current?.focus() }}>{t('close')}</button></div>{sources.length === 0 ? <p>{t('noSources')}</p> : sources.map(s => <div className="source" key={s.id}><span>{s.title}</span>{share?.allow_download && <div>{s.mime_type === 'application/pdf' && <button onClick={e => { trigger.current = e.currentTarget; setFile(s) }}>{t('view')}</button>}<button onClick={() => void download(s)}>{t('download')}</button></div>}</div>)}</aside>
    <main className="chat"><div className="conversation">{turns.map(turn => <article key={turn.id}><p className="question">{turn.question}</p><Answer turn={turn} open={(chunk, element) => { trigger.current = element; setPanel({ turn: turn.id, chunk }) }} /></article>)}{pending && <p role="status">{t('answering')}</p>}</div><form className="composer" onSubmit={ask}><textarea aria-label={t('ask')} placeholder={t('ask')} maxLength={4000} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} /><button disabled={pending || !text.trim()}>{t('send')}</button>{error && <p role="alert">{error}</p>}</form></main>
    {(panel || file) && <aside className="detail" role="dialog" aria-label={file?.title ?? t('citation')}><div className="panel-head"><h2>{file?.title ?? passage?.title ?? t('citation')}</h2><button onClick={closePanel}>{t('close')}</button></div>{file && api ? <Pdf api={api} source={file} /> : passage ? passage.chunks.map(chunk => <p className={chunk.id === panel?.chunk ? 'cited' : ''} key={chunk.id}>{chunk.content}</p>) : <p>{error || t('loading')}</p>}</aside>}</div></div>
}
