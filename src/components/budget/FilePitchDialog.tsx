"use client"

import { useState, type ClipboardEvent } from "react"
import { toast } from "sonner"
import { Info, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { apiPath } from "@/lib/api-path"
import { NOTES_MAX, PITCH_TEXT_MAX } from "@/lib/validations"

/** "File a pitch" button and its dialog. Used by the Pitches pool page and the
 *  homepage rail. Filing needs canCreateContent (POST /api/pitches); callers
 *  decide whether to show it. */
export function FilePitchDialog({
  onFiled,
  triggerVariant = "default",
}: {
  onFiled: () => void
  triggerVariant?: "default" | "outline"
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  const [notes, setNotes] = useState("")
  const [evergreen, setEvergreen] = useState(false)
  // Blank = let the server default to 7 days out (see /api/pitches).
  const [expiresAt, setExpiresAt] = useState("")
  const [submitting, setSubmitting] = useState(false)
  // Set when a long paste into Pitch was moved to Source material instead.
  // `added` is exactly what was appended to the notes, so Undo can take just
  // that back out without touching anything typed there since; `subject` is
  // the pasted email's subject line (if any) for the "use as pitch" option.
  const [moved, setMoved] = useState<{ added: string; length: number; subject: string | null } | null>(null)

  function reset() {
    setText("")
    setNotes("")
    setEvergreen(false)
    setExpiresAt("")
    setMoved(null)
  }

  /** Pasting a whole email into Pitch is the natural habit, but Pitch is the
   *  short summary. A paste longer than the whole Pitch limit goes to Source
   *  material instead, and the reporter is asked for a summary. A shorter
   *  paste is left alone (maxLength trims it if the box is nearly full). */
  function handlePitchPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = e.clipboardData.getData("text")
    if (pasted.length <= PITCH_TEXT_MAX) return
    e.preventDefault()
    const added = notes.trim() ? `\n\n${pasted}` : pasted
    const base = notes.trim() ? notes.trimEnd() : ""
    if (base.length + added.length > NOTES_MAX) {
      toast.error(`That's too long to file — Source material holds up to ${NOTES_MAX.toLocaleString()} characters.`)
      return
    }
    const subject = pasted.match(/^\s*subject:\s*(.+)$/im)?.[1]?.trim() || null
    setMoved({ added, length: pasted.length, subject })
    setNotes(base + added)
  }

  function undoMove() {
    if (!moved) return
    const i = notes.lastIndexOf(moved.added)
    if (i >= 0) setNotes(notes.slice(0, i) + notes.slice(i + moved.added.length))
    setMoved(null)
  }

  function useSubjectAsPitch() {
    if (!moved?.subject) return
    setText(moved.subject.slice(0, PITCH_TEXT_MAX))
    setMoved(null)
  }

  async function submit() {
    if (!text.trim()) return
    setSubmitting(true)
    try {
      const res = await fetch(apiPath("/api/pitches"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: text.trim(),
          notes: notes.trim() || null,
          evergreen,
          // Parse as UTC midnight, not local midnight — pub/expiry dates in
          // this app are newsroom time encoded as UTC (see CLAUDE.md), and
          // parsing the bare "T00:00:00" as local time rolls the date back
          // a day for anyone east of UTC.
          expiresAt: !evergreen && expiresAt ? new Date(expiresAt + "T00:00:00.000Z").toISOString() : undefined,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error ?? "Failed to file pitch")
      }
      toast.success("Pitch filed")
      reset()
      setOpen(false)
      onFiled()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to file pitch")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setMoved(null) }}>
      <DialogTrigger asChild>
        <Button size="sm" variant={triggerVariant} className="gap-1">
          <Plus className="size-4" />
          File a pitch
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>File a pitch</DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between">
              <Label htmlFor="pitch-text">Pitch</Label>
              <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {text.length} / {PITCH_TEXT_MAX}
              </span>
            </div>
            <p id="pitch-text-hint" className="text-xs text-muted-foreground">
              A sentence or two — what people scan in the pool.
            </p>
            <textarea
              id="pitch-text"
              aria-describedby="pitch-text-hint"
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                if (moved && e.target.value.trim()) setMoved(null)
              }}
              onPaste={handlePitchPaste}
              rows={3}
              maxLength={PITCH_TEXT_MAX}
              placeholder="A caller says there's a pattern of unpermitted demolitions on the east side..."
              className="w-full rounded-md border bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
            {moved && (
              <div role="status" className="flex gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <p>
                    <span className="font-medium">
                      That looked like a full email ({moved.length.toLocaleString()} characters)
                    </span>
                    , so it went into Source material below. Add a one- or two-sentence pitch here.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {moved.subject && (
                      <button type="button" onClick={useSubjectAsPitch} className="font-medium underline underline-offset-2">
                        Use the subject line as the pitch
                      </button>
                    )}
                    <button type="button" onClick={undoMove} className="underline underline-offset-2">
                      Undo
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pitch-notes">
              Source material &amp; contact <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <p id="pitch-notes-hint" className="text-xs text-muted-foreground">
              Paste the whole email, release or call notes. Kept off the pool list — only shown on the pitch&apos;s own page.
            </p>
            <textarea
              id="pitch-notes"
              aria-describedby="pitch-notes-hint"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={8}
              maxLength={NOTES_MAX}
              placeholder="Tipster's name and number, the original email, links…"
              className="max-h-[40vh] w-full rounded-md border bg-muted/30 px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            />
            <div className="flex justify-between gap-3 text-xs text-muted-foreground">
              <span>Put the tipster&apos;s contact info here, not in the pitch.</span>
              {notes.length > 0 && <span className="shrink-0 tabular-nums">{notes.length.toLocaleString()} characters</span>}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Shelf life</Label>
            {!evergreen && (
              <>
                <Input
                  id="pitch-expires"
                  type="date"
                  aria-label="Expires on (optional)"
                  className="w-auto text-base"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Defaults to 7 days out if left blank. Extended automatically once claimed and sent to budget.
                </p>
              </>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={evergreen} onCheckedChange={(v) => setEvergreen(v === true)} />
              Evergreen — good any time, doesn&apos;t expire
            </label>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={submit} disabled={submitting || !text.trim()}>
            {submitting ? "Filing..." : "File pitch"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
