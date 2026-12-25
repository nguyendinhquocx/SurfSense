import { requestJson } from "@/lib/api"

export type Instructions = {
  basic: string
  agentic: string
}

export const MAX_INSTRUCTION_LENGTH = 10_000

export const instructionsQueryKey = ["settings", "instructions"] as const

export function getInstructions(signal?: AbortSignal): Promise<Instructions> {
  return requestJson<Instructions>("/settings/instructions", { signal })
}

export function saveInstructions(value: Instructions): Promise<Instructions> {
  return requestJson<Instructions>("/settings/instructions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  })
}
