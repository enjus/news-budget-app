"use client"

import { useState } from "react"
import { useSearchParams } from "next/navigation"
import { useShiftPages } from "@/lib/hooks/useShifts"
import { addDays } from "@/lib/utils"
import { clampToScheduleStart, scheduleToday } from "@/lib/schedule"
import { ShiftsView } from "./ShiftsView"

/** Default window: six months from the start date. */
const DEFAULT_RANGE_DAYS = 182
/** How far each "Load more" at the bottom of the list extends it. */
const LOAD_MORE_DAYS = 91

/** Owns the date-range state and the SWR fetch; ShiftsView is a pure render —
 *  follows the page -> Wrapper -> View convention (issue #19 §5). Default
 *  window is today through +182 days (six months), editable to whatever range
 *  the season being keyed in actually needs, and "Load more" at the bottom
 *  appends the next three months. `?start=YYYY-MM-DD` opens the window there
 *  instead — how the availability picker's "change it on the Shifts page"
 *  link lands on the shift in question. */
export function ShiftsWrapper() {
  // Issue #85: nothing before the cutover is tracked, so until then the
  // default window opens at the cutover rather than today.
  const requested = useSearchParams().get("start")
  const initialStart = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? clampToScheduleStart(requested) : scheduleToday()
  const [start, setStart] = useState(initialStart)
  const [end, setEnd] = useState(() => addDays(initialStart, DEFAULT_RANGE_DAYS))
  const { roster, days, hasData, loadedEnd, rangeError, isLoading, isLoadingMore, error, loadMore, mutate } = useShiftPages(start, end, LOAD_MORE_DAYS)

  return (
    <ShiftsView
      start={start}
      end={end}
      loadedEnd={loadedEnd}
      onRangeChange={(s, e) => { setStart(clampToScheduleStart(s)); setEnd(e) }}
      roster={roster}
      days={days}
      hasData={hasData}
      rangeError={rangeError}
      isLoading={isLoading}
      isLoadingMore={isLoadingMore}
      loadFailed={error !== undefined}
      onLoadMore={loadMore}
      onRetry={() => mutate()}
      onSaved={() => mutate()}
    />
  )
}
