import { requestJson, requestVoid } from "@/lib/api"

export type ShareScope = {
  folder_ids: number[]
  excluded_folder_ids: number[]
  document_ids: number[]
  excluded_document_ids: number[]
}
export type ShareRead = {
  id: number
  kind?: "ask" | "read"
  workspace_id: number
  name: string
  link: string | null
  enabled: boolean
  expires_at: string | null
  allow_download: boolean
  hide_sources: boolean
  answer_mode: ShareAnswerMode
  has_password: boolean
  daily_limit: number
  used_today: number
  last_used_at: string | null
  source_count: number
  connection_id: number | null
  model_name: string
  model_available: boolean
}
export type ShareDetail = ShareRead & {
  instructions: string
  scope: ShareScope
}
export type ShareInput = {
  name: string
  scope: ShareScope
  kind?: "ask" | "read"
  connection_id?: number
  model_name?: string
  password: string | null
  expires_at: string | null
  allow_download: boolean
  hide_sources?: boolean
  answer_mode?: ShareAnswerMode
  daily_limit?: number
  instructions?: string
}
export type ShareAnswerMode = "basic" | "agentic" | "both"
export type ShareModel = {
  connection_id: number
  connection_label: string
  models: string[]
}
export type ShareTurn = {
  id: number
  visitor: string
  visitor_number: number
  conversation: string
  question: string
  answer: string
  created_at: string
  hidden: boolean
}
export type ShareTurnsPage = { turns: ShareTurn[]; has_more: boolean }
const json = { "Content-Type": "application/json" }
export const listShares = () => requestJson<ShareRead[]>("/shares")
export const getShare = (id: number) =>
  requestJson<ShareDetail>(`/shares/${id}`)
export const listModels = () => requestJson<ShareModel[]>("/shares/models")
export const createShare = (input: ShareInput) =>
  requestJson<ShareDetail>("/shares", {
    method: "POST",
    headers: json,
    body: JSON.stringify(input),
  })
export const updateShare = (
  id: number,
  input: Partial<ShareInput> & { enabled?: boolean }
) =>
  requestJson<ShareDetail>(`/shares/${id}`, {
    method: "PATCH",
    headers: json,
    body: JSON.stringify(input),
  })
export const deleteShare = (id: number) =>
  requestVoid(`/shares/${id}`, { method: "DELETE" })
export const getShareTurns = (id: number, before?: number) =>
  requestJson<ShareTurnsPage>(
    `/shares/${id}/turns?${new URLSearchParams({ limit: "200", ...(before === undefined ? {} : { before: String(before) }) })}`
  )
