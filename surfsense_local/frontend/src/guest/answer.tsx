import {
  useEffect,
  type ComponentPropsWithoutRef,
  type ComponentType,
} from "react"
import { Streamdown, type Components, type ExtraProps } from "streamdown"

import {
  CitationProvider,
  InlineCitation,
} from "@/features/chat/inline-citation"
import { preprocessCitationMarkdown } from "@/features/chat/citation-markdown"
import {
  streamdownPlugins,
  streamingStreamdownPlugins,
} from "@/features/studio/viewers/streamdown-config"
import type { Turn } from "./api"

const components = {
  citation: InlineCitation as ComponentType<
    Record<string, unknown> & ExtraProps
  >,
  a: ({ children }: ComponentPropsWithoutRef<"a">) => <span>{children}</span>,
  img: () => null,
} as unknown as Components
const allowedTags = { citation: ["data-chunk-id"] }

export default function Answer({
  turn,
  streaming,
  open,
  onRender,
}: {
  turn: Turn
  streaming: boolean
  open: (id: number, trigger: HTMLElement) => void
  /** Lazy, so the page learns when the text has taken its height. */
  onRender: () => void
}) {
  useEffect(onRender, [onRender, turn.answer])
  return (
    <div className="w-full min-w-0 text-sm leading-7 wrap-anywhere">
      <CitationProvider
        citations={turn.citations}
        numbered
        onCitation={(id) => {
          if (
            turn.citations.some((citation) => citation.chunk_id === id) &&
            document.activeElement instanceof HTMLElement
          )
            open(id, document.activeElement)
        }}
      >
        <Streamdown
          mode={streaming ? "streaming" : "static"}
          controls={false}
          allowedTags={allowedTags}
          components={components}
          plugins={streaming ? streamingStreamdownPlugins : streamdownPlugins}
        >
          {preprocessCitationMarkdown(turn.answer, turn.citations)}
        </Streamdown>
      </CitationProvider>
    </div>
  )
}
