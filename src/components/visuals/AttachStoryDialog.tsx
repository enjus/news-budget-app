"use client"

import { useEffect, useState } from "react"
import { Loader2, Unlink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { apiPath } from "@/lib/api-path"
import type { SearchResult } from "@/app/api/search/route"

interface AttachStoryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The story the request is on now, left out of the results; null when unplaced. */
  currentStoryId: string | null
  /** That story's slug, named in the unattach confirmation. */
  currentStorySlug?: string | null
  /**
   * Resolves when the PATCH finishes; the dialog closes on true. `null` means
   * "No story (unattach)", offered only when the request is on a story.
   */
  onPick: (story: { id: string; slug: string } | null) => Promise<boolean>
}

const UNATTACH = "__unattach__"

/**
 * Story picker for "Attach to story" / "Change story": when the
 * request is on a story, a first option "No story (unattach)" with an inline
 * confirmation naming that story (Dec 16: for a request put on the wrong
 * story when the right one doesn't exist yet). Then a search box
 * over GET /api/search, stories only. That endpoint already leaves out shelved
 * stories (the PATCH refuses them too) and includes pitches, and only covers
 * the ±90-day window around today plus TBD, like the global search.
 */
export function AttachStoryDialog({ open, onOpenChange, currentStoryId, currentStorySlug, onPick }: AttachStoryDialogProps) {
  const [query, setQuery] = useState("")
  const [debounced, setDebounced] = useState("")
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [picking, setPicking] = useState<string | null>(null)
  const [confirmUnattach, setConfirmUnattach] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250)
    return () => clearTimeout(t)
  }, [query])

  const shouldSearch = debounced.length >= 2

  useEffect(() => {
    if (!open || !shouldSearch) return
    let cancelled = false
    async function run() {
      setLoading(true)
      try {
        const r = await fetch(apiPath(`/api/search?${new URLSearchParams({ q: debounced })}`))
        const data = await r.json()
        if (!cancelled) setResults((data.results ?? []) as SearchResult[])
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [debounced, open, shouldSearch])

  const stories = shouldSearch ? results.filter((r) => r.type === "story" && r.id !== currentStoryId) : []

  function handleOpenChange(next: boolean) {
    if (!next) {
      setQuery("")
      setDebounced("")
      setResults([])
      setConfirmUnattach(false)
    }
    onOpenChange(next)
  }

  async function pick(story: SearchResult) {
    setPicking(story.id)
    try {
      if (await onPick({ id: story.id, slug: story.slug })) handleOpenChange(false)
    } finally {
      setPicking(null)
    }
  }

  async function unattach() {
    setPicking(UNATTACH)
    try {
      if (await onPick(null)) handleOpenChange(false)
    } finally {
      setPicking(null)
    }
  }

  const storyName = currentStorySlug || "its story"

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{currentStoryId ? "Change story" : "Attach to a story"}</DialogTitle>
          <DialogDescription>
            {currentStoryId ? "Search by slug or budget line, or take it off its story." : "Search by slug or budget line."}
          </DialogDescription>
        </DialogHeader>

        <Input
          autoFocus
          autoComplete="off"
          placeholder="Search stories"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        <div className="max-h-72 space-y-1 overflow-y-auto">
          {currentStoryId &&
            (confirmUnattach ? (
              <div role="group" aria-label="Confirm unattach" className="space-y-2 rounded-md border px-3 py-2">
                <p className="text-sm">
                  Unattach this request from <span className="font-medium">{storyName}</span>? It keeps its status and
                  assignee, and won&apos;t be on any story until it&apos;s attached again.
                </p>
                <div className="flex gap-2">
                  <Button size="sm" variant="destructive" disabled={picking !== null} onClick={unattach}>
                    {picking === UNATTACH && <Loader2 className="size-3 animate-spin" />}
                    Unattach
                  </Button>
                  <Button size="sm" variant="ghost" disabled={picking !== null} onClick={() => setConfirmUnattach(false)}>
                    Keep it on {storyName}
                  </Button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={picking !== null}
                onClick={() => setConfirmUnattach(true)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
              >
                <Unlink className="size-4 shrink-0 text-muted-foreground" />
                <span className="text-sm font-medium">No story (unattach)</span>
              </button>
            ))}
          {!shouldSearch ? (
            <p className="px-1 py-2 text-sm text-muted-foreground">Type at least two characters.</p>
          ) : loading && stories.length === 0 ? (
            <p className="flex items-center gap-2 px-1 py-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Searching…
            </p>
          ) : stories.length === 0 ? (
            <p className="px-1 py-2 text-sm text-muted-foreground">No stories match.</p>
          ) : (
            stories.map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={picking !== null}
                onClick={() => pick(s)}
                className="w-full rounded-md px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
              >
                <span className="block text-sm font-medium">
                  {s.slug}
                  {s.isPitch && <span className="ml-2 text-xs font-normal text-muted-foreground">Pitch</span>}
                  {picking === s.id && <Loader2 className="ml-2 inline size-3 animate-spin" />}
                </span>
                <span className="block truncate text-xs text-muted-foreground">{s.budgetLine}</span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
