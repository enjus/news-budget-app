import { shortDatePacific } from "@/lib/sources"
import { cn, displayName } from "@/lib/utils"

interface SourceActivityProps {
  updatedAt: Date | string
  updatedByName: string | null
  lastContactAt: Date | string | null
  lastContactByName: string | null
  className?: string
}

/** "Info updated Mar 4 by Sam · Last contact Dec 3 by Maria": who knows this source, and how fresh it is. */
export function SourceActivity({ updatedAt, updatedByName, lastContactAt, lastContactByName, className }: SourceActivityProps) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      <span>
        Info updated {shortDatePacific(updatedAt)}
        {updatedByName ? ` by ${displayName(updatedByName)}` : ""}
      </span>
      <span aria-hidden> · </span>
      <span>
        {lastContactAt
          ? `Last contact ${shortDatePacific(lastContactAt)}${lastContactByName ? ` by ${displayName(lastContactByName)}` : ""}`
          : "No contacts logged"}
      </span>
    </p>
  )
}
