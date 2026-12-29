// Pure grouping of already-resolved day verdicts for the absence board
// (issue #19 §5) — no re-derivation of resolveDay()'s precedence rules, just
// bucketing what the API already resolved. Colocated with its test per the
// same "pure function, unit-tested" precedent as computeWeekDiff() etc. in
// src/lib/schedule.ts.

import type { DaySchedulePerson, DayShiftAssignment } from "@/lib/hooks/useDaySchedule"
import { findObservedHoliday } from "@/lib/schedule"
import { dateOnly } from "@/lib/utils"

export interface GroupedDay {
  out: DaySchedulePerson[]
  halfDay: DaySchedulePerson[]
  unavailable: DaySchedulePerson[]
  /** Empty on a weekend, where being off is the norm. */
  regularlyOff: DaySchedulePerson[]
  /** Weekends only: working the whole day (standing pattern or an explicit
   *  WORKING entry) without a shift role. */
  working: DaySchedulePerson[]
}

/** Whether an observed HOLIDAY marker covers `date` — on one, the board lists
 *  only the shift roster, since everyone else is assumed to be off. Thin wrapper over the
 *  shared findObservedHoliday() (src/lib/schedule.ts) rather than its own
 *  copy of the date-range/kind/observed check. */
export function isObservedHoliday(
  date: string,
  markers: { kind: string; observed: boolean; label: string; startDate: string | Date; endDate: string | Date }[]
): { label: string } | null {
  const holiday = findObservedHoliday(date, markers)
  return holiday ? { label: holiday.label } : null
}

/** Saturday or Sunday: the standing shift days, when most of the roster is
 *  off. A weekday that merely has an ad-hoc shift isn't one — nearly everyone
 *  works it, so it stays an absence board. */
export function isWeekend(date: string): boolean {
  const weekday = dateOnly(date).getUTCDay()
  return weekday === 0 || weekday === 6
}

/** Buckets a non-holiday date. `shiftPersonIds` are the people already in the
 *  "On shift" list, so a weekend doesn't list them again as working. */
export function groupPeople(
  people: DaySchedulePerson[],
  { weekend, shiftPersonIds }: { weekend: boolean; shiftPersonIds: Set<string> }
): GroupedDay {
  const grouped: GroupedDay = { out: [], halfDay: [], unavailable: [], regularlyOff: [], working: [] }

  for (const person of people) {
    const { resolved } = person

    if (resolved.split) {
      grouped.halfDay.push(person)
    } else if (resolved.status === "off" && resolved.reason === "availability") {
      grouped.out.push(person)
    } else if (resolved.status === "unavailable") {
      grouped.unavailable.push(person)
    } else if (resolved.status === "off" && resolved.reason === "regular") {
      if (!weekend) grouped.regularlyOff.push(person)
    } else if (resolved.status === "working" && weekend && !shiftPersonIds.has(person.id)) {
      grouped.working.push(person)
    }
    // Working on a weekday is deliberately not bucketed — it's the norm, so
    // the board never lists it.
  }

  return grouped
}

/** Head count for the "On shift" heading: people, not roles (one person can
 *  hold several), plus how many of them are out all day. An explicit OUT entry
 *  beats a shift, but the shift stays listed until it's reassigned. Someone
 *  out for only half the day still counts as covering. */
export function countOnShift(
  shifts: Pick<DayShiftAssignment, "personId">[],
  people: DaySchedulePerson[]
): { total: number; out: number } {
  const ids = new Set(shifts.map((s) => s.personId))
  const out = people.filter((p) => ids.has(p.id) && !p.resolved.split && p.resolved.status === "off").length
  return { total: ids.size, out }
}
