import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import type { Prisma } from "@prisma/client"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkReadLimit, checkWriteLimit, requireJSON, validationErrorResponse } from "@/lib/api-helpers"
import { createSourceSchema } from "@/lib/validations"
import {
  SHARED_SOURCE_WHERE, SOURCE_PAGE_SIZE, canWriteSources, groupDescendantIds, groupPath, type GroupNode,
} from "@/lib/sources"
import {
  checkMembershipGroups, editorNameFor, loadGroupNodes, sourceChildData, sourceScalarData, writeRevision,
} from "@/lib/sources-server"

export const dynamic = "force-dynamic"

const SORTS: Record<string, Prisma.SourceOrderByWithRelationInput[]> = {
  name: [{ name: "asc" }],
  contact: [{ lastContactAt: { sort: "desc", nulls: "last" } }, { name: "asc" }],
  // Oldest contact first: who's going stale. Never contacted comes first.
  stale: [{ lastContactAt: { sort: "asc", nulls: "first" } }, { name: "asc" }],
  updated: [{ updatedAt: "desc" }, { name: "asc" }],
}

/**
 * One search word's match: any text field, email, handle, phone digits, or
 * membership in a group whose name matches, or in any group below one (so
 * "legislature" finds the 2027 Session's members).
 */
function wordFilter(word: string, groups: GroupNode[]): Prisma.SourceWhereInput {
  const text = { contains: word, mode: "insensitive" as const }
  const handle = { contains: word.replace(/^@/, ""), mode: "insensitive" as const }
  const digits = word.replace(/\D/g, "")
  const lower = word.toLowerCase()
  const groupIds = [
    ...new Set(
      groups.filter((g) => g.name.toLowerCase().includes(lower)).flatMap((g) => groupDescendantIds(groups, g.id))
    ),
  ]
  return {
    OR: [
      { name: text },
      { title: text },
      { notes: text },
      { emails: { some: { email: { contains: word.toLowerCase() } } } },
      ...(groupIds.length ? [{ memberships: { some: { groupId: { in: groupIds } } } }] : []),
      { xHandle: handle },
      { blueskyHandle: handle },
      { linkedinSlug: handle },
      { instagramHandle: handle },
      ...(digits.length >= 3 ? [{ phones: { some: { number: { contains: digits } } } }] : []),
    ],
  }
}

/**
 * GET /api/sources?q=&group=&archived=1&sort=name|contact|stale|updated&skip=
 * Every word in q must match something. A group includes everything below it.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited

    const params = request.nextUrl.searchParams
    const words = (params.get("q") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)
    const groupId = params.get("group")
    const showArchived = params.get("archived") === "1"
    const orderBy = SORTS[params.get("sort") ?? "name"] ?? SORTS.name
    const skip = Math.max(0, Number.parseInt(params.get("skip") ?? "0", 10) || 0)

    const groups = await loadGroupNodes(prisma)
    const where: Prisma.SourceWhereInput = {
      ...SHARED_SOURCE_WHERE,
      ...(showArchived ? {} : { archivedAt: null }),
      AND: [
        ...words.map((w) => wordFilter(w, groups)),
        ...(groupId ? [{ memberships: { some: { groupId: { in: groupDescendantIds(groups, groupId) } } } }] : []),
      ],
    }

    const rows = await prisma.source.findMany({
      where,
      orderBy,
      skip,
      take: SOURCE_PAGE_SIZE + 1,
      select: {
        id: true,
        name: true,
        title: true,
        doNotContact: true,
        archivedAt: true,
        updatedAt: true,
        updatedByName: true,
        lastContactAt: true,
        lastContactByName: true,
        memberships: { select: { groupId: true, role: true } },
      },
    })

    const byId = new Map(groups.map((g) => [g.id, g]))
    const sources = rows.slice(0, SOURCE_PAGE_SIZE).map(({ memberships, ...s }) => ({
      ...s,
      groups: memberships
        .map((m) => ({ groupId: m.groupId, role: m.role, path: groupPath(byId, m.groupId) }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    }))
    return NextResponse.json({ sources, hasMore: rows.length > SOURCE_PAGE_SIZE })
  } catch (error) {
    console.error("GET /api/sources error:", error)
    return NextResponse.json({ error: "Failed to load sources" }, { status: 500 })
  }
}

/** Add a source (anyone who can write). The duplicate check is a warning the form shows first. */
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canWriteSources(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType

    const result = createSourceSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)
    const fields = result.data

    const groupError = await checkMembershipGroups(prisma, fields.groups.map((g) => g.groupId))
    if (groupError) return NextResponse.json({ error: groupError }, { status: 400 })

    const source = await prisma.$transaction(async (tx) => {
      const created = await tx.source.create({
        data: {
          ...sourceScalarData(fields),
          ...sourceChildData(fields),
          createdById: session.user.id,
          updatedByName: editorNameFor(session),
        },
        select: { id: true },
      })
      await writeRevision(tx, created.id, "CREATE", session)
      return created
    })
    return NextResponse.json(source, { status: 201 })
  } catch (error) {
    console.error("POST /api/sources error:", error)
    return NextResponse.json({ error: "Failed to add the source" }, { status: 500 })
  }
}
