import Link from "next/link"
import { Ban } from "lucide-react"
import type { SourceListItem } from "@/types/index"
import { SourceActivity } from "./SourceActivity"

const GROUPS_SHOWN = 3

/** A /sources list card: name, title, top groups, do-not-contact, activity. */
export function SourceCard({ source }: { source: SourceListItem }) {
  const extra = source.groups.length - GROUPS_SHOWN
  return (
    <li>
      <Link
        href={`/sources/${source.id}`}
        className="block space-y-1 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-medium">{source.name}</span>
          {source.doNotContact && (
            <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">
              <Ban className="size-3" aria-hidden />
              Do not contact
            </span>
          )}
          {source.archivedAt && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">Archived</span>
          )}
        </div>
        {source.title && <p className="text-sm text-muted-foreground">{source.title}</p>}
        {source.groups.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {source.groups
              .slice(0, GROUPS_SHOWN)
              .map((g) => (g.role ? `${g.path} (${g.role})` : g.path))
              .join(" · ")}
            {extra > 0 ? ` · +${extra} more` : ""}
          </p>
        )}
        <SourceActivity {...source} />
      </Link>
    </li>
  )
}
