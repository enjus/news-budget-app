"use client"

import { useMemo, useState } from "react"
import { useSession } from "next-auth/react"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Skeleton } from "@/components/ui/skeleton"
import { PitchRow } from "@/components/budget/PitchRow"
import { usePitches } from "@/lib/hooks/usePitches"
import { FilePitchDialog } from "@/components/budget/FilePitchDialog"
import { canCreateContent } from "@/lib/utils"
import type { PitchListItem } from "@/types"

export function PitchesView() {
  const { pitches, isLoading, mutate } = usePitches()
  const { data: session } = useSession()
  const currentUserId = session?.user?.id
  const currentPersonId = session?.user?.personId
  const [query, setQuery] = useState("")
  const [mineOnly, setMineOnly] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return pitches.filter((p) => {
      if (mineOnly) {
        // "Mine" = pitches I filed, or pitches I've claimed — either counts as
        // mine, since claiming (not filing) is how most pitches end up "yours".
        const filedByMe = p.createdByUser?.id === currentUserId
        const claimedByMe = p.assignments.some((a) => a.person?.id === currentPersonId)
        if (!filedByMe && !claimedByMe) return false
      }
      if (q && !p.pitchText?.toLowerCase().includes(q)) return false
      return true
    })
  }, [pitches, query, mineOnly, currentUserId, currentPersonId])

  const claimed = filtered.filter((p) => p.assignments.length > 0)
    .sort((a, b) => compareExpiry(a.expiresAt, b.expiresAt))
  const unclaimed = filtered.filter((p) => p.assignments.length === 0)
  const expiring = unclaimed.filter((p) => p.expiresAt)
    .sort((a, b) => compareExpiry(a.expiresAt, b.expiresAt))
  const evergreen = unclaimed.filter((p) => !p.expiresAt)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Pitches</h1>
          <p className="text-sm text-muted-foreground">
            Story ideas nobody owns yet. Visible to everyone until claimed and sent to budget.
          </p>
        </div>
        {/* POST /api/pitches requires canCreateContent; don't offer a dialog that would be refused. */}
        {session && canCreateContent(session.user.appRole) && <FilePitchDialog onFiled={() => mutate()} />}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search pitches"
          className="max-w-xs text-base"
        />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={mineOnly} onCheckedChange={(v) => setMineOnly(v === true)} />
          Mine
        </label>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="space-y-8">
          <PitchSection
            title="Expiring"
            emptyText="No expiring pitches."
            items={expiring}
            onUpdate={mutate}
          />
          <PitchSection
            title="Evergreen"
            emptyText="No evergreen pitches."
            items={evergreen}
            onUpdate={mutate}
          />
          <PitchSection
            title="Claimed"
            emptyText="Nobody has claimed a pitch yet."
            items={claimed}
            onUpdate={mutate}
            deemphasized
          />
        </div>
      )}
    </div>
  )
}

function compareExpiry(a: string | Date | null, b: string | Date | null): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  return new Date(a).getTime() - new Date(b).getTime()
}

function PitchSection({
  title,
  emptyText,
  items,
  onUpdate,
  deemphasized,
}: {
  title: string
  emptyText: string
  items: PitchListItem[]
  onUpdate: () => void
  deemphasized?: boolean
}) {
  return (
    <section className={`space-y-2 ${deemphasized ? "opacity-80" : ""}`}>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {title} ({items.length})
      </h2>
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        </div>
      ) : (
        <div className="space-y-1">
          {items.map((pitch) => (
            <PitchRow key={pitch.id} pitch={pitch} onUpdate={onUpdate} />
          ))}
        </div>
      )}
    </section>
  )
}
