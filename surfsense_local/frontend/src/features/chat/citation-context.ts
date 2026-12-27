import { createContext, useContext } from "react"

import type { Citation } from "./sse"

export type CitationContextValue = {
  citations: Citation[]
  onCitation: (chunkId: number) => void
  /** Show 1, 2, 3 in the order of `citations` instead of the chunk id. */
  numbered: boolean
}

export const CitationContext = createContext<CitationContextValue | null>(null)

export function useCitationContext() {
  return useContext(CitationContext)
}
