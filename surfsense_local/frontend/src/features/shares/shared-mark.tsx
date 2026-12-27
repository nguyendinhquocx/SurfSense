import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { intl } from "@/i18n/intl"

export function SharedMark({
  names,
  onOpen,
}: {
  names?: string
  onOpen?: () => void
}) {
  if (!names?.length || !onOpen) return null
  const label = intl.formatMessage(
    {
      id: "share_shared_aria",
      defaultMessage: "Shared in: {names}. Manage links",
    },
    { names }
  )
  // A menu, so the names can be read by tap as well as by hover.
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="bare"
            type="button"
            title={label}
            aria-label={label}
            // The margin is where the row's "⋯" sits, which would otherwise cover this.
            className="mr-5 shrink-0 rounded-md px-1 text-xs text-muted-foreground hover:bg-muted focus-visible:bg-muted"
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        ↗
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-auto max-w-64 min-w-40"
        // The portal still bubbles to the row, which would open the source.
        onClick={(event) => event.stopPropagation()}
      >
        <p className="px-1.5 py-1 text-xs wrap-break-word text-muted-foreground">
          {names}
        </p>
        <DropdownMenuItem onClick={onOpen}>
          {intl.formatMessage({
            id: "share_manage_button",
            defaultMessage: "Manage links",
          })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
