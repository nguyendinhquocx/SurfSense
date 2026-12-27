import { cleanup, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SourcesPanel } from "@/features/sources/sources-panel"
import { indexSources } from "@/features/sources/tree/source-index"
import { ShareSettings } from "./share-settings"

const documents = [
  {
    id: 3,
    title: "Paper",
    folder_id: 1,
    status: "ready" as const,
    document_type: "FILE" as const,
    mime_type: null,
    error_message: null,
    created_at: "",
    updated_at: "",
  },
]
const index = indexSources(
  [{ id: 1, parent_id: null, name: "Library" }],
  documents
)
const models = [
  { connection_id: 7, connection_label: "Provider", models: ["model"] },
]
const shared = {
  id: 9,
  name: "Research",
  enabled: true,
  expires_at: null,
  scope: {
    folder_ids: [],
    excluded_folder_ids: [],
    document_ids: [3],
    excluded_document_ids: [],
  },
}

function stub(links: unknown[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/shares/models")) return Response.json(models)
      if (url.endsWith("/shares/9")) return Response.json(shared)
      return Response.json(links)
    })
  )
}

const noop = () => {}

function panel(
  ticked: number[],
  extra: { onOpenShares?: () => void; onOpenShareModels?: () => void } = {}
) {
  return (
    <TooltipProvider>
      <SourcesPanel
        documents={documents}
        index={index}
        selectedDocumentIds={ticked}
        highlightedDocumentId={null}
        isLoading={false}
        isDeleting={false}
        error={null}
        onOpen={noop}
        onReveal={noop}
        onRetry={noop}
        onCancel={noop}
        onDelete={noop}
        onDeleteSelected={noop}
        onSelectionChange={noop}
        onToggleAll={noop}
        onOpenShares={extra.onOpenShares ?? noop}
        onOpenShareModels={extra.onOpenShareModels ?? noop}
      />
    </TooltipProvider>
  )
}

const shareBox = () =>
  within(screen.getByRole("dialog"))
    .getByRole("checkbox", { name: "Paper" })
    .getAttribute("aria-checked")

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("starts empty from the header whatever the chat has ticked, and returns focus", async () => {
  stub()
  const user = userEvent.setup()
  const view = render(panel([3]))
  const button = screen.getByRole("button", { name: "Share" })
  await user.click(button)
  await screen.findByLabelText("Model")
  expect(shareBox()).toBe("false")
  await user.click(
    within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Paper" })
  )
  view.rerender(panel([]))
  expect(shareBox()).toBe("true")
  await user.click(screen.getByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(button))
})

it("preselects the row it was opened from and returns focus to that row's menu", async () => {
  stub()
  const user = userEvent.setup()
  render(panel([]))
  const trigger = screen.getByRole("button", { name: "Actions for Paper" })
  await user.click(trigger)
  await user.click(await screen.findByRole("menuitem", { name: "Share" }))
  await screen.findByLabelText("Model")
  expect(shareBox()).toBe("true")
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

it("marks shared sources, naming the link and opening the management section", async () => {
  stub([shared])
  const onOpenShares = vi.fn()
  render(panel([], { onOpenShares }))
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Shared in: Research. Manage links",
    })
  )
  expect(await screen.findByText("Research")).toBeTruthy()
  await userEvent.click(screen.getByRole("menuitem", { name: "Manage links" }))
  expect(onOpenShares).toHaveBeenCalledOnce()
})

it("closes itself when sending the owner to model settings", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([]))
  )
  const onOpenShareModels = vi.fn()
  const user = userEvent.setup()
  render(panel([], { onOpenShareModels }))
  await user.click(screen.getByRole("button", { name: "Share" }))
  await user.click(
    await screen.findByRole("button", { name: "Open Text gen settings" })
  )
  expect(onOpenShareModels).toHaveBeenCalledOnce()
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("changing chat ticks does not change the edit dialog", async () => {
  const link = {
    ...shared,
    link: "https://guest.test/s#abc",
    instructions: "",
    allow_download: false,
    has_password: false,
    daily_limit: 50,
    used_today: 0,
    last_used_at: null,
    source_count: 1,
    connection_id: 7,
    model_name: "model",
    model_available: true,
    scope: { ...shared.scope, document_ids: [] },
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/shares/models")) return Response.json(models)
      if (url.endsWith("/shares/9")) return Response.json(link)
      if (url.endsWith("/shares")) return Response.json([link])
      if (url.includes("/documents")) return Response.json(documents)
      return Response.json([])
    })
  )
  const both = (ticked: number[]) => (
    <>
      {panel(ticked)}
      <ShareSettings />
    </>
  )
  const user = userEvent.setup()
  const view = render(both([]))
  const edit = await screen.findByRole("button", { name: "Edit" })
  await waitFor(() => expect(edit).toHaveProperty("disabled", false))
  await user.click(edit)
  await screen.findByDisplayValue("Research")
  expect(shareBox()).toBe("false")
  view.rerender(both([3]))
  expect(shareBox()).toBe("false")
})
