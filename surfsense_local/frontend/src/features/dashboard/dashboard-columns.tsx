import { createContext, useContext, useRef, type ReactNode } from "react"

import { ResizeHandle } from "@/components/ui/resize-handle"
import { SlideRail } from "@/components/ui/slide-rail"
import { cn } from "@/lib/utils"

import { useColumnWidths } from "./use-column-widths"
import { useSidebarPeek } from "./use-sidebar-peek"

type Columns = ReturnType<typeof useColumnWidths>

/** A column as a phone shows it: over the chat, or over everything. */
export type Drawer = { open: boolean; full: boolean }

const DRAWER =
  "fixed inset-y-0 z-40 flex min-h-0 flex-col overflow-hidden bg-background shadow-lg transition-[translate,visibility] duration-200 ease-out motion-reduce:transition-none"

const ColumnsContext = createContext<Columns | null>(null)

function useColumns(): Columns {
  const columns = useContext(ColumnsContext)
  if (!columns) throw new Error("A dashboard column outside DashboardColumns")
  return columns
}

/**
 * The dashboard's section, which holds the widths of its resizable columns.
 * Only the parts below that read a width render when it changes, so a drag of
 * an edge renders the edges and the column boxes, never what is inside them.
 */
export function DashboardColumns({
  sidebarOpen,
  sidebarWide,
  rightPanelOpen,
  rightPanelWide,
  narrow = false,
  children,
}: {
  narrow?: boolean
  sidebarOpen: boolean
  // Showing a source preview.
  sidebarWide: boolean
  rightPanelOpen: boolean
  // Showing an inspected citation or artifact.
  rightPanelWide: boolean
  children: ReactNode
}) {
  const sectionRef = useRef<HTMLElement>(null)
  const columns = useColumnWidths(sectionRef, {
    sidebarOpen,
    sidebarWide,
    rightPanelOpen,
    rightPanelWide,
  })
  return (
    <section
      ref={sectionRef}
      // Clip, not hidden: a hidden box can still be scrolled from code, and
      // PDF.js scrolls the nearest positioned box when its page fits.
      className={cn(
        "relative flex min-h-0 min-w-0 overflow-clip bg-background",
        !narrow && "my-(--columns-gap) mr-2 rounded-[16px] border shadow-sm"
      )}
    >
      <ColumnsContext.Provider value={columns}>
        {children}
      </ColumnsContext.Provider>
    </section>
  )
}

/** The left column's box, as wide as the sidebar is now. */
export function SidebarColumn({
  id,
  peekable = false,
  drawer,
  children,
}: {
  drawer?: Drawer
  id: string
  // Hidden, it floats in at the left edge. The startup frame has nothing to press.
  peekable?: boolean
  children: ReactNode
}) {
  const columns = useColumns()
  const { open, width } = columns.sidebar
  const panelRef = useRef<HTMLDivElement>(null)
  const { peeking, edgeProps } = useSidebarPeek(
    panelRef,
    !drawer && !open && peekable
  )
  return (
    <div
      id={id}
      className={cn(
        drawer
          ? "contents"
          : cn(
              "flex h-full min-h-0 flex-col transition-[width,min-width] duration-240 ease-in-out motion-reduce:transition-none",
              open ? "min-w-68" : "min-w-0",
              !columns.animate && "transition-none"
            )
      )}
      style={drawer ? undefined : { width: open ? width : 0 }}
    >
      {/* One box in every state, so the sidebar inside keeps its scroll and dialogs. */}
      <div
        ref={panelRef}
        inert={
          (drawer ? !drawer.open && !drawer.full : !open && !peeking) ||
          undefined
        }
        className={
          drawer
            ? cn(
                DRAWER,
                "[&_aside]:border-r-0",
                // Beside the workspace rail, which slides in with it.
                drawer.full
                  ? "left-0 w-full"
                  : "left-14 w-[min(18rem,calc(100vw-6rem))]",
                !drawer.open &&
                  !drawer.full &&
                  "invisible -translate-x-[calc(100%+4rem)]"
              )
            : cn(
                "flex min-h-0 flex-col",
                open
                  ? "h-full"
                  : // The section's own 16 px corners; dark needs a deeper shadow to show.
                    "absolute inset-y-2 left-2 z-30 overflow-hidden rounded-[16px] border bg-background shadow-lg shadow-black/10 transition-transform duration-200 ease-out motion-reduce:transition-none dark:shadow-black/50 [&_aside]:border-r-0",
                !open && !peeking && "-translate-x-[calc(100%+1rem)]"
              )
        }
        style={drawer || open ? undefined : { width }}
      >
        {children}
      </div>
      {!drawer && !open && peekable ? (
        <>
          {/* The chat's left edge, and the window's: the far side of the rail. */}
          <div {...edgeProps} className="absolute inset-y-0 left-0 z-20 w-2" />
          <div {...edgeProps} className="fixed inset-y-0 left-0 z-20 w-2" />
        </>
      ) : null}
    </div>
  )
}

/** The chat's column, which takes what the other two leave. */
export function ChatColumn({
  narrow = false,
  children,
}: {
  narrow?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        narrow ? "min-w-0" : "min-w-130"
      )}
    >
      {children}
    </div>
  )
}

/** The draggable edge of the sidebar, or of the right panel. */
export function ColumnEdge({
  column,
  label,
  controls,
}: {
  column: "sidebar" | "rightPanel"
  label: string
  controls: string
}) {
  const columns = useColumns()
  return (
    <ResizeHandle
      side={column === "sidebar" ? "start" : "end"}
      label={label}
      controls={controls}
      {...columns[column].edge}
    />
  )
}

/** The right panel's rail, as wide as the panel is now. */
export function RightPanelRail({
  open,
  drawer,
  children,
}: {
  open: boolean
  drawer?: Drawer
  children: ReactNode
}) {
  const columns = useColumns()
  if (drawer) {
    return (
      <div
        inert={(!drawer.open && !drawer.full) || undefined}
        className={cn(
          DRAWER,
          "right-0",
          drawer.full ? "w-full" : "w-[min(22rem,88vw)]",
          !drawer.open && !drawer.full && "invisible translate-x-[120%]"
        )}
      >
        {children}
      </div>
    )
  }
  return (
    <SlideRail
      open={open}
      side="end"
      width={columns.rightPanel.width}
      animate={columns.animate}
    >
      {children}
    </SlideRail>
  )
}
