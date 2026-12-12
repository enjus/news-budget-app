import useSWR from "swr"
import useSWRInfinite from "swr/infinite"
import type { ShiftConflictInfo } from "@/lib/schedule"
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
 *  at 400 days — a stretched single window would hit it after a load or two.
 *  Changing `start` or `end` changes page 0's key, which resets to one page.
 *  `mutate()` revalidates every loaded page. */
export function useShiftPages(start: string, end: string, step: number) {
  const { data, size, setSize, isLoading, isValidating, error, mutate } = useSWRInfinite<ShiftsResponse>(
    (index) => {
      const pageStart = index === 0 ? start : addDays(end, 1 + (index - 1) * step)
      const pageEnd = index === 0 ? end : addDays(end, index * step)
      return `/api/schedule/shifts?start=${pageStart}&end=${pageEnd}`
    },
  )

  return {
    roster: data?.[0]?.roster ?? [],
    days: data?.flatMap((page) => page.days) ?? [],
    /** Last date covered by the pages requested so far. */
    loadedEnd: addDays(end, (size - 1) * step),
    /** True only for the first page — later pages use `isLoadingMore`, so
     *  the list already shown stays put while the next chunk arrives. */
    isLoading,
    isLoadingMore: isValidating && data !== undefined && data.length < size,
    loadMore: () => setSize(size + 1),
    error,
    mutate,
  }
}
