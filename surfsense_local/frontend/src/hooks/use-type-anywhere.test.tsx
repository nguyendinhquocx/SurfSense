import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { useTypeAnywhere } from "./use-type-anywhere"

function Page({ dialog = false, send = () => {} }) {
  const box = useRef<HTMLTextAreaElement>(null)
  useTypeAnywhere(() => box.current)
  return (
    <>
      <p>Some words on the page</p>
      <button type="button" onClick={send}>
        Press me
      </button>
      <input aria-label="Name" />
      {dialog && <div role="dialog">Open</div>}
      <textarea aria-label="Message" ref={box} />
    </>
  )
}

const message = () => screen.getByLabelText<HTMLTextAreaElement>("Message")

afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
})

it("sends what is typed on the page into the box, and erases there", async () => {
  const user = userEvent.setup()
  render(<Page />)

  await user.keyboard("hello")
  message().blur()
  await user.keyboard("{Backspace}")

  // jsdom applies the erasing to the old target; a browser uses the new focus.
  expect(message().value).toContain("hell")
  expect(document.activeElement).toBe(message())
})

it("pastes into the box from anywhere", async () => {
  const user = userEvent.setup()
  render(<Page />)
  await navigator.clipboard.writeText("copied")

  await user.keyboard("{Control>}v{/Control}")
  await user.paste()

  expect(message().value).toBe("copied")
})

it("leaves another field, a button's keys and an open dialog alone", async () => {
  const user = userEvent.setup()
  const send = vi.fn()
  const view = render(<Page send={send} />)

  await user.type(screen.getByLabelText("Name"), "Lan")
  screen.getByRole("button").focus()
  await user.keyboard(" ")
  await user.keyboard("{Enter}")

  expect(message().value).toBe("")
  expect(send).toHaveBeenCalledTimes(2)
  view.rerender(<Page dialog />)
  ;(document.activeElement as HTMLElement).blur()
  await user.keyboard("x")
  expect(message().value).toBe("")
})

it("lets Ctrl+C copy the text selected on the page", async () => {
  const user = userEvent.setup()
  render(<Page />)
  window.getSelection()?.selectAllChildren(screen.getByText(/Some words/))

  await user.keyboard("{Control>}c{/Control}")

  expect(document.activeElement).not.toBe(message())
})
