import useSWR from "swr"
import useSWRInfinite from "swr/infinite"
import { shiftRangeError, type ShiftConflictInfo } from "@/lib/schedule"
import { addDays } from "@/lib/utils"

export type { ShiftConflictInfo }

export interface ShiftRoleAssignment {
  id: string
  personId: string
  name: string
  note: string | null
  conflict: ShiftConflictInfo | null
}

export interface ShiftDay {
  date: string
  holiday: { id: string; label: string } | null
  /** true when this date has no weekend/holiday basis — an ad-hoc coverage
   *  day (e.g. a weeknight protest) that exists only because it has an
   *  assignment. */
  adHoc: boolean
  roles: Record<string, ShiftRoleAssignment[]>
}

export interface ShiftRosterPerson {
  id: string
  name: string
}

interface ShiftsResponse {
  start: string
  end: string
  roster: ShiftRosterPerson[]
  days: ShiftDay[]
}

/** Shift days (weekends + observed holidays) over an arbitrary window
 *  (GET /api/schedule/shifts), for /schedule/shifts and the homepage rail's
 *  next-three-days module. Roster-wide, read-open —
 *  no session dependency. */
export function useShifts(start: string, end: string) {
  const { data, isLoading, error, mutate } = useSWR<ShiftsResponse>(`/api/schedule/shifts?start=${start}&end=${end}`)

  return {
    start: data?.start ?? start,
    end: data?.end ?? end,
    roster: data?.roster ?? [],
    days: data?.days ?? [],
    /** false until the first response arrives — `days` is [] while loading too. */
    hasData: data !== undefined,
    isLoading,
    error,
    mutate,
  }
}

/** /schedule/shifts' paged read: page 0 is [start, end], and each further
 *  page (`loadMore()`) is the next `step` days after the last. Paged rather
 *  than widening one window because GET /api/schedule/shifts caps a request
 *  at SHIFT_RANGE_MAX_DAYS. Changing `start` or `end` changes page 0's key,
 *  which resets to one page. An invalid range (blank, reversed, too long) is
 *  reported as `rangeError` and never fetched. Pages fetch in parallel, so
 *  `mutate()` (which revalidates every loaded page) costs one round trip,
 *  not one per page; pages after the first skip the roster (`roster=0`). */
export function useShiftPages(start: string, end: string, step: number) {
  const rangeError = shiftRangeError(start, end)
  const { data, size, setSize, isLoading, isValidating, error, mutate } = useSWRInfinite<ShiftsResponse>(
    (index) => {
      if (rangeError) return null
      if (index === 0) return `/api/schedule/shifts?start=${start}&end=${end}`
      return `/api/schedule/shifts?start=${addDays(end, 1 + (index - 1) * step)}&end=${addDays(end, index * step)}&roster=0`
    },
    { parallel: true },
  )
  const loaded = rangeError ? undefined : data

  return {
    roster: loaded?.[0]?.roster ?? [],
    days: loaded?.flatMap((page) => page.days) ?? [],
    /** false until page 0 arrives — `days` is [] while loading too. */
    hasData: loaded !== undefined,
    /** Last date actually loaded (the last page that arrived), or null
     *  before any has. A failed "Load more" doesn't move it. */
    loadedEnd: loaded && loaded.length > 0 ? loaded[loaded.length - 1].end : null,
    rangeError,
    /** True only for the first page — later pages use `isLoadingMore`, so
     *  the list already shown stays put while the next chunk arrives. */
    isLoading: !rangeError && isLoading,
    isLoadingMore: isValidating && loaded !== undefined && loaded.length < size,
    /** Set when the latest fetch failed; `loaded` keeps the pages that did. */
    error: rangeError ? undefined : error,
    /** Asks for one page past what has actually loaded, so after a failed
     *  load the same call retries that page rather than skipping past it. */
    loadMore: () => setSize((loaded?.length ?? 0) + 1),
    mutate,
  }
}
