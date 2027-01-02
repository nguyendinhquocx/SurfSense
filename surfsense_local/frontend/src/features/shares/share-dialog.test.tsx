import { cleanup, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"
import { render } from "@/test-utils"
import { indexSources } from "@/features/sources/tree/source-index"
import { ShareDialog } from "./share-dialog"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("creates a read link without a model and omits ask fields", async () => {
  const index = indexSources(
    [
      { id: 1, parent_id: null, name: "Library" },
      { id: 2, parent_id: 1, name: "Handbook" },
    ],
    []
  )
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json(
          { id: 1, link: "https://guest.test/s#read" },
          { status: 201 }
        )
      : Response.json([])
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
  await user.click(await screen.findByRole("radio", { name: "Read only" }))
  await user.click(await screen.findByRole("checkbox", { name: "Handbook" }))
  await user.click(screen.getByRole("button", { name: "Create link" }))
  await screen.findByText("https://guest.test/s#read")
  const sent = JSON.parse(
    fetchMock.mock.calls.find(([, init]) => init?.method === "POST")![1]!
      .body as string
  )
  expect(sent).toMatchObject({ kind: "read", allow_download: false })
  expect(sent).not.toHaveProperty("connection_id")
  expect(sent).not.toHaveProperty("model_name")
  expect(sent).not.toHaveProperty("daily_limit")
})

it("starts empty and creates a dynamic folder scope with an excluded child", async () => {
  const index = indexSources(
    [
      { id: 1, parent_id: null, name: "Library" },
      { id: 2, parent_id: 1, name: "Folder" },
    ],
    [
      {
        id: 3,
        title: "File",
        folder_id: 2,
        status: "ready",
        document_type: "FILE",
        mime_type: null,
        error_message: null,
        created_at: "",
        updated_at: "",
      },
    ]
  )
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST")
      return Response.json(
        { id: 1, link: "https://guest.test/s#abc" },
        { status: 201 }
      )
    return Response.json([
      { connection_id: 7, connection_label: "Provider", models: ["model"] },
    ])
  })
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
  expect((await screen.findByText("File")).getAttribute("title")).toBe("File")
  expect(
    (await screen.findByRole("checkbox", { name: "Folder" })).getAttribute(
      "aria-checked"
    )
  ).toBe("false")
  expect(
    (screen.getByRole("button", { name: "Create link" }) as HTMLButtonElement)
      .disabled
  ).toBe(true)
  await user.click(screen.getByRole("checkbox", { name: "Folder" }))
  await user.click(screen.getByRole("checkbox", { name: "File" }))
  await user.type(screen.getByLabelText("Name"), "Research")
  await user.click(screen.getByRole("button", { name: "Create link" }))
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
    ).toBe(true)
  )
  const sent = JSON.parse(
    fetchMock.mock.calls.find(([, init]) => init?.method === "POST")![1]!
      .body as string
  )
  expect(sent.scope).toEqual({
    folder_ids: [2],
    excluded_folder_ids: [],
    document_ids: [],
    excluded_document_ids: [3],
  })
  expect(await screen.findByText("https://guest.test/s#abc")).toBeTruthy()
})

it("needs only a selection: the name follows it and the options stay folded", async () => {
  const index = indexSources(
    [
      { id: 1, parent_id: null, name: "Library" },
      { id: 2, parent_id: 1, name: "Handbook" },
    ],
    []
  )
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json(
          { id: 1, link: "https://guest.test/s#x" },
          { status: 201 }
        )
      : Response.json([
          { connection_id: 7, connection_label: "GLM", models: ["glm"] },
        ])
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
  await user.click(await screen.findByRole("checkbox", { name: "Handbook" }))

  expect(screen.queryByRole("switch")).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>("Name").placeholder).toBe(
    "Handbook"
  )
  await user.click(screen.getByRole("button", { name: "Create link" }))

  await screen.findByText("https://guest.test/s#x")
  const sent = JSON.parse(
    fetchMock.mock.calls.find(([, init]) => init?.method === "POST")![1]!
      .body as string
  )
  expect(sent).toMatchObject({
    name: "Handbook",
    connection_id: 7,
    model_name: "glm",
    daily_limit: 50,
    password: null,
    expires_at: null,
  })
})
