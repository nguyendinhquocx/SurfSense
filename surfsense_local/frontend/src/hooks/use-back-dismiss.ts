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

function push() {
  history.pushState({ overlay: true }, "")
}

function onPop() {
  if (travelling) {
    travelling = false
    waiting.splice(0).forEach(push)
    return
  }
  const top = layers.pop()
  if (!top) return
  top.popped = true
  top.dismiss()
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
    else push()
    return () => {
      const at = layers.indexOf(layer)
      if (at >= 0) layers.splice(at, 1)
      const queued = waiting.indexOf(layer)
      if (queued >= 0) waiting.splice(queued, 1)
      else if (!layer.popped && ++owed === 1) queueMicrotask(giveBack)
    }
  }, [active])
}
