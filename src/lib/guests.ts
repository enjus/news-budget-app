import { PERSON_ROLE_LABELS, displayName, surname } from "@/lib/utils"

/**
 * One-time guests (issue #53): an assignee who is only a name on one story or
 * video, such as a syndicated byline, with no Person row. The assignment has
 * `guestName` set and `personId`/`person` null.
 */

/** Longest guest name, after normalizing. */
export const GUEST_NAME_MAX = 100

/** Trim and collapse inner whitespace, so " Jeremy  Smith" is "Jeremy Smith". */
export function normalizeGuestName(input: string): string {
  return input.trim().replace(/\s+/g, " ")
}

/** Whether two normalized guest names are the same guest, ignoring case. Compared
 *  here, not with Prisma's case-insensitive `equals`: that's an ILIKE, where a
 *  typed `_`, `%` or `\` is a pattern character. */
export function sameGuestName(a: string | null | undefined, b: string): boolean {
  return a?.toLowerCase() === b.toLowerCase()
}

/** Any assignment-shaped object: a saved row or one pending in a create form. */
export interface AssigneeLike {
  person?: { name: string } | null
  guestName?: string | null
}

/** Full display name of an assignee, person or guest. */
export function assigneeName(a: AssigneeLike): string {
  return a.person ? displayName(a.person.name) : (a.guestName ?? "Unknown")
}

/**
 * Compact name for cards and the copied budget line: a person's surname, but a
 * guest's full name. Nobody in the newsroom would recognize a guest by surname,
 * and a guest may be an organization ("Associated Press" isn't "Press").
 */
export function assigneeShortName(a: AssigneeLike): string {
  return a.person ? surname(a.person.name) : assigneeName(a)
}

/** "Reporter", or "Reporter · Guest" for a one-time guest. */
export function assigneeRoleLabel(a: AssigneeLike & { role: string }): string {
  const label = PERSON_ROLE_LABELS[a.role] ?? a.role
  return a.person ? label : `${label} · Guest`
}

/** The name to offer as "Add … as guest" for what's typed in the people
 *  picker, or null when it's blank, too long, or exactly someone's name. */
export function guestNameToOffer(typed: string, people: readonly { name: string }[]): string | null {
  const name = normalizeGuestName(typed)
  if (!name || name.length > GUEST_NAME_MAX) return null
  const key = name.toLowerCase()
  return people.some((p) => normalizeGuestName(displayName(p.name)).toLowerCase() === key) ? null : name
}
