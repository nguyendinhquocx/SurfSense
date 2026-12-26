import { Button } from "@/components/ui/button"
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
  return (
    <Button
      variant="bare"
      type="button"
      title={label}
      aria-label={label}
      className="shrink-0 rounded-md px-1 text-xs text-muted-foreground hover:bg-muted focus-visible:bg-muted"
      onClick={(event) => {
        event.stopPropagation()
        onOpen()
      }}
    >
      ↗
    </Button>
  )
}
