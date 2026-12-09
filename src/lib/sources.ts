import type { Prisma } from "@prisma/client"
import { parsePhoneNumberFromString } from "libphonenumber-js/min"
import { safeCsvText } from "@/lib/csv"
import { formatPhone } from "@/lib/roster"
import { canCreateContent, hasAdminAccess, hasElevatedAccess, pacificDateString, todayString } from "@/lib/utils"

// Pure helpers for Sources (issue #134), the shared newsroom contact book:
// permissions, the duplicate-check name key, phone extensions, the group
// tree, revision snapshots and their diff, and the CSV export. No Prisma
// client import, so the UI can use them too. Covered by sources.test.ts;
// the design is in docs/sources.md.

// ─── Permissions ─────────────────────────────────────────────────────────────
// Reading needs only a session. "Admin" here is hasAdminAccess (Admin and
// Leadership), the same as requireAdminWrite and /api/admin/**.

/** Create and edit sources, archive/restore them, create/rename/move groups, log contacts. */
export function canWriteSources(role: string): boolean {
  return canCreateContent(role)
}

/** Set or clear do-not-contact. Everyone sees the flag once it's set. */
export function canSetDoNotContact(role: string): boolean {
  return hasAdminAccess(role)
}

/** Hard-delete a source (with its contact log and history), import vCards, export the CSV. */
export function canAdministerSources(role: string): boolean {
  return hasAdminAccess(role)
}

/** Archive or restore a group, hiding it from everyone's picker. */
export function canArchiveSourceGroup(role: string): boolean {
  return hasElevatedAccess(role)
}

/** Hard-delete a group (only one with no child groups). */
export function canDeleteSourceGroup(role: string): boolean {
  return hasAdminAccess(role)
}

// ─── Shared-database scope ───────────────────────────────────────────────────

/**
 * Spread into every query that lists, searches or duplicate-checks sources.
 * Empty today. When Big Breaking (#104) adds one-off, event-only sources (an
 * event scope on Source), this is the one place that keeps them out of the
 * shared database.
 */
export const SHARED_SOURCE_WHERE: Prisma.SourceWhereInput = {}

// ─── Labels ──────────────────────────────────────────────────────────────────

export const PHONE_LABELS = ["CELL", "OFFICE", "MAIN", "MEDIA", "FAX", "OTHER"] as const
export type PhoneLabel = (typeof PHONE_LABELS)[number]
export const PHONE_LABEL_NAMES: Record<PhoneLabel, string> = {
  CELL: "Cell",
  OFFICE: "Office",
  MAIN: "Main",
  MEDIA: "PIO/media line",
  FAX: "Fax",
  OTHER: "Other",
}

export const EMAIL_LABELS = ["WORK", "PERSONAL", "PRESS", "OTHER"] as const
export type EmailLabel = (typeof EMAIL_LABELS)[number]
export const EMAIL_LABEL_NAMES: Record<EmailLabel, string> = {
  WORK: "Work",
  PERSONAL: "Personal",
  PRESS: "Press",
  OTHER: "Other",
}

/** GROUP_DELETE: an admin deleted a group the source was in, which removed the membership. */
export const REVISION_KINDS = ["CREATE", "EDIT", "IMPORT", "ARCHIVE", "RESTORE", "DO_NOT_CONTACT", "GROUP_DELETE"] as const
export type RevisionKind = (typeof REVISION_KINDS)[number]

export const SOURCE_PAGE_SIZE = 100
export const SOURCE_PHONES_MAX = 10
export const SOURCE_EMAILS_MAX = 10
export const SOURCE_GROUPS_MAX = 50

// ─── Names ───────────────────────────────────────────────────────────────────

const HONORIFICS = new Set(["dr", "mr", "mrs", "ms", "mx", "rep", "sen", "hon"])

/**
 * Source.nameKey, the duplicate-check match key: accents, case, punctuation,
 * initials, honorifics and word order are ignored, so "Smith, Jane A." and
 * "Dr. Jane Smith" match. Apostrophes are removed rather than spaced, so
 * "O'Brien" matches "OBrien".
 */
export function sourceNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length > 1 && !HONORIFICS.has(t))
    .sort()
    .join(" ")
}

/** SourceGroup.nameKey: unique among siblings, ignoring case and spacing. */
export function groupNameKey(name: string): string {
  return cleanGroupName(name).toLowerCase()
}

/** A group name as stored: trimmed, inner whitespace collapsed. */
export function cleanGroupName(name: string): string {
  return name.trim().replace(/\s+/g, " ")
}

/** SourceGroup.parentKey: the parent id, or "" for a top-level group. */
export function groupParentKey(parentId: string | null | undefined): string {
  return parentId ?? ""
}

// ─── Phones ──────────────────────────────────────────────────────────────────

const EXTENSION_PATTERN = /\s*(?:;\s*ext=|,?\s*(?:ext\.?|extension|x|#)\s*)(\d{1,8})\s*$/i

/**
 * Split an extension off a typed or imported number: "503-555-0100 x12",
 * "ext. 12", "extension 12", "#12" and the vCard 4.0 URI form
 * "tel:+1-503-555-0100;ext=12" all give { number: "...0100", extension: "12" }.
 */
export function splitPhoneExtension(raw: string): { number: string; extension: string | null } {
  const value = raw.trim().replace(/^tel:/i, "")
  const match = value.match(EXTENSION_PATTERN)
  if (!match || match.index === undefined || match.index === 0) return { number: value, extension: null }
  return { number: value.slice(0, match.index).trim(), extension: match[1] }
}

/**
 * A source's phone, normalized: E.164 (US assumed without a country code)
 * plus any extension, kept separately. The roster's normalizePhone() rejects
 * extensions; a source's office line often has one. Returns null for blank
 * input and undefined when the number isn't valid.
 */
export function normalizeSourcePhone(
  raw: string | null | undefined
): { number: string; extension: string | null } | null | undefined {
  if (!raw || raw.trim() === "") return null
  const split = splitPhoneExtension(raw)
  const parsed = parsePhoneNumberFromString(split.number, "US")
  if (!parsed?.isValid()) return undefined
  return { number: parsed.number, extension: split.extension ?? parsed.ext ?? null }
}

/** Digits of an extension field ("x 12" → "12"); null for blank, undefined if not digits. */
export function normalizeExtension(raw: string | null | undefined): string | null | undefined {
  const value = (raw ?? "").trim().replace(/^(?:ext\.?|extension|x|#)\s*/i, "")
  if (value === "") return null
  return /^\d{1,8}$/.test(value) ? value : undefined
}

/**
 * tel: href. The extension follows a comma, the dial pause that both iOS and
 * Android honor (RFC 3966's ";ext=" isn't dialed by iOS).
 */
export function telHref(number: string, extension?: string | null): string {
  return `tel:${number}${extension ? `,${extension}` : ""}`
}

/** "(503) 555-0100 ext. 12" */
export function phoneDisplay(number: string, extension?: string | null): string {
  return `${formatPhone(number)}${extension ? ` ext. ${extension}` : ""}`
}

// ─── Dates ───────────────────────────────────────────────────────────────────

/** "Mar 4", or "Mar 4, 2025" outside the current year, in Pacific time. For
 *  "Info updated" (a genuine instant, not a pub time). */
export function shortDatePacific(date: Date | string, today = todayString()): string {
  const d = typeof date === "string" ? new Date(date) : date
  const sameYear = pacificDateString(d).slice(0, 4) === today.slice(0, 4)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(d)
}

// ─── Group tree ──────────────────────────────────────────────────────────────

export interface GroupNode {
  id: string
  name: string
  parentId: string | null
}

/** Separator in displayed paths. Import uses ">" (typeable), which group names may not contain. */
export const GROUP_PATH_SEPARATOR = " › "

function byId<T extends GroupNode>(groups: T[] | Map<string, T>): Map<string, T> {
  return groups instanceof Map ? groups : new Map(groups.map((g) => [g.id, g]))
}

/** Names from the root down to `id`: ["Politics", "Oregon Legislature", "2027 Session"]. */
export function groupPathParts(groups: GroupNode[] | Map<string, GroupNode>, id: string): string[] {
  return groupPathNodes(groups, id).map((g) => g.name)
}

/** Each level of a group's path, top first, ending with the group itself. */
export function groupPathNodes(
  groups: GroupNode[] | Map<string, GroupNode>,
  id: string
): { id: string; name: string }[] {
  const map = byId(groups)
  const levels: { id: string; name: string }[] = []
  const seen = new Set<string>()
  let current = map.get(id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    levels.unshift({ id: current.id, name: current.name })
    current = current.parentId ? map.get(current.parentId) : undefined
  }
  return levels
}

/** "Politics › Oregon Legislature › 2027 Session" */
export function groupPath(groups: GroupNode[] | Map<string, GroupNode>, id: string): string {
  return groupPathParts(groups, id).join(GROUP_PATH_SEPARATOR)
}

/** `rootId` and every group below it. A group includes its descendants when browsing. */
export function groupDescendantIds(groups: GroupNode[], rootId: string): string[] {
  const children = new Map<string, string[]>()
  for (const g of groups) {
    if (!g.parentId) continue
    const list = children.get(g.parentId) ?? []
    list.push(g.id)
    children.set(g.parentId, list)
  }
  const result: string[] = []
  const seen = new Set<string>()
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift()!
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
    queue.push(...(children.get(id) ?? []))
  }
  return result
}

/** Whether moving `groupId` under `newParentId` would put it inside itself. */
export function wouldCreateCycle(groups: GroupNode[], groupId: string, newParentId: string | null): boolean {
  if (!newParentId) return false
  return groupDescendantIds(groups, groupId).includes(newParentId)
}

/**
 * For an import preview: which levels of these paths don't exist yet and
 * would be created, as display paths ("Politics › City Council"), each once.
 * Matching ignores case, like the sibling-unique index.
 */
export function planGroupPaths(paths: string[][], existing: GroupNode[]): string[] {
  const known = new Set(existing.map((g) => `${groupParentKey(g.parentId)}\u0000${groupNameKey(g.name)}`))
  const ids = new Map(existing.map((g) => [`${groupParentKey(g.parentId)}\u0000${groupNameKey(g.name)}`, g.id]))
  const created: string[] = []
  const createdKeys = new Set<string>()
  for (const path of paths) {
    let parentKey = ""
    const names: string[] = []
    for (const part of path) {
      names.push(part)
      const key = `${parentKey}\u0000${groupNameKey(part)}`
      if (known.has(key)) {
        parentKey = ids.get(key)!
        continue
      }
      // Not there yet: everything below is new too. A stand-in id keeps
      // siblings of a new group distinct.
      const pathKey = names.map(groupNameKey).join("\u0001")
      if (!createdKeys.has(pathKey)) {
        createdKeys.add(pathKey)
        created.push(names.join(GROUP_PATH_SEPARATOR))
      }
      parentKey = `new:${pathKey}`
    }
  }
  return created
}

/**
 * An import's group paths, minus any that run into an archived group at a
 * level that already exists. The form can't add a source to an archived
 * group, and a group created under one would be hidden from the picker, so
 * the import skips those memberships and says so in a row warning.
 */
export function dropArchivedGroupPaths(
  paths: string[][],
  existing: (GroupNode & { archivedAt: Date | string | null })[]
): { kept: string[][]; warnings: string[] } {
  const nodes = new Map(existing.map((g) => [`${groupParentKey(g.parentId)}\u0000${groupNameKey(g.name)}`, g]))
  const kept: string[][] = []
  const warnings: string[] = []
  for (const path of paths) {
    let parentKey = ""
    let archivedLevel = -1 // the level that's archived, if any
    for (let level = 0; level < path.length; level++) {
      const node = nodes.get(`${parentKey}\u0000${groupNameKey(path[level])}`)
      if (!node) break // this level and everything below it would be new
      if (node.archivedAt) {
        archivedLevel = level
        break
      }
      parentKey = node.id
    }
    if (archivedLevel < 0) {
      kept.push(path)
      continue
    }
    const label = path.join(GROUP_PATH_SEPARATOR)
    warnings.push(
      archivedLevel === path.length - 1
        ? `Skipped group “${label}”: it's archived`
        : `Skipped group “${label}”: “${path.slice(0, archivedLevel + 1).join(GROUP_PATH_SEPARATOR)}” is archived`
    )
  }
  return { kept, warnings }
}

/**
 * Groups hidden from pickers: archived ones and everything below them, so
 * archiving "2025 Session" also retires its subcommittees from new use.
 * Existing memberships are untouched.
 */
export function hiddenGroupIds(groups: (GroupNode & { archivedAt: Date | string | null })[]): Set<string> {
  const hidden = new Set<string>()
  for (const g of groups) {
    if (g.archivedAt) for (const id of groupDescendantIds(groups, g.id)) hidden.add(id)
  }
  return hidden
}

// ─── Revision snapshots ──────────────────────────────────────────────────────

/** SourceRevision.snapshot: the whole record after a change. Group paths are
 *  stored as they were then, so renaming or deleting a group later doesn't
 *  rewrite history. */
export interface SourceSnapshot {
  name: string
  title: string | null
  pronouns: string | null
  notes: string | null
  xHandle: string | null
  blueskyHandle: string | null
  linkedinSlug: string | null
  instagramHandle: string | null
  phones: { label: string; number: string; extension: string | null }[]
  emails: { label: string; email: string }[]
  groups: { groupId: string; path: string; role: string | null }[]
  archived: boolean
  doNotContact: boolean
  doNotContactReason: string | null
}

export interface SnapshotInput {
  name: string
  title: string | null
  pronouns: string | null
  notes: string | null
  xHandle: string | null
  blueskyHandle: string | null
  linkedinSlug: string | null
  instagramHandle: string | null
  archivedAt: Date | string | null
  doNotContact: boolean
  doNotContactReason: string | null
  phones: { label: string; number: string; extension: string | null }[]
  emails: { label: string; email: string }[]
  memberships: { groupId: string; role: string | null }[]
}

export function buildSnapshot(source: SnapshotInput, groups: GroupNode[] | Map<string, GroupNode>): SourceSnapshot {
  const map = byId(groups)
  return {
    name: source.name,
    title: source.title,
    pronouns: source.pronouns,
    notes: source.notes,
    xHandle: source.xHandle,
    blueskyHandle: source.blueskyHandle,
    linkedinSlug: source.linkedinSlug,
    instagramHandle: source.instagramHandle,
    phones: source.phones.map((p) => ({ label: p.label, number: p.number, extension: p.extension })),
    emails: source.emails.map((e) => ({ label: e.label, email: e.email })),
    groups: source.memberships.map((m) => ({ groupId: m.groupId, path: groupPath(map, m.groupId), role: m.role })),
    archived: !!source.archivedAt,
    doNotContact: source.doNotContact,
    doNotContactReason: source.doNotContactReason,
  }
}

export interface SnapshotChange {
  field: string
  before: string | null
  after: string | null
}

const SCALAR_FIELDS: [keyof SourceSnapshot, string][] = [
  ["name", "Name"],
  ["title", "Title"],
  ["pronouns", "Pronouns"],
  ["notes", "Notes"],
  ["xHandle", "X"],
  ["blueskyHandle", "Bluesky"],
  ["linkedinSlug", "LinkedIn"],
  ["instagramHandle", "Instagram"],
]

function phoneLine(p: SourceSnapshot["phones"][number]): string {
  return `${PHONE_LABEL_NAMES[p.label as PhoneLabel] ?? p.label}: ${phoneDisplay(p.number, p.extension)}`
}

function emailLine(e: SourceSnapshot["emails"][number]): string {
  return `${EMAIL_LABEL_NAMES[e.label as EmailLabel] ?? e.label}: ${e.email}`
}

function groupLine(g: { path: string; role: string | null }): string {
  return g.role ? `${g.path} (${g.role})` : g.path
}

/** Items in one list and not the other, as added (after) / removed (before) changes. */
function listChanges(field: string, before: string[], after: string[]): SnapshotChange[] {
  const removed = before.filter((x) => !after.includes(x))
  const added = after.filter((x) => !before.includes(x))
  return [
    ...removed.map((x) => ({ field, before: x, after: null })),
    ...added.map((x) => ({ field, before: null, after: x })),
  ]
}

/**
 * What changed between two revisions, for the History view. A first revision
 * (prev null) has no diff: History shows it as "Created" or "Imported".
 * Groups compare by id, so a group renamed between two edits isn't reported
 * as a change to the source.
 */
export function diffSnapshots(prev: SourceSnapshot | null, next: SourceSnapshot): SnapshotChange[] {
  if (!prev) return []
  const changes: SnapshotChange[] = []
  for (const [key, label] of SCALAR_FIELDS) {
    const before = (prev[key] as string | null) ?? null
    const after = (next[key] as string | null) ?? null
    if (before !== after) changes.push({ field: label, before, after })
  }
  changes.push(...listChanges("Phone", prev.phones.map(phoneLine), next.phones.map(phoneLine)))
  changes.push(...listChanges("Email", prev.emails.map(emailLine), next.emails.map(emailLine)))

  const prevGroups = new Map(prev.groups.map((g) => [g.groupId, g]))
  const nextGroups = new Map(next.groups.map((g) => [g.groupId, g]))
  for (const [id, g] of prevGroups) {
    const n = nextGroups.get(id)
    if (!n) changes.push({ field: "Group", before: groupLine(g), after: null })
    else if ((n.role ?? null) !== (g.role ?? null)) changes.push({ field: "Group role", before: groupLine(g), after: groupLine(n) })
  }
  for (const [id, g] of nextGroups) {
    if (!prevGroups.has(id)) changes.push({ field: "Group", before: null, after: groupLine(g) })
  }

  if (prev.archived !== next.archived) {
    changes.push({ field: "Archived", before: prev.archived ? "Archived" : null, after: next.archived ? "Archived" : null })
  }
  if (prev.doNotContact !== next.doNotContact || prev.doNotContactReason !== next.doNotContactReason) {
    changes.push({
      field: "Do not contact",
      before: prev.doNotContact ? prev.doNotContactReason ?? "Set" : null,
      after: next.doNotContact ? next.doNotContactReason ?? "Set" : null,
    })
  }
  return changes
}

// ─── Duplicates ──────────────────────────────────────────────────────────────

export interface DuplicateCandidate {
  name: string
  /** E.164 numbers. */
  phones: string[]
  /** Lowercase addresses. */
  emails: string[]
}

export interface ExistingSourceForDupes {
  id: string
  name: string
  title: string | null
  archivedAt: Date | string | null
  phones: { number: string }[]
  emails: { email: string }[]
}

export type DuplicateReason = "name" | "phone" | "email"

export interface DuplicateMatch {
  id: string
  name: string
  title: string | null
  archived: boolean
  reasons: DuplicateReason[]
}

/**
 * Existing sources that look like the same person: the same name key, phone
 * or email. Archived sources are included (and labeled) so nobody re-adds a
 * retired source. A warning only; saving is never blocked.
 */
export function findDuplicates(
  candidate: DuplicateCandidate,
  existing: ExistingSourceForDupes[],
  excludeId?: string
): DuplicateMatch[] {
  const key = sourceNameKey(candidate.name)
  const phones = new Set(candidate.phones)
  const emails = new Set(candidate.emails.map((e) => e.toLowerCase()))
  const matches: DuplicateMatch[] = []
  for (const s of existing) {
    if (s.id === excludeId) continue
    const reasons: DuplicateReason[] = []
    if (key && sourceNameKey(s.name) === key) reasons.push("name")
    if (s.phones.some((p) => phones.has(p.number))) reasons.push("phone")
    if (s.emails.some((e) => emails.has(e.email.toLowerCase()))) reasons.push("email")
    if (reasons.length) {
      matches.push({ id: s.id, name: s.name, title: s.title, archived: !!s.archivedAt, reasons })
    }
  }
  return matches
}

export function duplicateReasonText(reasons: DuplicateReason[]): string {
  const words = { name: "name", phone: "phone number", email: "email" }
  const list = reasons.map((r) => words[r])
  return `Same ${list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0]}`
}

// ─── CSV export ──────────────────────────────────────────────────────────────

export interface SourceCsvRow {
  name: string
  title: string | null
  pronouns: string | null
  notes: string | null
  xHandle: string | null
  blueskyHandle: string | null
  linkedinSlug: string | null
  instagramHandle: string | null
  doNotContact: boolean
  doNotContactReason: string | null
  archivedAt: Date | null
  updatedAt: Date
  updatedByName: string | null
  phones: { label: string; number: string; extension: string | null }[]
  emails: { label: string; email: string }[]
  groups: { path: string; role: string | null }[]
}

export const SOURCES_CSV_HEADER = [
  "Name", "Title", "Pronouns", "Phones", "Emails", "Groups",
  "X", "Bluesky", "LinkedIn", "Instagram", "Notes",
  "Do not contact", "Do not contact reason", "Archived",
  "Last updated", "Last updated by",
]

function csvDate(d: Date | null): string {
  return d ? pacificDateString(d) : ""
}

/** The admin export: header row first, every cell through safeCsvText. */
export function buildSourcesCsv(sources: SourceCsvRow[]): string[][] {
  return [
    SOURCES_CSV_HEADER,
    ...sources.map((s) =>
      [
        s.name,
        s.title ?? "",
        s.pronouns ?? "",
        s.phones.map(phoneLine).join("; "),
        s.emails.map(emailLine).join("; "),
        s.groups.map(groupLine).join("; "),
        s.xHandle ?? "",
        s.blueskyHandle ?? "",
        s.linkedinSlug ?? "",
        s.instagramHandle ?? "",
        s.notes ?? "",
        s.doNotContact ? "Yes" : "",
        s.doNotContact ? s.doNotContactReason ?? "" : "",
        s.archivedAt ? csvDate(s.archivedAt) : "",
        csvDate(s.updatedAt),
        s.updatedByName ?? "",
      ].map(safeCsvText)
    ),
  ]
}
