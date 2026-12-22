"use client"

import { useState } from "react"
import useSWR from "swr"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { apiPath } from "@/lib/api-path"
import { formatTimestampPacific } from "@/lib/utils"
import {
  ASSIGNMENT_ROUTING_KEY,
  validateEmailList,
  type DeskRecipientSource,
  type DeskType,
  type RoutingKey,
} from "@/lib/visual-desk-routing"
import { REQUEST_TYPE_LABELS } from "@/lib/visual-types"

/** What every list on this page has: what's saved, by whom, and who it sends to now. */
interface SavedList {
  saved: string[] | null
  updatedAt: string | null
  updatedByName: string | null
  effective: string[]
}

/** One desk type's entry of GET /api/admin/visual-desk-routing. */
interface DeskRoutingEntry extends SavedList {
  type: DeskType
  envVar: string
  envEmails: string[]
  source: DeskRecipientSource
}

/** GET/PUT /api/admin/visual-desk-routing. Keep in sync with routingEntries() in the route. */
interface RoutingResponse {
  entries: DeskRoutingEntry[]
  assignment: SavedList & { type: typeof ASSIGNMENT_ROUTING_KEY }
}

const TEXTAREA_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 md:text-sm"

const SOURCE_NOTE: Record<DeskRecipientSource, string> = {
  table: "",
  "graphic table": " (following Graphic)",
  env: " (server default)",
  none: "",
}

interface RoutingCardProps {
  routingKey: RoutingKey
  title: string
  /** A line under the title saying what the list is for. */
  description?: string
  list: SavedList
  /** Shown after the addresses in "Sending to" (e.g. "(server default)"). */
  sourceNote?: string
  placeholder: string
  /** What an empty "Sending to" means. */
  nobody: string
  /** Toast and button text when saving an empty list over a saved one. */
  clearedToast: string
  clearLabel: string
  savedToast: string
  onSaved: () => void
}

/** One list's card: the same validation and save flow for the desk types and "Notify on assignment". */
function RoutingCard(props: RoutingCardProps) {
  const { routingKey, list } = props
  const initial = (list.saved ?? []).join(", ")
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [serverErrors, setServerErrors] = useState<string[]>([])

  const local = validateEmailList(draft)
  const errors = !local.ok ? local.errors.map((e) => e.message) : serverErrors
  const dirty = draft.trim() !== initial
  const clearing = local.ok && local.emails.length === 0 && list.saved !== null

  async function save() {
    if (!local.ok) return
    setSaving(true)
    setServerErrors([])
    try {
      const res = await fetch(apiPath("/api/admin/visual-desk-routing"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: routingKey, emails: draft }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        const errs: { message: string }[] | undefined = json?.errors
        setServerErrors(errs?.map((e) => e.message) ?? [json?.error ?? `Couldn't save (${res.status})`])
        return
      }
      // Show the stored (normalized) form.
      const body = json as Partial<RoutingResponse>
      const stored =
        routingKey === ASSIGNMENT_ROUTING_KEY ? body.assignment : body.entries?.find((e) => e.type === routingKey)
      setDraft((stored?.saved ?? []).join(", "))
      toast.success(clearing ? props.clearedToast : props.savedToast)
      props.onSaved()
    } catch {
      toast.error("Couldn't reach the server. Check your connection and try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">{props.title}</h2>
        <p className="text-xs text-muted-foreground">
          {list.saved
            ? `Last changed by ${list.updatedByName ?? "a deleted user"}, ${list.updatedAt ? formatTimestampPacific(list.updatedAt) : ""}`
            : "Not set here"}
        </p>
      </div>
      {props.description && <p className="text-sm text-muted-foreground">{props.description}</p>}

      <div className="space-y-1.5">
        <Label htmlFor={`routing-${routingKey}`}>Addresses</Label>
        <textarea
          id={`routing-${routingKey}`}
          className={TEXTAREA_CLASS}
          rows={2}
          autoComplete="off"
          spellCheck={false}
          placeholder={props.placeholder}
          value={draft}
          aria-invalid={errors.length > 0}
          onChange={(e) => {
            setDraft(e.target.value)
            setServerErrors([])
          }}
        />
        {errors.length > 0 && (
          <ul className="space-y-0.5 text-xs text-destructive">
            {errors.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="text-muted-foreground">Sending to: </span>
          {list.effective.length > 0 ? (
            <>
              {list.effective.join(", ")}
              <span className="text-muted-foreground">{props.sourceNote ?? ""}</span>
            </>
          ) : (
            <span className="text-destructive">nobody. {props.nobody}</span>
          )}
        </p>
        <Button size="sm" onClick={save} disabled={!dirty || !local.ok || saving}>
          {saving ? "Saving..." : clearing ? props.clearLabel : "Save"}
        </Button>
      </div>
    </section>
  )
}

function DeskCard({ entry, onSaved }: { entry: DeskRoutingEntry; onSaved: () => void }) {
  const label = REQUEST_TYPE_LABELS[entry.type]
  const fallback =
    entry.type === "MAP"
      ? "Graphic's list"
      : entry.envEmails.length > 0
        ? `the server default (${entry.envEmails.join(", ")})`
        : "the server default, which is empty"
  return (
    <RoutingCard
      routingKey={entry.type}
      title={label}
      list={entry}
      sourceNote={SOURCE_NOTE[entry.source]}
      placeholder={`Comma-separated. Leave blank to use ${fallback}.`}
      nobody={`${label} requests won't email the desk.`}
      clearedToast={`${label} requests now use the fallback`}
      clearLabel="Clear and use fallback"
      savedToast={`${label} routing saved`}
      onSaved={onSaved}
    />
  )
}

/**
 * /admin/visual-requests: where each type's desk email goes, plus who is told
 * whenever a request is assigned. A saved desk list wins over the server's
 * VISUAL_REQUEST_EMAILS_* env var; Map follows Graphic unless it has its own.
 * "Notify on assignment" has no fallback. Spec: docs/visual-requests-slice-3.md §14.
 */
export function DeskRoutingView() {
  const { data, isLoading, error, mutate } = useSWR<RoutingResponse>("/api/admin/visual-desk-routing")

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Visual requests</h1>
        <p className="text-sm text-muted-foreground">
          Where the desk email goes when someone files a visual request. A list saved here replaces the server
          default for that type. Map uses Graphic&apos;s list unless you give it its own.
        </p>
        <p className="text-sm text-muted-foreground">
          Clearing a desk list returns that type to the server default. It doesn&apos;t turn the email off.
        </p>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-36 w-full" />
          ))}
        </div>
      ) : error || !data ? (
        <p className="text-sm text-destructive">Couldn&apos;t load desk routing. Try reloading the page.</p>
      ) : (
        <div className="space-y-4">
          {data.entries.map((entry) => (
            // Keyed on the saved list too, so a save elsewhere resets this card's draft.
            <DeskCard key={`${entry.type}:${(entry.saved ?? []).join(",")}`} entry={entry} onSaved={() => mutate()} />
          ))}
          <RoutingCard
            key={`${ASSIGNMENT_ROUTING_KEY}:${(data.assignment.saved ?? []).join(",")}`}
            routingKey={ASSIGNMENT_ROUTING_KEY}
            title="Notify on assignment"
            description="Emailed whenever a request of any type is assigned, claimed or reassigned. Anyone who made the change, or already gets an email about it, is left out. No server default: blank means nobody."
            list={data.assignment}
            placeholder="Comma-separated. Leave blank for nobody."
            nobody="Assignments won't email anyone beyond the people on the request."
            clearedToast="Assignment notices turned off"
            clearLabel="Clear"
            savedToast="Assignment notice list saved"
            onSaved={() => mutate()}
          />
        </div>
      )}
    </div>
  )
}
