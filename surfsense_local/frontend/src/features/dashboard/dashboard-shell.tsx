import type { ComponentProps } from "react"

import { useNarrow } from "@/hooks/use-narrow"
import { cn } from "@/lib/utils"

/**
 * The window's grid: the workspace rail, then the columns. Shared with the
 * startup frame, so the dashboard's first frame lands on the frame's lines.
 */
export function DashboardShell({
  className,
  ...props
}: ComponentProps<"main">) {
  const narrow = useNarrow()
  return (
    <main
      className={cn(
        "relative grid h-full overflow-hidden bg-app-shell",
        // On a phone the rail and the side columns are drawers over the chat.
        narrow
          ? "grid-cols-[minmax(0,1fr)]"
          : "min-w-292 grid-cols-[56px_minmax(0,1fr)]",
        className
      )}
      {...props}
    />
  )
}
