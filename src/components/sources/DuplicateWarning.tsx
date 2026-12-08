import Link from "next/link"
import { TriangleAlert } from "lucide-react"
import { duplicateReasonText, type DuplicateMatch } from "@/lib/sources"

/** "This might already be in Sources": links open in a new tab so the form isn't lost. */
export function DuplicateWarning({ matches }: { matches: DuplicateMatch[] }) {
  if (matches.length === 0) return null
  return (
    <div role="status" className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
      <p className="flex items-center gap-1.5 font-medium">
        <TriangleAlert className="size-4 text-amber-600" aria-hidden />
        {matches.length === 1 ? "This might already be in Sources" : "These might already be in Sources"}
      </p>
      <ul className="space-y-1">
        {matches.map((m) => (
          <li key={m.id}>
            <Link href={`/sources/${m.id}`} target="_blank" className="font-medium underline-offset-2 hover:underline">
              {m.name}
            </Link>
            {m.title ? <span className="text-muted-foreground">, {m.title}</span> : null}
            <span className="text-muted-foreground">
              {" "}
              — {duplicateReasonText(m.reasons)}
              {m.archived ? " (archived: restore it instead of adding it again)" : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
