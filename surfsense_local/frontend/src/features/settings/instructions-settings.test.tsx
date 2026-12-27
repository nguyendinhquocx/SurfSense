import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { ThemeProvider } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SettingsDialog } from "@/features/settings/settings-dialog"
import { render } from "@/test-utils"

function InstructionsHarness({
  onOpenChange = () => undefined,
}: {
  onOpenChange?: (open: boolean) => void
} = {}) {
  return (
    <ThemeProvider>
      <TooltipProvider>
        <SettingsDialog
          open
          section="instructions"
          onOpenChange={onOpenChange}
          onSectionChange={() => undefined}
          onModelSelected={() => undefined}
        />
      </TooltipProvider>
    </ThemeProvider>
  )
}

function OverflowLockHarness() {
  const [open, setOpen] = useState(true)
  return (
    <ThemeProvider>
      <TooltipProvider>
        <SettingsDialog
          open={open}
          section="instructions"
          onOpenChange={setOpen}
          onSectionChange={() => undefined}
          onModelSelected={() => undefined}
        />
        {!open ? (
          <Button type="button" onClick={() => setOpen(true)}>
            Reopen settings
          </Button>
        ) : null}
      </TooltipProvider>
    </ThemeProvider>
  )
}

function respond(path: string, init?: RequestInit): Response {
  if (path === "/license/status")
    return Response.json({
      state: "none",
      plan: null,
      email: null,
      expiry: null,
      max_users: null,
      firm: null,
      jobs: [],
      licensing: false,
    })
  if (path === "/settings/instructions") {
    if (init?.method === "PUT")
      return Response.json(JSON.parse(String(init.body)))
    return Response.json({ basic: "", agentic: "" })
  }
  return Response.json([])
}

function mockInstructionsApi(
  handler: (path: string, init?: RequestInit) => Response | Promise<Response>
) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      handler(String(input), init)
    )
  )
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  })
})

afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 160))
  document.documentElement.style.overflowX = ""
  document.body.style.overflowX = ""
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Settings Instructions", () => {
  it("caps both instruction fields at 10,000 characters", async () => {
    mockInstructionsApi(respond)
    render(<InstructionsHarness />)

    const basic = await screen.findByRole("textbox", { name: "Basic" })
    const agentic = screen.getByRole("textbox", { name: "Agentic" })

    expect((basic as HTMLTextAreaElement).maxLength).toBe(10_000)
    expect((agentic as HTMLTextAreaElement).maxLength).toBe(10_000)
  })

  it("asks before Escape and keeps the draft when the user continues editing", async () => {
    mockInstructionsApi(respond)
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<InstructionsHarness onOpenChange={onOpenChange} />)

    const basic = await screen.findByRole("textbox", { name: "Basic" })
    await user.type(basic, "Keep this draft")
    await user.keyboard("{Escape}")

    expect(await screen.findByRole("alertdialog")).toBeTruthy()
    const shortcut = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(basic, shortcut)
    expect(shortcut.defaultPrevented).toBe(true)
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([path, init]) =>
            String(path) === "/settings/instructions" && init?.method === "PUT"
        )
    ).toBe(false)
    await user.click(screen.getByRole("button", { name: "Keep editing" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    expect((basic as HTMLTextAreaElement).value).toBe("Keep this draft")
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it("asks before a backdrop close and discards only after confirmation", async () => {
    mockInstructionsApi(respond)
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<InstructionsHarness onOpenChange={onOpenChange} />)

    await user.type(
      await screen.findByRole("textbox", { name: "Basic" }),
      "Draft"
    )
    const backdrop = document.querySelector('[data-slot="dialog-overlay"]')
    expect(backdrop).toBeTruthy()
    await user.click(backdrop!)
    expect(await screen.findByRole("alertdialog")).toBeTruthy()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    await user.click(screen.getByRole("button", { name: "Discard changes" }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it.each(["close button", "Escape", "backdrop"])(
    "restores both document overflow values after closing by %s and can reopen",
    async (path) => {
      mockInstructionsApi(respond)
      const user = userEvent.setup()
      document.documentElement.style.overflowX = "scroll"
      document.body.style.overflowX = "clip"
      const rootBefore = document.documentElement.style.overflowX
      const bodyBefore = document.body.style.overflowX
      render(<OverflowLockHarness />)
      await screen.findByRole("textbox", { name: "Basic" })
      expect(document.documentElement.style.overflowX).toBe("hidden")
      expect(document.body.style.overflowX).toBe("hidden")

      if (path === "close button") {
        await user.click(screen.getByRole("button", { name: "Close" }))
      } else {
        const basic = screen.getByRole("textbox", { name: "Basic" })
        await user.type(basic, "Unsaved")
        if (path === "Escape") {
          await user.keyboard("{Escape}")
        } else {
          await user.click(
            document.querySelector('[data-slot="dialog-overlay"]')!
          )
        }
        await screen.findByRole("alertdialog")
        await user.click(
          screen.getByRole("button", { name: "Discard changes" })
        )
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      await waitFor(() => {
        expect(document.documentElement.style.overflowX).toBe(rootBefore)
        expect(document.body.style.overflowX).toBe(bodyBefore)
      })
      await user.click(screen.getByRole("button", { name: "Reopen settings" }))
      await screen.findByRole("textbox", { name: "Basic" })
      expect(document.documentElement.style.overflowX).toBe("hidden")
      expect(document.body.style.overflowX).toBe("hidden")
      await user.click(screen.getByRole("button", { name: "Close" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      await waitFor(() => {
        expect(document.documentElement.style.overflowX).toBe(rootBefore)
        expect(document.body.style.overflowX).toBe(bodyBefore)
      })
    }
  )

  it("restores both overflow values when Settings unmounts while open", async () => {
    mockInstructionsApi(respond)
    document.documentElement.style.overflowX = "scroll"
    document.body.style.overflowX = "clip"
    const rootBefore = document.documentElement.style.overflowX
    const bodyBefore = document.body.style.overflowX
    const { unmount } = render(<OverflowLockHarness />)
    await screen.findByRole("textbox", { name: "Basic" })

    expect(document.documentElement.style.overflowX).toBe("hidden")
    expect(document.body.style.overflowX).toBe("hidden")
    unmount()

    await waitFor(() => {
      expect(document.documentElement.style.overflowX).toBe(rootBefore)
      expect(document.body.style.overflowX).toBe(bodyBefore)
    })
  })

  it("retains the draft after a failed Save and retries it", async () => {
    let saves = 0
    mockInstructionsApi((path, init) => {
      if (path === "/settings/instructions" && init?.method === "PUT") {
        saves += 1
        if (saves === 1)
          return Response.json({ detail: "temporary failure" }, { status: 503 })
      }
      return respond(path, init)
    })
    const user = userEvent.setup()
    render(<InstructionsHarness />)

    const basic = await screen.findByRole("textbox", { name: "Basic" })
    await user.type(basic, "Keep after failure")
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(await screen.findByRole("alert")).toBeTruthy()
    expect((basic as HTMLTextAreaElement).value).toBe("Keep after failure")
    await user.click(screen.getByRole("button", { name: "Retry" }))
    await waitFor(() => expect(saves).toBe(2))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    expect((basic as HTMLTextAreaElement).value).toBe("Keep after failure")
  })

  it.each([
    ["Ctrl+S", true, false],
    ["Cmd+S", false, true],
  ])(
    "saves with %s and prevents the browser save action",
    async (_name, ctrlKey, metaKey) => {
      mockInstructionsApi(respond)
      const user = userEvent.setup()
      render(<InstructionsHarness />)

      const basic = await screen.findByRole("textbox", { name: "Basic" })
      await user.type(basic, "Save this")
      const shortcut = new KeyboardEvent("keydown", {
        key: "s",
        ctrlKey,
        metaKey,
        bubbles: true,
        cancelable: true,
      })
      fireEvent(basic, shortcut)

      expect(shortcut.defaultPrevented).toBe(true)
      await waitFor(() => {
        expect(
          vi
            .mocked(fetch)
            .mock.calls.some(
              ([path, init]) =>
                String(path) === "/settings/instructions" &&
                init?.method === "PUT"
            )
        ).toBe(true)
      })
    }
  )

  it("does not close the modal while Save is in flight", async () => {
    let finishSave!: (response: Response) => void
    const inFlight = new Promise<Response>((resolve) => {
      finishSave = resolve
    })
    mockInstructionsApi((path, init) => {
      if (path === "/settings/instructions" && init?.method === "PUT")
        return inFlight
      return respond(path, init)
    })
    const user = userEvent.setup()
    render(<InstructionsHarness />)

    const basic = await screen.findByRole("textbox", { name: "Basic" })
    await user.type(basic, "Do not interrupt this save")
    await user.click(screen.getByRole("button", { name: "Save" }))
    expect(await screen.findByRole("button", { name: "Saving" })).toBeTruthy()
    expect(
      (screen.getByRole("button", { name: "General" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    await user.keyboard("{Escape}")
    expect(screen.getByRole("dialog")).toBeTruthy()
    expect(screen.queryByRole("alertdialog")).toBeNull()

    finishSave(
      Response.json({ basic: "Do not interrupt this save", agentic: "" })
    )
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Saving" })).toBeNull()
    )
    expect(
      (screen.getByRole("button", { name: "General" }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
    expect(screen.getByRole("dialog")).toBeTruthy()
  })
})
