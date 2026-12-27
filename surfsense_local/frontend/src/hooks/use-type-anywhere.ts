import { useEffect, useRef } from "react"

const EDITABLE =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]'
// While one is open the keys are its own.
const LAYERS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]'
// Space presses these; it is not typing there.
const PRESSABLE =
  'button, a[href], summary, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="treeitem"], [role="option"], [role="separator"]'

function meantForTheBox(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest(EDITABLE)) return false
  if (document.querySelector(LAYERS)) return false

  const key = event.key
  // An input method composing Vietnamese reports no character yet.
  if (key === "Process") return true
  const command = event.ctrlKey || event.metaKey
  if (event.altKey && !event.getModifierState("AltGraph")) return false
  if (command && !event.getModifierState("AltGraph")) {
    const letter = key.toLowerCase()
    if (letter === "v") return true
    // Text selected on the page is what these are about.
    if (letter === "a" || letter === "c" || letter === "x")
      return window.getSelection()?.isCollapsed !== false
    return false
  }
  if (key === "Backspace" || key === "Delete") return true
  if (key === " ") return !target?.closest(PRESSABLE)
  return key.length === 1
}

function caretToEnd(box: HTMLElement) {
  if (!box.isContentEditable) return
  const selection = window.getSelection()
  if (!selection || box.contains(selection.anchorNode)) return
  const range = document.createRange()
  range.selectNodeContents(box)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * Typing, pasting and erasing anywhere on the page go to the message box, as in
 * a chat app. The key is not handled here: focusing the box during keydown is
 * enough for the browser to deliver it there.
 */
export function useTypeAnywhere(findBox: () => HTMLElement | null) {
  const latest = useRef(findBox)
  useEffect(() => {
    latest.current = findBox
  })
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!meantForTheBox(event)) return
      const box = latest.current()
      if (!box || box.closest("[inert], [hidden]")) return
      box.focus({ preventScroll: true })
      caretToEnd(box)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])
}
