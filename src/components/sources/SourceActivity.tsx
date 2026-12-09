import { shortDatePacific } from "@/lib/sources"
import { cn, displayName } from "@/lib/utils"

interface SourceActivityProps {
  updatedAt: Date | string
  updatedByName: string | null
  className?: string
}

/**
 * "Info updated Mar 4 by Sam": how fresh the contact details are. There's
 * deliberately no "last contact" here: people won't log every call, so a
 * date from the contact log would read as more complete than it is.
 */
export function SourceActivity({ updatedAt, updatedByName, className }: SourceActivityProps) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      Info updated {shortDatePacific(updatedAt)}
      {updatedByName ? ` by ${displayName(updatedByName)}` : ""}
    </p>
  )
}
