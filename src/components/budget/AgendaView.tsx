"use client"

import { useState, useCallback, useEffect, useMemo } from "react"
import useSWR from "swr"
import { format, parseISO } from "date-fns"
import { ChevronDown } from "lucide-react"
import { useDroppable, closestCenter } from "@dnd-kit/core"
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable"
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core"

import { toast } from "sonner"
import { Skeleton } from "@/components/ui/skeleton"
import { DndProvider } from "@/components/dnd/DndProvider"
import { SortableCard } from "@/components/dnd/SortableCard"
import { StoryCard } from "@/components/budget/StoryCard"
import { VideoCard } from "@/components/budget/VideoCard"
import { TIME_BUCKETS, dateToBucket, bucketToUtcStamp, compareAgendaOrder, pubTimeKey, todayString, cn, statusNeedsPubTime, PUB_TIME_REQUIRED_MESSAGE } from "@/lib/utils"
import { personIdsQueryParts, excludeReporterIdsQueryParts } from "@/lib/budget-query"
import type { StoryListItem, VideoWithRelations } from "@/types/index"
import type { AgendaDay, AgendaResponse } from "@/app/api/budget/agenda/route"
import { apiPath } from "@/lib/api-path"

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AgendaViewProps {
  date: string // YYYY-MM-DD, window start
  showStories: boolean
  showVideos: boolean
  selectMode: boolean
  selectedIds: Set<string>
  onToggleSelect: (compositeId: string, currentStatus: string) => void
  refreshTrigger: number
  /** Scope to only stories/videos assigned to these person IDs (team-filtered views). */
  personIds?: string[]
  /** Hide stories/videos whose only REPORTER assignees are in this list (Daily view team filter). */
  excludeReporterIds?: string[]
  /** SWR cache-key namespace, so a filtered view's cache never collides with the unfiltered one. */
  cacheKeyPrefix?: string
  /** "lg" bumps type/icon/spacing scale for meeting-room readability (Daily Agenda). Default unchanged. */
  size?: "default" | "lg"
}

// ─── Fetcher ──────────────────────────────────────────────────────────────────

const fetcher = (url: string) => fetch(apiPath(url)).then((r) => r.json())

// ─── Agenda Day Row ───────────────────────────────────────────────────────────

interface AgendaDayRowProps {
  dateKey: string
  label: string
  isToday: boolean
  itemIds: string[]
  count: number
  hideHeader?: boolean
  size?: "default" | "lg"
  children: React.ReactNode
}

function AgendaDayRow({ dateKey, label, isToday, itemIds, count, hideHeader, size = "default", children }: AgendaDayRowProps) {
  const { setNodeRef, isOver } = useDroppable({ id: dateKey })
  const isLg = size === "lg"

  return (
    <div className="space-y-2">
      {!hideHeader && (
        <div className={cn("flex items-center", isLg ? "gap-2.5" : "gap-2")}>
          <h3 className={cn(isLg ? "text-base" : "text-sm", "font-semibold", isToday && "text-primary")}>{label}</h3>
          {isToday && (
            <span className={cn(
              "rounded-full bg-primary/10 font-medium text-primary",
              isLg ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-[10px]",
            )}>
              Today
            </span>
          )}
          <span className={cn(
            "rounded-full bg-muted font-medium",
            isLg ? "px-2.5 py-1 text-sm text-foreground/70" : "px-2 py-0.5 text-xs text-muted-foreground",
          )}>
            {count}
          </span>
        </div>
      )}
      <div
        ref={setNodeRef}
        className={cn(
          "flex min-h-[64px] flex-col gap-2 rounded-lg border-2 border-dashed p-3 transition-colors",
          isOver ? "border-primary/60 bg-primary/5" : "border-border/40 bg-muted/10",
        )}
      >
        <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
          {children}
        </SortableContext>
        {count === 0 && (
          <p className={cn("py-1 text-center text-muted-foreground", isLg ? "text-sm" : "text-xs")}>Drop here</p>
        )}
      </div>
    </div>
  )
}

// ─── Droppable Bucket Section (agenda view) ───────────────────────────────────

function DroppableBucketSection({ id, label, size = "default", children }: {
  id: string
  label: string
  size?: "default" | "lg"
  children: React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <div ref={setNodeRef} className={cn("space-y-1.5 rounded-md transition-colors", isOver && "bg-primary/5")}>
      <p className={cn(
        "font-semibold uppercase tracking-wide border-t pt-1.5 mt-0.5 px-1",
        size === "lg" ? "text-sm text-foreground/70" : "text-xs text-muted-foreground",
      )}>
        {label}
      </p>
      {children}
    </div>
  )
}

// ─── Agenda View ──────────────────────────────────────────────────────────────

const BUCKET_NAMES: Record<string, string> = {
  MORNING:   "Early",
  MIDDAY:    "Morning",
  AFTERNOON: "Afternoon",
  EVENING:   "Evening",
}

export function AgendaView({
  date, showStories, showVideos, selectMode, selectedIds, onToggleSelect, refreshTrigger,
  personIds, excludeReporterIds, cacheKeyPrefix = "/api/budget/agenda", size = "default",
}: AgendaViewProps) {
  const isLg = size === "lg"
  const [activeId, setActiveId] = useState<string | null>(null)
  const [tbdExpanded, setTbdExpanded] = useState(false)

  const { cacheKey: personIdsKey, querySuffix } = personIdsQueryParts(personIds)
  const { cacheKey: excludeKey, querySuffix: excludeSuffix } = excludeReporterIdsQueryParts(excludeReporterIds)
  const queryUrl = `/api/budget/agenda?start=${date}${querySuffix}${excludeSuffix}`

  const { data, isLoading, mutate } = useSWR<AgendaResponse>(
    [cacheKeyPrefix, date, personIdsKey, excludeKey],
    () => fetcher(queryUrl),
    { refreshInterval: 30_000 }
  )

  const [localData, setLocalData] = useState<AgendaResponse | null>(null)
  const currentData = localData ?? data

  useEffect(() => {
    if (refreshTrigger > 0) mutate()
  }, [refreshTrigger, mutate])

  const safeDays: AgendaDay[] = useMemo(() => currentData?.days ?? [], [currentData])

  const allDateKeys = useMemo(
    () => new Set([...safeDays.map((d) => d.date), "TBD"]),
    [safeDays]
  )

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveId(String(event.active.id))
  }, [])

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      setActiveId(null)
      const { active, over } = event
      if (!over || !currentData) return

      const activeIdStr = String(active.id)
      const rawTarget = String(over.id)
      if (rawTarget === activeIdStr) return // dropped on itself — no-op

      const isStory = activeIdStr.startsWith("story-")
      const isVideo = activeIdStr.startsWith("video-")
      if (!isStory && !isVideo) return

      const itemId = isStory ? activeIdStr.slice("story-".length) : activeIdStr.slice("video-".length)

      const currentDays: AgendaDay[] = currentData.days ?? []
      const currentTbd: AgendaDay = currentData.tbd ?? { date: "TBD", stories: [], videos: [] }
      const allGroups: AgendaDay[] = [...currentDays, currentTbd]

      let sourceDate: string | null = null
      let sourceItem: StoryListItem | VideoWithRelations | null = null

      for (const group of allGroups) {
        if (isStory) {
          const story = group.stories.find((s) => s.id === itemId)
          if (story) { sourceDate = group.date; sourceItem = story; break }
        } else {
          const video = group.videos.find((v) => v.id === itemId)
          if (video) { sourceDate = group.date; sourceItem = video; break }
        }
      }

      if (!sourceDate || !sourceItem) return

      let targetDate: string = sourceDate
      let targetBucketId: string | null = null
      // Set only when `rawTarget` is a specific card's composite id — used
      // below to insert the moved item at that card's position rather than
      // always appending at the end of its bucket.
      let beforeCompositeId: string | null = null

      if (allDateKeys.has(rawTarget)) {
        targetDate = rawTarget
      } else if (rawTarget.includes("::")) {
        const [dateStr, bucketId] = rawTarget.split("::", 2)
        targetDate = dateStr
        targetBucketId = bucketId
      } else {
        beforeCompositeId = rawTarget
        for (const group of allGroups) {
          const tgt =
            group.stories.find((s) => `story-${s.id}` === rawTarget) ??
            group.videos.find((v) => `video-${v.id}` === rawTarget)
          if (tgt) {
            targetDate = group.date
            if (group.date === sourceDate) {
              targetBucketId =
                !tgt.onlinePubDateTBD && tgt.onlinePubDate
                  ? dateToBucket(new Date(tgt.onlinePubDate))
                  : group.date === "TBD" ? "TBD" : null
            }
            break
          }
        }
      }

      if (targetDate === sourceDate && !targetBucketId) return

      let newPubDate: string | null = null
      let newTBD = false

      // A drop inside the item's own bucket on its own day keeps its exact
      // time: the agenda is chronological, so it can't be moved past
      // neighbors with different times, and restamping it to the bucket
      // default would silently change its pub time.
      const sourceBucket =
        !sourceItem.onlinePubDateTBD && sourceItem.onlinePubDate
          ? dateToBucket(new Date(sourceItem.onlinePubDate))
          : "TBD"
      const staysInBucket =
        targetDate === sourceDate && targetBucketId === sourceBucket && sourceBucket !== "TBD"

      if (targetDate === "TBD") {
        newTBD = true
      } else if (staysInBucket) {
        newPubDate = new Date(sourceItem.onlinePubDate!).toISOString()
      } else if (targetBucketId) {
        const stamp = bucketToUtcStamp(targetDate, targetBucketId)
        if (stamp) {
          newPubDate = stamp
        } else {
          newTBD = true
        }
      } else if (!sourceItem.onlinePubDateTBD && sourceItem.onlinePubDate) {
        const existing = new Date(sourceItem.onlinePubDate)
        const h = String(existing.getUTCHours()).padStart(2, "0")
        const m = String(existing.getUTCMinutes()).padStart(2, "0")
        newPubDate = `${targetDate}T${h}:${m}:00.000Z`
      } else {
        // TBD item dropped on a day with no specific bucket target — assign
        // a plausible default time (Morning) rather than midnight, matching
        // how the explicit-bucket branch above assigns a bucket's default time.
        newPubDate = bucketToUtcStamp(targetDate, "MORNING")
      }

      if (newTBD && sourceBucket !== "TBD" && statusNeedsPubTime(sourceItem.status)) {
        toast.error(`${PUB_TIME_REQUIRED_MESSAGE}, so ${sourceItem.slug} can't move to TBD.`)
        return
      }

      const sameDay = targetDate === sourceDate
      const dateChanged =
        newTBD !== sourceItem.onlinePubDateTBD ||
        (!newTBD &&
          (!sourceItem.onlinePubDate ||
            new Date(sourceItem.onlinePubDate).toISOString() !== new Date(newPubDate!).toISOString()))

      // Manual order only matters among items that tie on sort key: the exact
      // pub time for dated items (a bucket drop stamps every item with the
      // bucket's default time), or the flat TBD list. Reordering and
      // sortOrder reindexing are scoped to the moved item's tie group.
      // positionHint is only trustworthy as an insertion point when it was
      // resolved from a same-bucket neighbor (targetBucketId set).
      const movingKey = newTBD ? "TBD" : pubTimeKey({ onlinePubDate: newPubDate })
      const positionHint = targetBucketId ? beforeCompositeId : null

      function reorder<T extends { id: string; sortOrder: number; onlinePubDate: Date | string | null }>(
        list: T[],
        moving: T,
        prefix: "story" | "video"
      ) {
        const rest = list.filter((x) => x.id !== moving.id)
        const tied = rest.filter((x) => pubTimeKey(x) === movingKey)
        const others = rest.filter((x) => pubTimeKey(x) !== movingKey)
        let insertIndex = tied.length
        const hintIdx = positionHint ? tied.findIndex((x) => `${prefix}-${x.id}` === positionHint) : -1
        if (hintIdx !== -1) insertIndex = hintIdx
        // Dropped inside its own bucket but not next to a same-time neighbor:
        // chronological order already decides its place, nothing to do.
        if (staysInBucket && hintIdx === -1) return { rebuilt: list, sortPatches: [] }
        tied.splice(insertIndex, 0, moving)
        const sortPatches = tied
          .map((item, index) => ({ id: item.id, sortOrder: index, changed: item.sortOrder !== index }))
          .filter((p) => p.changed)
          .map(({ id, sortOrder }) => ({ id, sortOrder }))
        // Apply the new indexes locally too — render sorts by time then
        // sortOrder, so stale values would flash the old order until refetch.
        const reindexed = tied.map((item, index) => ({ ...item, sortOrder: index }))
        return { rebuilt: [...others, ...reindexed], sortPatches }
      }

      const findGroup = (d: string): AgendaDay =>
        d === "TBD" ? currentTbd : currentDays.find((g) => g.date === d) ?? { date: d, stories: [], videos: [] }

      let updatedDays: AgendaDay[]
      let updatedTbd: AgendaDay
      let sortPatches: { id: string; sortOrder: number }[]

      if (isStory) {
        const movingItem: StoryListItem = {
          ...(sourceItem as StoryListItem),
          onlinePubDate: newPubDate as unknown as Date | null,
          onlinePubDateTBD: newTBD,
        }
        const { rebuilt, sortPatches: patches } = reorder(findGroup(targetDate).stories, movingItem, "story")
        sortPatches = patches

        updatedDays = currentDays.map((day) => {
          if (day.date === targetDate) return { ...day, stories: rebuilt }
          if (day.date === sourceDate && !sameDay) return { ...day, stories: day.stories.filter((x) => x.id !== itemId) }
          return day
        })
        updatedTbd =
          targetDate === "TBD"
            ? { ...currentTbd, stories: rebuilt }
            : sourceDate === "TBD" && !sameDay
              ? { ...currentTbd, stories: currentTbd.stories.filter((x) => x.id !== itemId) }
              : currentTbd
      } else {
        const movingItem: VideoWithRelations = {
          ...(sourceItem as VideoWithRelations),
          onlinePubDate: newPubDate as unknown as Date | null,
          onlinePubDateTBD: newTBD,
        }
        const { rebuilt, sortPatches: patches } = reorder(findGroup(targetDate).videos, movingItem, "video")
        sortPatches = patches

        updatedDays = currentDays.map((day) => {
          if (day.date === targetDate) return { ...day, videos: rebuilt }
          if (day.date === sourceDate && !sameDay) return { ...day, videos: day.videos.filter((x) => x.id !== itemId) }
          return day
        })
        updatedTbd =
          targetDate === "TBD"
            ? { ...currentTbd, videos: rebuilt }
            : sourceDate === "TBD" && !sameDay
              ? { ...currentTbd, videos: currentTbd.videos.filter((x) => x.id !== itemId) }
              : currentTbd
      }

      if (!dateChanged && sortPatches.length === 0) return // dropped back where it started

      setLocalData({ ...currentData, days: updatedDays, tbd: updatedTbd })

      try {
        const requests: Promise<Response>[] = sortPatches.map((p) =>
          fetch(apiPath(isStory ? `/api/stories/${p.id}` : `/api/videos/${p.id}`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sortOrder: p.sortOrder }),
          })
        )

        if (dateChanged) {
          const patchBody: Record<string, unknown> = newTBD
            ? { onlinePubDateTBD: true, onlinePubDate: null }
            : { onlinePubDateTBD: false, onlinePubDate: newPubDate }
          requests.push(
            fetch(apiPath(isStory ? `/api/stories/${itemId}` : `/api/videos/${itemId}`), {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(patchBody),
            })
          )
        }

        const results = await Promise.all(requests)
        if (results.some((r) => !r.ok)) {
          throw new Error("One or more PATCH requests failed")
        }
      } catch (err) {
        console.error("Failed to update agenda item:", err)
        setLocalData(null)
        toast.error("Couldn't save — change reverted.")
      } finally {
        await mutate()
        setLocalData(null)
      }
    },
    [currentData, allDateKeys, mutate]
  )

  function overlayContent() {
    if (!activeId || !currentData) return null

    const currentDays: AgendaDay[] = currentData.days ?? []
    const currentTbd: AgendaDay = currentData.tbd ?? { date: "TBD", stories: [], videos: [] }
    const allGroups: AgendaDay[] = [...currentDays, currentTbd]

    if (activeId.startsWith("story-")) {
      const id = activeId.slice("story-".length)
      for (const group of allGroups) {
        const story = group.stories.find((s) => s.id === id)
        if (story) return <StoryCard story={story} isDragging showWordCount showPhotoIndicator videoCount={story.videos.length} size={size} />
      }
    }

    if (activeId.startsWith("video-")) {
      const id = activeId.slice("video-".length)
      for (const group of allGroups) {
        const video = group.videos.find((v) => v.id === id)
        if (video) return <VideoCard video={video} isDragging size={size} />
      }
    }

    return null
  }

  const today = todayString()

  if (isLoading && !data) {
    return (
      <div className="space-y-6">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-16 w-full rounded-lg" />
          </div>
        ))}
      </div>
    )
  }

  if (!currentData) return null

  const tbdGroup: AgendaDay = currentData.tbd ?? { date: "TBD", stories: [], videos: [] }
  const tbdStories = showStories ? tbdGroup.stories : []
  const tbdVideos = showVideos ? tbdGroup.videos : []
  const tbdCount = tbdStories.length + tbdVideos.length

  return (
    <DndProvider
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      overlayContent={overlayContent()}
      collisionDetection={closestCenter}
    >
      <div className="space-y-6">
        {tbdCount > 0 && (
          <div className="space-y-3">
            <button
              onClick={() => setTbdExpanded((v) => !v)}
              className={cn("flex items-center text-muted-foreground hover:text-foreground", isLg ? "gap-2.5 text-base" : "gap-2 text-sm")}
            >
              <ChevronDown className={cn("transition-transform", isLg ? "size-5" : "size-4", tbdExpanded && "rotate-180")} />
              <span className="font-medium">TBD — No scheduled date</span>
              <span className={cn("rounded-full bg-muted font-medium", isLg ? "px-2.5 py-1 text-sm" : "px-2 py-0.5 text-xs")}>
                {tbdCount}
              </span>
            </button>

            {tbdExpanded && (() => {
              const tbdMerged = [
                ...tbdStories.map((item) => ({ kind: "story" as const, item })),
                ...tbdVideos.map((item) => ({ kind: "video" as const, item })),
              ]
              const tbdItemIds = tbdMerged.map((m) => `${m.kind}-${m.item.id}`)

              return (
                <div className="border-l-2 border-border/40 pl-6">
                  <AgendaDayRow
                    dateKey="TBD"
                    label=""
                    isToday={false}
                    itemIds={tbdItemIds}
                    count={tbdCount}
                    hideHeader
                    size={size}
                  >
                    {tbdMerged.map((m) => (
                      <SortableCard key={`${m.kind}-${m.item.id}`} id={`${m.kind}-${m.item.id}`} handle disabled={selectMode}>
                        {m.kind === "story"
                          ? <StoryCard
                              story={m.item}
                              showWordCount
                              showPhotoIndicator
                              videoCount={m.item.videos.length}
                              budgetLineClamp={3}
                              selectMode={selectMode}
                              isSelected={selectedIds.has(`story-${m.item.id}`)}
                              onToggleSelect={() => onToggleSelect(`story-${m.item.id}`, m.item.status)}
                              size={size}
                            />
                          : <VideoCard
                              video={m.item as VideoWithRelations}
                              budgetLineClamp={3}
                              selectMode={selectMode}
                              isSelected={selectedIds.has(`video-${m.item.id}`)}
                              onToggleSelect={() => onToggleSelect(`video-${m.item.id}`, m.item.status)}
                              size={size}
                            />}
                      </SortableCard>
                    ))}
                  </AgendaDayRow>
                </div>
              )
            })()}
          </div>
        )}

        {(currentData.days ?? []).map((group) => {
          const label = format(parseISO(group.date), "EEEE, MMMM d")
          const isToday = group.date === today

          const stories = showStories ? group.stories : []
          const videos = showVideos ? group.videos : []

          // Chronological; among items sharing an exact time, stories come
          // before videos and sortOrder orders within each type (sortOrder is
          // indexed per type, so it isn't comparable across them).
          const merged: Array<
            | { kind: "story"; item: StoryListItem }
            | { kind: "video"; item: VideoWithRelations }
          > = [
            ...stories.map((item) => ({ kind: "story" as const, item })),
            ...videos.map((item) => ({ kind: "video" as const, item })),
          ].sort(
            (a, b) =>
              compareAgendaOrder(
                { onlinePubDate: a.item.onlinePubDate, sortOrder: 0 },
                { onlinePubDate: b.item.onlinePubDate, sortOrder: 0 },
              ) ||
              (a.kind !== b.kind ? (a.kind === "story" ? -1 : 1) : a.item.sortOrder - b.item.sortOrder),
          )

          const itemIds = merged.map((m) => `${m.kind}-${m.item.id}`)
          const count = merged.length

          const bucketGroups = TIME_BUCKETS
            .filter((b) => b.id !== "TBD")
            .map((b) => ({
              bucket: b,
              items: merged.filter((m) =>
                m.item.onlinePubDate
                  ? dateToBucket(new Date(m.item.onlinePubDate)) === b.id
                  : false
              ),
            }))
            .filter((bg) => bg.items.length > 0)

          return (
            <AgendaDayRow
              key={group.date}
              dateKey={group.date}
              label={label}
              isToday={isToday}
              itemIds={itemIds}
              count={count}
              size={size}
            >
              <div className="space-y-3">
                {bucketGroups.map((bg) => (
                  <DroppableBucketSection
                    key={bg.bucket.id}
                    id={`${group.date}::${bg.bucket.id}`}
                    label={`${BUCKET_NAMES[bg.bucket.id]} · ${bg.bucket.label}`}
                    size={size}
                  >
                    {bg.items.map((m) => (
                      <SortableCard key={`${m.kind}-${m.item.id}`} id={`${m.kind}-${m.item.id}`} handle disabled={selectMode}>
                        {m.kind === "story"
                          ? <StoryCard
                              story={m.item}
                              showWordCount
                              showPhotoIndicator
                              videoCount={m.item.videos.length}
                              budgetLineClamp={3}
                              selectMode={selectMode}
                              isSelected={selectedIds.has(`story-${m.item.id}`)}
                              onToggleSelect={() => onToggleSelect(`story-${m.item.id}`, m.item.status)}
                              size={size}
                            />
                          : <VideoCard
                              video={m.item as VideoWithRelations}
                              budgetLineClamp={3}
                              selectMode={selectMode}
                              isSelected={selectedIds.has(`video-${m.item.id}`)}
                              onToggleSelect={() => onToggleSelect(`video-${m.item.id}`, m.item.status)}
                              size={size}
                            />}
                      </SortableCard>
                    ))}
                  </DroppableBucketSection>
                ))}
              </div>
            </AgendaDayRow>
          )
        })}
      </div>
    </DndProvider>
  )
}
