import { differenceInDays, differenceInMinutes } from "date-fns"
import { addDays } from "@/lib/utils"
import { clampToScheduleStart } from "@/lib/schedule"

/** How many items each homepage rail module lists (issue #92). */
export const RAIL_LIMIT = 3

/** The pitches module's rows: the newest unclaimed pitches, plus how many more
 *  unclaimed ones there are beyond those. Claimed pitches are left out
 *  entirely. Filters before slicing, or the module shows fewer than three
 *  whenever the newest pitches are claimed. Expects the pool newest-first, as
 *  GET /api/budget/pitches returns it. */
export function unclaimedPitches<T extends { assignments: unknown[] }>(pool: T[]): { shown: T[]; more: number } {
  const unclaimed = pool.filter((p) => p.assignments.length === 0)
  return { shown: unclaimed.slice(0, RAIL_LIMIT), more: Math.max(0, unclaimed.length - RAIL_LIMIT) }
}

/** The "N more unclaimed pitches" link text. */
export function moreUnclaimedLabel(more: number): string {
  return `${more} more unclaimed pitch${more === 1 ? "" : "es"}`
}

/** An "Expires …" warning for a pitch close to expiring, or null when it has
 *  more than two days left or never expires. Counts whole days the way the
 *  pool page's PitchExpiryBadge does, so the two agree. A pitch already past
 *  expiresAt reads "today": the purge-shelved cron shelves it on its next run. */
export function pitchExpiryWarning(expiresAt: string | Date | null, now: Date): string | null {
  if (!expiresAt) return null
  const days = Math.max(0, differenceInDays(new Date(expiresAt), now))
  if (days === 0) return "Expires today"
  if (days === 1) return "Expires tomorrow"
  if (days === 2) return "Expires in 2d"
  return null
}

/** "Filed 40m ago"-style age of a pitch. pitchedAt is a real instant, not
 *  newsroom time encoded as UTC, so plain instant arithmetic is right here. */
export function filedAgo(pitchedAt: string | Date, now: Date): string {
  const minutes = Math.max(0, differenceInMinutes(now, new Date(pitchedAt)))
  if (minutes < 1) return "Filed just now"
  if (minutes < 60) return `Filed ${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Filed ${hours}h ago`
  return `Filed ${Math.floor(hours / 24)}d ago`
}

/** The shifts module's fetch window: two weeks from today (Pacific), which
 *  always holds at least three weekend days. Before the schedule cutover it
 *  starts at the cutover instead, so the module previews the first shift days
 *  rather than showing nothing. */
export function shiftRailWindow(today: string): { start: string; end: string } {
  const start = clampToScheduleStart(today)
  return { start, end: addDays(start, 13) }
}

/** "Saturday, January 2" for a date-only shift day string. */
export function fullShiftDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  })
}

/** Short role names for the narrow rail. The full ones are SHIFT_ROLE_LABELS. */
export const SHIFT_ROLE_SHORT_LABELS: Record<string, string> = {
  GA_REPORTER: "GA",
  EDITOR: "Editor",
  SOCIAL_VIDEO_PRODUCER: "Social/video",
  VISUAL_JOURNALIST: "Visuals",
}

/** Rail display order (the spec's order, which differs from SHIFT_ROLES). */
export const SHIFT_RAIL_ROLES = Object.keys(SHIFT_ROLE_SHORT_LABELS)
