import type { Prisma } from "@prisma/client"
import type { Session } from "next-auth"
import { prisma } from "@/lib/prisma"
import { commentInclude, commentOrderBy } from "@/lib/comments"
import {
  SHARED_SOURCE_WHERE, buildSnapshot, findDuplicates, groupNameKey, hiddenGroupIds, groupParentKey, groupPath, groupPathNodes,
  sourceNameKey, type DuplicateMatch, type GroupNode, type RevisionKind,
} from "@/lib/sources"
import type { SourceFields } from "@/lib/validations"

// Prisma-side helpers for Sources. The rule they exist to keep: every write
// to a Source, its phones, emails or memberships goes through a transaction
// that ends with writeRevision(), so History is complete.

type Tx = Prisma.TransactionClient | typeof prisma

/** The byline stored on revisions, "last updated" and comments. */
export function editorNameFor(session: Session): string {
  return session.user.name || session.user.email || "Unknown user"
}

/** Every group as a tree node (archived included: paths still need them). */
export async function loadGroupNodes(tx: Tx): Promise<(GroupNode & { archivedAt: Date | null })[]> {
  return tx.sourceGroup.findMany({ select: { id: true, name: true, parentId: true, archivedAt: true } })
}

const snapshotSelect = {
  name: true,
  title: true,
  pronouns: true,
  notes: true,
  xHandle: true,
  blueskyHandle: true,
  linkedinSlug: true,
  instagramHandle: true,
  archivedAt: true,
  doNotContact: true,
  doNotContactReason: true,
  phones: { select: { label: true, number: true, extension: true }, orderBy: { sortOrder: "asc" } },
  emails: { select: { label: true, email: true }, orderBy: { sortOrder: "asc" } },
  memberships: { select: { groupId: true, role: true } },
} satisfies Prisma.SourceSelect

/** Snapshot the source as it now stands (inside the caller's transaction) and record it. */
export async function writeRevision(
  tx: Prisma.TransactionClient,
  sourceId: string,
  kind: RevisionKind,
  session: Session,
  note?: string | null
) {
  const [source, groups] = await Promise.all([
    tx.source.findUniqueOrThrow({ where: { id: sourceId }, select: snapshotSelect }),
    loadGroupNodes(tx),
  ])
  await tx.sourceRevision.create({
    data: {
      sourceId,
      kind,
      snapshot: buildSnapshot(source, groups) as unknown as Prisma.InputJsonValue,
      editedById: session.user.id,
      editorName: editorNameFor(session),
      note: note ?? null,
    },
  })
}

/**
 * writeRevision() for many sources at once (a group delete touching all its
 * members): one read, one insert. Call it after the write, in its transaction.
 */
export async function writeRevisions(
  tx: Prisma.TransactionClient,
  sourceIds: string[],
  kind: RevisionKind,
  session: Session,
  note?: string | null
) {
  if (sourceIds.length === 0) return
  const [sources, groups] = await Promise.all([
    tx.source.findMany({ where: { id: { in: sourceIds } }, select: { id: true, ...snapshotSelect } }),
    loadGroupNodes(tx),
  ])
  const editorName = editorNameFor(session)
  await tx.sourceRevision.createMany({
    data: sources.map(({ id, ...source }) => ({
      sourceId: id,
      kind,
      snapshot: buildSnapshot(source, groups) as unknown as Prisma.InputJsonValue,
      editedById: session.user.id,
      editorName,
      note: note ?? null,
    })),
  })
}

/** Scalar columns from a validated form, with handles left unsent saved as null. */
export function sourceScalarData(fields: SourceFields) {
  return {
    name: fields.name,
    nameKey: sourceNameKey(fields.name),
    title: fields.title ?? null,
    pronouns: fields.pronouns ?? null,
    notes: fields.notes ?? null,
    xHandle: fields.xHandle ?? null,
    blueskyHandle: fields.blueskyHandle ?? null,
    linkedinSlug: fields.linkedinSlug ?? null,
    instagramHandle: fields.instagramHandle ?? null,
  }
}

/** Nested creates for the phone, email and membership lists, in form order. */
export function sourceChildData(fields: SourceFields) {
  return {
    phones: { create: fields.phones.map((p, i) => ({ ...p, sortOrder: i })) },
    emails: { create: fields.emails.map((e, i) => ({ ...e, sortOrder: i })) },
    memberships: { create: fields.groups.map((g) => ({ groupId: g.groupId, role: g.role ?? null })) },
  }
}

/**
 * New memberships must point at live groups: not archived, and not under an
 * archived group (hiddenGroupIds, the same rule the picker and the import
 * use). One the source already had may stay even if its group was archived
 * since (the edit form sends it back). Returns an error message, or null when
 * every group is fine.
 */
export async function checkMembershipGroups(
  tx: Tx,
  groupIds: string[],
  existingGroupIds: string[] = []
): Promise<string | null> {
  const added = groupIds.filter((id) => !existingGroupIds.includes(id))
  if (added.length === 0) return null
  const groups = await loadGroupNodes(tx)
  const ids = new Set(groups.map((g) => g.id))
  if (added.some((id) => !ids.has(id))) return "One of those groups no longer exists"
  const hidden = hiddenGroupIds(groups)
  if (added.some((id) => hidden.has(id))) return "One of those groups has been archived"
  return null
}

const dupeSelect = {
  id: true,
  name: true,
  title: true,
  archivedAt: true,
  phones: { select: { number: true } },
  emails: { select: { email: true } },
} satisfies Prisma.SourceSelect

/** One query for every source sharing a name key, phone or email with any of the candidates. */
export async function duplicateCandidates(
  candidates: { name: string; phones: string[]; emails: string[] }[]
) {
  const keys = [...new Set(candidates.map((c) => sourceNameKey(c.name)).filter(Boolean))]
  const phones = [...new Set(candidates.flatMap((c) => c.phones))]
  const emails = [...new Set(candidates.flatMap((c) => c.emails.map((e) => e.toLowerCase())))]
  const or: Prisma.SourceWhereInput[] = []
  if (keys.length) or.push({ nameKey: { in: keys } })
  if (phones.length) or.push({ phones: { some: { number: { in: phones } } } })
  if (emails.length) or.push({ emails: { some: { email: { in: emails } } } })
  if (or.length === 0) return []
  return prisma.source.findMany({ where: { ...SHARED_SOURCE_WHERE, OR: or }, select: dupeSelect })
}

/**
 * Sources that might be the same person, from SQL candidates (same name key,
 * phone or email; archived included) narrowed and labeled by findDuplicates().
 */
export async function duplicateMatches(
  candidate: { name: string; phones: string[]; emails: string[] },
  excludeId?: string
): Promise<DuplicateMatch[]> {
  const key = sourceNameKey(candidate.name)
  const or: Prisma.SourceWhereInput[] = []
  if (key) or.push({ nameKey: key })
  if (candidate.phones.length) or.push({ phones: { some: { number: { in: candidate.phones } } } })
  if (candidate.emails.length) {
    or.push({ emails: { some: { email: { in: candidate.emails.map((e) => e.toLowerCase()) } } } })
  }
  if (or.length === 0) return []
  const existing = await prisma.source.findMany({
    where: { ...SHARED_SOURCE_WHERE, OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: dupeSelect,
    take: 20,
  })
  return findDuplicates(candidate, existing, excludeId)
}

/** The full source page payload, contact log included (CommentSection's
 *  onUpdate revalidates this key). */
export async function loadSourceDetail(id: string) {
  const [source, groups] = await Promise.all([
    prisma.source.findFirst({
      where: { ...SHARED_SOURCE_WHERE, id },
      include: {
        phones: { orderBy: { sortOrder: "asc" } },
        emails: { orderBy: { sortOrder: "asc" } },
        memberships: { select: { groupId: true, role: true } },
        doNotContactSetBy: { select: { name: true } },
        comments: { include: commentInclude, orderBy: commentOrderBy },
      },
    }),
    loadGroupNodes(prisma),
  ])
  if (!source) return null
  const byId = new Map(groups.map((g) => [g.id, g]))
  const { doNotContactSetBy, memberships, ...rest } = source
  return {
    ...rest,
    doNotContactSetByName: doNotContactSetBy?.name ?? null,
    groups: memberships
      .map((m) => ({
        groupId: m.groupId,
        role: m.role,
        path: groupPath(byId, m.groupId),
        levels: groupPathNodes(byId, m.groupId),
        archived: !!byId.get(m.groupId)?.archivedAt,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  }
}

export type SourceDetailPayload = NonNullable<Awaited<ReturnType<typeof loadSourceDetail>>>

/**
 * The 409 for a group name that clashes with a sibling: an archived one is
 * hidden from the picker, so say so and where to bring it back.
 */
export async function groupNameConflict(parentId: string | null, name: string, excludeId?: string): Promise<string> {
  const twin = await prisma.sourceGroup.findUnique({
    where: { parentKey_nameKey: { parentKey: groupParentKey(parentId), nameKey: groupNameKey(name) } },
    select: { id: true, archivedAt: true },
  })
  return twin?.archivedAt && twin.id !== excludeId
    ? "There's an archived group with that name there. Restore it on the Groups page instead."
    : "There's already a group with that name there"
}

/**
 * Find or create each level of a group path ("Politics", "Oregon
 * Legislature", "2027 Session"), returning the deepest group's id. Matching
 * ignores case, like the sibling-unique index. An archived group on the path
 * is reused, not duplicated (the unique index would refuse a twin anyway).
 */
export async function ensureGroupPath(
  tx: Prisma.TransactionClient,
  parts: string[],
  createdById: string
): Promise<string> {
  let parentId: string | null = null
  for (const part of parts) {
    const nameKey = groupNameKey(part)
    const parentKey = groupParentKey(parentId)
    const found: { id: string } | null = await tx.sourceGroup.findUnique({
      where: { parentKey_nameKey: { parentKey, nameKey } },
      select: { id: true },
    })
    const group: { id: string } =
      found ??
      (await tx.sourceGroup.create({
        data: { name: part, nameKey, parentId, parentKey, createdById },
        select: { id: true },
      }))
    parentId = group.id
  }
  return parentId!
}
