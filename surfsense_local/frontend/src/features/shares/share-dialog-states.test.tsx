import { cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { indexSources } from "@/features/sources/tree/source-index"
import { ShareDialog } from "./share-dialog"

const folders = [
  { id: 1, parent_id: null, name: "Library" },
  { id: 2, parent_id: 1, name: "Folder" },
]
const docs = [
  {
    id: 3,
    title: "File",
    folder_id: 2,
    status: "ready" as const,
    document_type: "FILE" as const,
    mime_type: null,
    error_message: null,
    created_at: "",
    updated_at: "",
  },
]
const index = indexSources(folders, docs)
const model = [
  { connection_id: 7, connection_label: "Provider", models: ["model"] },
]
const detail = {
  id: 9,
  workspace_id: 4,
  name: "Saved",
  link: "https://guest.test/s#secret",
  enabled: true,
  expires_at: null,
  allow_download: false,
  has_password: true,
  daily_limit: 50,
  used_today: 0,
  last_used_at: null,
  source_count: 1,
  connection_id: 7,
  model_name: "model",
  model_available: true,
  instructions: "",
  scope: {
    folder_ids: [2],
    excluded_folder_ids: [],
    document_ids: [],
    excluded_document_ids: [3],
  },
}

// The edit dialog reads the link's own tree; anything else gets `other`.
function answer(url: string, other: unknown) {
  if (url.endsWith("/workspaces/4/folders")) return Response.json(folders)
  if (url.includes("/workspaces/4/documents")) return Response.json(docs)
  return Response.json(url.endsWith("/models") ? model : other)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("opens model settings when no API-key connection exists", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([]))
  )
  const openModels = vi.fn()
  render(
    <ShareDialog
      open
      index={index}
      onClose={() => {}}
      onOpenModels={openModels}
    />
  )
  expect(
    await screen.findByText(
      "Add an API-key connection in Text gen settings first."
    )
  ).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Open Text gen settings" })
  )
  expect(openModels).toHaveBeenCalledOnce()
})

it("loads the saved scope and cancel does not patch", async () => {
  const fetchMock = vi.fn<
    (url: string, init?: RequestInit) => Promise<Response>
  >(async (url) => answer(url, detail))
  vi.stubGlobal("fetch", fetchMock)
  const close = vi.fn()
  const user = userEvent.setup()
  render(
    <ShareDialog
      open
      index={index}
      shareId={9}
      onClose={close}
      onOpenModels={() => {}}
    />
  )
  await screen.findByDisplayValue("Saved")
  expect(
    screen.getByRole("checkbox", { name: "File" }).getAttribute("aria-checked")
  ).toBe("false")
  await user.clear(screen.getByLabelText("Name"))
  await user.type(screen.getByLabelText("Name"), "Changed")
  await user.click(screen.getByRole("button", { name: "Cancel" }))
  expect(close).toHaveBeenCalledOnce()
  expect(
    fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")
  ).toBe(false)
})

it("offers no save when the saved link cannot be loaded", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/models")
        ? Response.json(model)
        : new Response(null, { status: 500 })
    )
  )
  render(
    <ShareDialog
      open
      index={index}
      shareId={9}
      onClose={() => {}}
      onOpenModels={() => {}}
    />
  )
  await screen.findByRole("alert")
  expect(screen.queryByRole("checkbox", { name: "Folder" })).toBeNull()
  expect(
    (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled
  ).toBe(true)
})

async function createLink(link: string | null) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json({ ...detail, link }, { status: 201 })
      : Response.json(model)
  )
  vi.stubGlobal("fetch", fetchMock)
  const user = userEvent.setup()
  render(
    <ShareDialog
      open
      index={index}
      onClose={() => {}}
      onOpenModels={() => {}}
    />
  )
  await user.click(await screen.findByRole("checkbox", { name: "Folder" }))
  await user.type(screen.getByLabelText("Name"), "Draft")
  await user.click(screen.getByRole("button", { name: "Create link" }))
  await screen.findByRole("button", { name: "Done" })
  return { user, fetchMock }
}

it("creates with safe defaults, copies the link as given and shows a tick", async () => {
  const { user, fetchMock } = await createLink("https://guest.test/s#secret")
  const sent = JSON.parse(
    fetchMock.mock.calls.find(([, init]) => init?.method === "POST")![1]!
      .body as string
  )
  expect(sent).toMatchObject({
    allow_download: false,
    expires_at: null,
    daily_limit: 50,
    password: null,
  })
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
  await user.click(screen.getByRole("button", { name: "Copy" }))
  expect(write).toHaveBeenCalledWith("https://guest.test/s#secret")
  expect(screen.getByText("✓")).toBeTruthy()
  await waitFor(() => expect(screen.queryByText("✓")).toBeNull(), {
    timeout: 3000,
  })
})

it("keeps the link selectable when copying fails", async () => {
  const { user } = await createLink("https://guest.test/s#secret")
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
    new Error("denied")
  )
  await user.click(screen.getByRole("button", { name: "Copy" }))
  expect(
    await screen.findByText(
      "Could not copy. Select the link and copy it manually."
    )
  ).toBeTruthy()
  expect(screen.getByText("https://guest.test/s#secret").className).toContain(
    "select-text"
  )
})

it("says when the link cannot be copied because the secret is lost", async () => {
  await createLink(null)
  expect(
    screen.getByText(
      "This link cannot be copied because the installation secret was lost."
    )
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Copy" })).toBeNull()
})

it("retains input after failure, blocks duplicate submits, and guards Escape", async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? pending : Response.json(model)
  )
  vi.stubGlobal("fetch", fetchMock)
  const close = vi.fn()
  const user = userEvent.setup()
  render(
    <ShareDialog open index={index} onClose={close} onOpenModels={() => {}} />
  )
  await user.click(await screen.findByRole("checkbox", { name: "Folder" }))
  await user.type(screen.getByLabelText("Name"), "Draft")
  await user.keyboard("{Escape}")
  expect(close).not.toHaveBeenCalled()
  await user.click(screen.getByRole("button", { name: "Create link" }))
  expect(
    (screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement)
      .disabled
  ).toBe(true)
  await user.keyboard("{Escape}")
  expect(close).not.toHaveBeenCalled()
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
  ).toHaveLength(1)
  finish(Response.json({ detail: "bad" }, { status: 422 }))
  await screen.findByRole("alert")
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Draft"
  )
  expect(
    (screen.getByRole("button", { name: "Create link" }) as HTMLButtonElement)
      .disabled
  ).toBe(false)
})

it("never offers the root and supports a manually entered model", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([
        { connection_id: 7, connection_label: "Provider", models: [] },
      ])
    )
  )
  render(
    <ShareDialog
      open
      index={index}
      target={{ kind: "folder", id: 1 }}
      onClose={() => {}}
      onOpenModels={() => {}}
    />
  )
  expect(await screen.findByLabelText("Model")).toBeTruthy()
  expect(screen.queryByRole("checkbox", { name: "Library" })).toBeNull()
  expect(
    screen
      .getByRole("checkbox", { name: "Folder" })
      .getAttribute("aria-checked")
  ).toBe("false")
})

it("sends exact saved scope and keeps password if unchanged", async () => {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return Response.json(detail)
    return answer(url, detail)
  })
  vi.stubGlobal("fetch", fetchMock)
  const user = userEvent.setup()
  const close = vi.fn()
  render(
    <ShareDialog
      open
      index={index}
      shareId={9}
      onClose={close}
      onOpenModels={() => {}}
    />
  )
  await screen.findByDisplayValue("Saved")
  await user.click(screen.getByRole("button", { name: "Save" }))
  await waitFor(() => expect(close).toHaveBeenCalled())
  const req = fetchMock.mock.calls.find(
    ([, init]) => init?.method === "PATCH"
  )![1]!
  const body = JSON.parse(req.body as string)
  expect(body.scope).toEqual(detail.scope)
  expect(body).not.toHaveProperty("password")
})

it("cannot tick a folder back inside one left out", async () => {
  const nested = indexSources(
    [
      { id: 1, parent_id: null, name: "Library" },
      { id: 2, parent_id: 1, name: "Outer" },
      { id: 5, parent_id: 2, name: "Middle" },
      { id: 6, parent_id: 5, name: "Inner" },
    ],
    [{ ...docs[0], folder_id: 6, status: "processing" as const }]
  )
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(model))
  )
  const user = userEvent.setup()
  render(
    <ShareDialog
      open
      index={nested}
      onClose={() => {}}
      onOpenModels={() => {}}
    />
  )
  await user.click(await screen.findByRole("checkbox", { name: "Outer" }))
  await user.click(screen.getByRole("checkbox", { name: "Middle" }))

  const inner = screen.getByRole("checkbox", { name: "Inner" })
  expect(inner.getAttribute("aria-disabled")).toBe("true")
  await user.click(inner)
  expect(inner.getAttribute("aria-checked")).toBe("false")
  // A file not ready yet is still listed: its folder would share it once ready.
  expect(screen.getByRole("checkbox", { name: "File" })).toBeTruthy()
  expect(screen.getByText("Not ready")).toBeTruthy()
})

it("keeps an edited link's input while the owner adds a connection", async () => {
  let connected = false
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/models")) return Response.json(connected ? model : [])
      return answer(url, detail)
    })
  )
  const user = userEvent.setup()
  const props = { open: true, index, shareId: 9, onClose: () => {} }
  render(<ShareDialog {...props} onOpenModels={() => {}} />)
  await user.clear(await screen.findByLabelText("Name"))
  await user.type(screen.getByLabelText("Name"), "Renamed")
  await user.click(
    screen.getByRole("button", { name: "Open Text gen settings" })
  )
  cleanup()
  connected = true
  render(<ShareDialog {...props} onOpenModels={() => {}} />)

  expect(await screen.findByDisplayValue("Renamed")).toBeTruthy()
  await user.click(screen.getByRole("button", { name: "Cancel" }))
})
