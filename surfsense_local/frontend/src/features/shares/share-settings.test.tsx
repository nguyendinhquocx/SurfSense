import { cleanup, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { ShareSettings } from "./share-settings"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("confirms revocation and warns that conversation history is deleted", async () => {
  const link = {
    id: 1,
    name: "Research",
    link: "/s#token",
    enabled: true,
    expires_at: null,
    allow_download: false,
    has_password: false,
    daily_limit: 50,
    used_today: 0,
    last_used_at: null,
    source_count: 2,
    connection_id: 3,
    model_name: "m",
    model_available: true,
  }
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "DELETE"
      ? new Response(null, { status: 204 })
      : Response.json([link])
  )
  vi.stubGlobal("fetch", fetchMock)
  const user = userEvent.setup()
  render(<ShareSettings />)
  await user.click(await screen.findByRole("button", { name: "Revoke" }))
  expect(
    screen.getByText("The link and its conversation history will be deleted.")
  ).toBeTruthy()
  expect(
    fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")
  ).toBe(false)
})

it("says there is no link yet", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([]))
  )
  render(<ShareSettings />)
  expect(await screen.findByText("No links yet.")).toBeTruthy()
})
