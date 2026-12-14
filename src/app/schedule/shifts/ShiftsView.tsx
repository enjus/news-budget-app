"use client"

import { SCHEDULE_START_DATE, SCHEDULE_START_LABEL, isBeforeScheduleStart, shortDateWithYear } from "@/lib/schedule"
import { FloorDateInput } from "@/components/schedule/FloorDateInput"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { ShiftRoleSlot } from "@/components/schedule/ShiftRoleSlot"
import { SHIFT_ROLE_LABELS, SHIFT_ROLES, weekdayAbbrev, shortDate } from "@/lib/utils"
import type { ShiftDay, ShiftRosterPerson } from "@/lib/hooks/useShifts"

interface ShiftsViewProps {
  start: string
  end: string
  /** Last date actually loaded: `end` plus whatever "Load more" has added,
   *  or null before the first page arrives. */
  loadedEnd: string | null
  onRangeChange: (start: string, end: string) => void
  roster: ShiftRosterPerson[]
  days: ShiftDay[]
  /** false until the first page arrives. */
  hasData: boolean
  /** Why Start/End can't be loaded (blank, reversed, too long), or null. */
  rangeError: string | null
  isLoading: boolean
  isLoadingMore: boolean
  /** The latest fetch failed — the first page, a "Load more", or a refresh. */
  loadFailed: boolean
  onLoadMore: () => void
  onRetry: () => void
  onSaved: () => void
}

function emptyRoles(): Record<string, []> {
  return Object.fromEntries(SHIFT_ROLES.map((r) => [r, []]))
}

export function ShiftsView({
  start, end, loadedEnd, onRangeChange, roster, days, hasData, rangeError,
  isLoading, isLoadingMore, loadFailed, onLoadMore, onRetry, onSaved,
}: ShiftsViewProps) {
  // Local-only placeholders for a shift day added directly by date (issue
  // #19 §6 extension — an ad-hoc coverage day like a weeknight protest,
  // which has no weekend/holiday basis of its own). A placeholder exists
  // purely so there's a row to add the first assignment to; once that
  // assignment is saved, the server starts returning the real day (see
  // mergeShiftDays()) and the check below drops the now-redundant
  // placeholder.
  const [manualDates, setManualDates] = useState<string[]>([])
  const [newDate, setNewDate] = useState("")

  // Adjusted during render rather than in an effect when `days` changes
  // (https://react.dev/learn/you-might-not-need-an-effect).
  const [prevDays, setPrevDays] = useState(days)
  if (days !== prevDays) {
    setPrevDays(days)
    setManualDates((prev) => prev.filter((d) => !days.some((day) => day.date === d)))
  }

  const combinedDays = useMemo(() => {
    const existing = new Set(days.map((d) => d.date))
    const placeholders: ShiftDay[] = manualDates
      .filter((d) => !existing.has(d))
      .map((date) => ({ date, holiday: null, adHoc: true, roles: emptyRoles() }))
    return [...days, ...placeholders].sort((a, b) => a.date.localeCompare(b.date))
  }, [days, manualDates])
  // Once "Load more" runs the list past a new year, bare "Sat 1/2" headers
  // would repeat, so every header carries its year.
  const spansYears =
    combinedDays.length > 0 && combinedDays[0].date.slice(0, 4) !== combinedDays[combinedDays.length - 1].date.slice(0, 4)

  function handleAddDay() {
    if (!newDate) return
    if (isBeforeScheduleStart(newDate)) {
      toast.error(`The schedule starts ${SCHEDULE_START_LABEL}.`)
      return
    }
    if (!loadedEnd) {
      toast.error("Fix the date range above first.")
      return
    }
    if (newDate < start || newDate > loadedEnd) {
      toast.error(`Pick a date from ${shortDateWithYear(start)} through ${shortDateWithYear(loadedEnd)}, or change the range or use Load more first.`)
      return
    }
    setManualDates((prev) => (prev.includes(newDate) ? prev : [...prev, newDate]))
    setNewDate("")
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 space-y-6">
      <h1 className="text-xl font-semibold">Shifts</h1>

      <div className="flex items-end gap-3 flex-wrap">
        <div className="space-y-1.5">
          <Label htmlFor="shifts-start">Start</Label>
          <FloorDateInput id="shifts-start" className="text-base" value={start} onCommit={(v) => onRangeChange(v, end)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="shifts-end">End</Label>
          <Input
            id="shifts-end"
            type="date"
            className="text-base"
            value={end}
            min={SCHEDULE_START_DATE}
            onChange={(e) => onRangeChange(start, e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="shifts-add-day">Add a shift day</Label>
          <div className="flex gap-2">
            <Input
              id="shifts-add-day"
              type="date"
              className="text-base"
              value={newDate}
              min={SCHEDULE_START_DATE}
              onChange={(e) => setNewDate(e.target.value)}
            />
            <Button variant="outline" onClick={handleAddDay} disabled={!newDate}>
              Add
            </Button>
          </div>
        </div>
      </div>

      {rangeError ? (
        <p role="alert" className="text-sm text-destructive">{rangeError}</p>
      ) : isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-lg" />
          ))}
        </div>
      ) : !hasData ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
          {loadFailed ? "Couldn't load shifts." : "Loading…"}
          {loadFailed && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {combinedDays.length === 0 && (
            <p className="text-sm text-muted-foreground">No shift days in this range.</p>
          )}
          {combinedDays.map((day) => (
            <div key={day.date} className="rounded-lg border p-3 space-y-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">
                  {weekdayAbbrev(day.date)} {spansYears ? shortDateWithYear(day.date) : shortDate(day.date)}
                </span>
                {day.holiday && (
                  <Badge variant="secondary" title={day.holiday.label}>
                    {day.holiday.label}
                  </Badge>
                )}
                {day.adHoc && (
                  <Badge variant="outline" title="Added directly — not a standing weekend or holiday">
                    Added
                  </Badge>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {SHIFT_ROLES.map((role) => (
                  <ShiftRoleSlot
                    key={role}
                    date={day.date}
                    shiftRole={role}
                    roleLabel={SHIFT_ROLE_LABELS[role]}
                    assignments={day.roles[role] ?? []}
                    roster={roster}
                    onSaved={onSaved}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-col items-center gap-1 pt-2">
            {/* mutate() refetches pages 0..size-1, so this retries a failed
                "Load more" page as well as a failed refresh after a save. */}
            {loadFailed && !isLoadingMore && (
              <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
                Couldn&apos;t load some shift days.
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              </div>
            )}
            <Button variant="outline" onClick={onLoadMore} disabled={isLoadingMore}>
              {isLoadingMore ? "Loading…" : "Load more"}
            </Button>
            {loadedEnd && (
              <p className="text-xs text-muted-foreground">
                Showing {shortDateWithYear(start)} through {weekdayAbbrev(loadedEnd)} {shortDateWithYear(loadedEnd)}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
