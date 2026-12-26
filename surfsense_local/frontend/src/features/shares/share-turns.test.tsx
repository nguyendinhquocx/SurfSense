import { cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { ShareTurns } from "./share-turns"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("shows guest messages as plain text and loads older turns", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        turns: [
          {
            id: 7,
            visitor: "abc",
            question: '<img src="https://evil.test/x">',
            answer: "<b>hello</b>",
            created_at: "2026-12-27T00:00:00Z",
            hidden: false,
          },
        ],
        has_more: true,
      })
    )
    .mockResolvedValueOnce(
      Response.json({
        turns: [
          {
            id: 4,
            visitor: "def",
            question: "Older",
            answer: "Answer",
            created_at: "2026-12-26T00:00:00Z",
            hidden: true,
          },
        ],
        has_more: false,
      })
    )
  vi.stubGlobal("fetch", fetchMock)
  render(<ShareTurns shareId={1} />)
  expect(
    await screen.findByText('<img src="https://evil.test/x">')
  ).toBeTruthy()
  expect(document.querySelector("img")).toBeNull()
  expect(screen.getByText("<b>hello</b>")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Load more" }))
  await screen.findByText("Older")
  await waitFor(() => expect(fetchMock.mock.calls[1][0]).toContain("before=7"))
})
