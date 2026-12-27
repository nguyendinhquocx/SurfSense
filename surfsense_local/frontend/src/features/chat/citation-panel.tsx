import { useQuery } from "@tanstack/react-query"

import { getDocumentByChunk } from "@/features/sources/api"

import { CitationPanelView } from "./citation-panel-view"

export function CitationPanel({
  workspaceId,
  chunkId,
  onClose,
  onOpen,
}: {
  workspaceId: number
  chunkId: number
  onClose: () => void
  /** Omitted, the panel offers no way to open the file. */
  onOpen?: (documentId: number) => void
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["citation-panel", workspaceId, chunkId],
    queryFn: ({ signal }) => getDocumentByChunk(workspaceId, chunkId, signal),
    staleTime: 5 * 60 * 1000,
  })
  return (
    <CitationPanelView
      chunkId={chunkId}
      data={data}
      isLoading={isLoading}
      error={error}
      onClose={onClose}
      onOpen={onOpen}
    />
  )
}
