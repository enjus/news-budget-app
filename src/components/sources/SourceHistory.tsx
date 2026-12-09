"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import { useSourceHistory } from "@/lib/hooks/useSources"
import { displayName, formatTimestampPacific } from "@/lib/utils"
import type { SourceRevisionView } from "@/types/index"

const KIND_LABELS: Record<string, string> = {
  CREATE: "Added this source",
  IMPORT: "Imported this source",
  EDIT: "Edited",
  ARCHIVE: "Archived",
  RESTORE: "Restored",
  DO_NOT_CONTACT: "Changed do-not-contact",
  GROUP_DELETE: "Deleted a group this source was in",
}

function Change({ change }: { change: SourceRevisionView["changes"][number] }) {
  const long = (change.before?.length ?? 0) > 80 || (change.after?.length ?? 0) > 80
  return (
    <li className="text-sm">
      <span className="font-medium">{change.field}: </span>
      {change.before === null ? (
        <span>added {quote(change.after, long)}</span>
      ) : change.after === null ? (
        <span>
          removed <span className="line-through decoration-muted-foreground/60">{quote(change.before, long)}</span>
        </span>
      ) : (
        <span>
          <span className="text-muted-foreground line-through decoration-muted-foreground/60">{quote(change.before, long)}</span>
          {" → "}
          {quote(change.after, long)}
        </span>
      )}
    </li>
  )
}

function quote(text: string | null, long: boolean) {
  if (!text) return ""
  return long ? <span className="whitespace-pre-wrap">{text}</span> : text
}

/** Collapsed until opened, and only then fetched. Newest first. */
export function SourceHistory({ sourceId }: { sourceId: string }) {
  const [open, setOpen] = useState(false)
  const { revisions, isLoading, error } = useSourceHistory(sourceId, open)

  return (
    <section className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        History
      </button>
      {open &&
        (error ? (
          <p className="text-sm text-muted-foreground">Couldn&apos;t load the history.</p>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <ol className="space-y-3 border-l pl-4">
            {revisions.map((r) => (
              <li key={r.id} className="space-y-1">
                <p className="text-sm">
                  <span className="font-medium">{displayName(r.editorName)}</span>{" "}
                  <span className="text-muted-foreground">
                    {KIND_LABELS[r.kind]?.toLowerCase() ?? r.kind} · {formatTimestampPacific(r.createdAt)}
                  </span>
                </p>
                {/* An archive or restore entry already says so; its one "Archived" change would repeat it. */}
                {r.changes.length > 0 && r.kind !== "ARCHIVE" && r.kind !== "RESTORE" && (
                  <ul className="space-y-0.5">
                    {r.changes.map((c, i) => (
                      <Change key={i} change={c} />
                    ))}
                  </ul>
                )}
                {/* A group delete's note repeats its one change ("Group: removed …"). */}
                {r.note && r.kind === "DO_NOT_CONTACT" && (
                  <p className="text-sm text-muted-foreground">Reason: {r.note}</p>
                )}
                {r.kind === "EDIT" && r.changes.length === 0 && (
                  <p className="text-sm text-muted-foreground">Saved with no changes.</p>
                )}
              </li>
            ))}
          </ol>
        ))}
    </section>
  )
}
