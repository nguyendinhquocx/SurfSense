import { cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { ShareTurns } from "./share-turns"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const turn = (
  id: number,
  visitor_number: number,
  conversation: string,
  question: string,
  answer = "Answer"
) => ({
  id,
  visitor: "abc",
  visitor_number,
  conversation,
  question,
  answer,
  created_at: "2026-12-27T00:00:00Z",
  hidden: false,
})

it("keeps each guest and each of their conversations apart", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        turns: [
          turn(4, 1, "first", "follow-up"),
          turn(3, 2, "other", "from the second guest"),
          turn(2, 1, "next", "a new topic"),
          turn(1, 1, "first", "opening question", "**Bold** [citation:9]"),
        ],
        has_more: false,
      })
    )
  )
  const user = userEvent.setup()
  render(<ShareTurns shareId={1} />)

  const opened = await screen.findByRole("button", {
    name: /opening question/,
  })
  expect(opened.textContent).toContain("2 questions")
  expect(screen.getByText("Guest 1")).toBeTruthy()
  expect(screen.getByText("Guest 2")).toBeTruthy()
  expect(screen.getByRole("button", { name: /a new topic/ })).toBeTruthy()

  await user.click(opened)

  // Its own two questions in order, formatted, and nobody else's.
  expect(screen.getByText("follow-up")).toBeTruthy()
  expect(screen.queryByText("from the second guest")).toBeNull()
  expect(screen.queryByText("a new topic")).toBeNull()
  expect((await screen.findByText("Bold")).textContent).toBe("Bold")
  expect(document.body.textContent).not.toContain("citation:")
  expect(document.body.textContent).not.toContain("**")
  await user.click(screen.getByRole("button", { name: "All guests" }))
  expect(screen.getByText("Guest 2")).toBeTruthy()
})

it("shows a guest's question as plain text and loads older turns", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        turns: [turn(7, 1, "a", '<img src="https://evil.test/x">')],
        has_more: true,
      })
    )
    .mockResolvedValueOnce(
      Response.json({ turns: [turn(4, 2, "b", "Older")], has_more: false })
    )
  vi.stubGlobal("fetch", fetchMock)
  render(<ShareTurns shareId={1} />)

  expect(
    await screen.findByText('<img src="https://evil.test/x">')
  ).toBeTruthy()
  expect(document.querySelector("img")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Load more" }))
  await screen.findByText("Older")
  await waitFor(() => expect(fetchMock.mock.calls[1][0]).toContain("before=7"))
})
