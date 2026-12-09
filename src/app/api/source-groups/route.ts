import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  checkReadLimit, checkWriteLimit, prismaErrorCode, requireJSON, validationErrorResponse,
} from "@/lib/api-helpers"
import { createSourceGroupSchema } from "@/lib/validations"
import {
  SHARED_SOURCE_WHERE, canWriteSources, cleanGroupName, groupDescendantIds, groupNameKey, groupParentKey,
} from "@/lib/sources"
import { groupNameConflict } from "@/lib/sources-server"

export const dynamic = "force-dynamic"

/**
 * Every source group, flat (the client builds the tree). memberCount counts
 * live sources directly in the group; totalCount counts distinct live sources
 * in it or any group below it, which is what browsing the group lists.
 */
export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited

    const [groups, memberships] = await Promise.all([
      prisma.sourceGroup.findMany({
        select: { id: true, name: true, parentId: true, description: true, archivedAt: true },
        orderBy: { name: "asc" },
      }),
      prisma.sourceGroupMember.findMany({
        where: { source: { ...SHARED_SOURCE_WHERE, archivedAt: null } },
        select: { groupId: true, sourceId: true },
      }),
    ])

    const direct = new Map<string, Set<string>>()
    for (const m of memberships) {
      const set = direct.get(m.groupId) ?? new Set<string>()
      set.add(m.sourceId)
      direct.set(m.groupId, set)
    }

    return NextResponse.json(
      groups.map((g) => {
        const all = new Set<string>()
        for (const id of groupDescendantIds(groups, g.id)) {
          for (const s of direct.get(id) ?? []) all.add(s)
        }
        return { ...g, memberCount: direct.get(g.id)?.size ?? 0, totalCount: all.size }
      })
    )
  } catch (error) {
    console.error("GET /api/source-groups error:", error)
    return NextResponse.json({ error: "Failed to load groups" }, { status: 500 })
  }
}

/** Create a group (anyone who can write), from the picker or the groups page. */
export async function POST(request: NextRequest) {
  let parsed: { name: string; parentId?: string | null } | null = null
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canWriteSources(session.user.appRole)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType

    const result = createSourceGroupSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)
    parsed = result.data
    const { parentId, description } = result.data
    const name = cleanGroupName(result.data.name)

    if (parentId) {
      const parent = await prisma.sourceGroup.findUnique({ where: { id: parentId }, select: { archivedAt: true } })
      if (!parent) return NextResponse.json({ error: "That parent group no longer exists" }, { status: 400 })
      if (parent.archivedAt) {
        return NextResponse.json({ error: "Can't add a group inside an archived group" }, { status: 400 })
      }
    }

    const group = await prisma.sourceGroup.create({
      data: {
        name,
        nameKey: groupNameKey(name),
        parentId: parentId ?? null,
        parentKey: groupParentKey(parentId),
        description: description ?? null,
        createdById: session.user.id,
      },
      select: { id: true, name: true, parentId: true, description: true, archivedAt: true },
    })
    return NextResponse.json({ ...group, memberCount: 0, totalCount: 0 }, { status: 201 })
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") {
      const error = parsed ? await groupNameConflict(parsed.parentId ?? null, parsed.name) : "There's already a group with that name there"
      return NextResponse.json({ error }, { status: 409 })
    }
    console.error("POST /api/source-groups error:", error)
    return NextResponse.json({ error: "Failed to create the group" }, { status: 500 })
  }
}
