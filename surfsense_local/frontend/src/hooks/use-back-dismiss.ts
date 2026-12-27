import { useEffect, useRef } from "react"

// What covers the screen, newest last. Each holds one history entry, so the
// browser's Back closes it instead of leaving the app.
type Layer = { dismiss: () => void; popped: boolean }

const layers: Layer[] = []
// Entries to give back, gathered so layers closing together travel once.
let owed = 0
let travelling = false
// Opened while that travel was still on its way: pushed when it lands.
const waiting: Layer[] = []
let listening = false
// Entries from before a reload carry another one, and count as no layer.
const PAGE = Math.random().toString(36).slice(2)

// Each entry says how deep it is, so Back, Forward and entries left over
// from before a reload can be told apart.
function push(layer: Layer) {
  const overlay = layers.indexOf(layer) + 1
  history.pushState({ overlay, page: PAGE }, "")
}

function onPop(event: PopStateEvent) {
  if (travelling) {
    travelling = false
    waiting.splice(0).forEach(push)
    return
  }
  const depth: number = event.state?.page === PAGE ? event.state.overlay : 0
  if (depth > layers.length) {
    // Forward, onto an entry whose layer is gone: step back off it.
    travelling = true
    history.go(layers.length - depth)
    return
  }
  while (layers.length > depth) {
    const top = layers.pop()!
    top.popped = true
    top.dismiss()
  }
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented) return
  // A dialog or menu on top takes its own Escape.
  const owned = '[role="dialog"],[role="alertdialog"],[role="menu"]'
  if (event.target instanceof Element && event.target.closest(owned)) return
  layers.at(-1)?.dismiss()
}

function giveBack() {
  const count = owed
  owed = 0
  travelling = true
  history.go(-count)
}

/** While `active`, Back and Escape call `dismiss`. */
export function useBackDismiss(active: boolean, dismiss: () => void) {
  const latest = useRef(dismiss)
  useEffect(() => {
    latest.current = dismiss
  })
  useEffect(() => {
    if (!active) return
    if (!listening) {
      listening = true
      window.addEventListener("popstate", onPop)
      window.addEventListener("keydown", onKey)
    }
    const layer: Layer = { dismiss: () => latest.current(), popped: false }
    layers.push(layer)
    if (owed || travelling) waiting.push(layer)
    else push(layer)
    return () => {
      const at = layers.indexOf(layer)
      if (at >= 0) layers.splice(at, 1)
      const queued = waiting.indexOf(layer)
      if (queued >= 0) waiting.splice(queued, 1)
      else if (!layer.popped && ++owed === 1) queueMicrotask(giveBack)
    }
  }, [active])
}
