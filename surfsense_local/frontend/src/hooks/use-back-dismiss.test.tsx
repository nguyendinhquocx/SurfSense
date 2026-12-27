import { afterEach, describe, expect, it } from "vitest"
import { useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"

import { render } from "@/test-utils"

import { useBackDismiss } from "./use-back-dismiss"

function Layers() {
  const [outer, setOuter] = useState(false)
  const [inner, setInner] = useState(false)
  useBackDismiss(outer, () => setOuter(false))
  useBackDismiss(inner, () => setInner(false))
  return (
    <>
      <p>
        {outer ? "drawer" : "-"} {inner ? "page" : "-"}
      </p>
      <button onClick={() => setOuter(true)}>drawer</button>
      <button onClick={() => setInner(true)}>page</button>
      <button
        onClick={() => {
          setOuter(false)
          setInner(false)
        }}
      >
        all
      </button>
    </>
  )
}

const shown = () => screen.getByRole("paragraph").textContent
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))
// jsdom travels its history asynchronously.
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)))

async function back() {
  act(() => history.back())
  await settle()
}

afterEach(cleanup)

describe("useBackDismiss", () => {
  it("closes the newest layer first on Back", async () => {
    render(<Layers />)
    click("drawer")
    click("page")

    await back()
    await waitFor(() => expect(shown()).toBe("drawer -"))
    await back()
    await waitFor(() => expect(shown()).toBe("- -"))
  })

  it("does not take Forward for another Back", async () => {
    render(<Layers />)
    click("drawer")
    click("page")
    await back()

    act(() => history.forward())
    await settle()
    await settle()

    expect(shown()).toBe("drawer -")
    await back()
    await waitFor(() => expect(shown()).toBe("- -"))
  })

  it("closes on Back over an entry left from before a reload", async () => {
    render(<Layers />)
    history.pushState({ overlay: 1, page: "before" }, "")
    click("drawer")

    await back()

    await waitFor(() => expect(shown()).toBe("- -"))
  })

  it("closes on Escape and gives its history entry back", async () => {
    render(<Layers />)
    history.replaceState({ here: true }, "")
    click("drawer")

    fireEvent.keyDown(window, { key: "Escape" })
    await settle()

    expect(shown()).toBe("- -")
    expect(history.state).toEqual({ here: true })
  })

  it("gives back two entries when two layers close together", async () => {
    render(<Layers />)
    history.replaceState({ here: true }, "")
    click("drawer")
    click("page")

    click("all")
    await settle()

    expect(history.state).toEqual({ here: true })
  })
})
