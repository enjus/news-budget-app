import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  checkWriteLimit, prismaErrorCode, requireJSON, validationErrorResponse,
} from "@/lib/api-helpers"
import { updateSourceGroupSchema } from "@/lib/validations"
import {
  canArchiveSourceGroup, canDeleteSourceGroup, canWriteSources, cleanGroupName, groupNameKey,
  groupParentKey, groupPath, wouldCreateCycle,
} from "@/lib/sources"
import { editorNameFor, groupNameConflict, loadGroupNodes, writeRevisions } from "@/lib/sources-server"

export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ id: string }> }

/**
 * Rename, move or change the description (anyone who can write), or archive
 * and restore (elevated roles). Groups link by id, so renaming and moving
 * never touch memberships; past revisions keep the path they had.
 */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  // The name and parent being saved, for a clearer 409 if a sibling has the name.
  let clash: { id: string; name: string; parentId: string | null } | null = null
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType
    const { id } = await params

    const result = updateSourceGroupSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)
    const { name, parentId, description, archived } = result.data

    const role = session.user.appRole
    const editsDetails = name !== undefined || parentId !== undefined || description !== undefined
    if ((editsDetails && !canWriteSources(role)) || (archived !== undefined && !canArchiveSourceGroup(role))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const groups = await loadGroupNodes(prisma)
    const group = groups.find((g) => g.id === id)
    if (!group) return NextResponse.json({ error: "Group not found" }, { status: 404 })

    const data: Record<string, unknown> = {}
    const newName = name !== undefined ? cleanGroupName(name) : group.name
    const newParentId = parentId !== undefined ? parentId : group.parentId

    if (parentId !== undefined && parentId !== group.parentId) {
      if (parentId) {
        const parent = groups.find((g) => g.id === parentId)
        if (!parent) return NextResponse.json({ error: "That parent group no longer exists" }, { status: 400 })
        if (parent.archivedAt) {
          return NextResponse.json({ error: "Can't move a group into an archived group" }, { status: 400 })
        }
      }
      if (wouldCreateCycle(groups, id, parentId)) {
        return NextResponse.json({ error: "A group can't be moved inside itself" }, { status: 400 })
      }
    }
    if (name !== undefined || parentId !== undefined) {
      Object.assign(data, {
        name: newName,
        nameKey: groupNameKey(newName),
        parentId: newParentId,
        parentKey: groupParentKey(newParentId),
      })
    }
    clash = { id, name: newName, parentId: newParentId }
    if (description !== undefined) data.description = description
    if (archived !== undefined) data.archivedAt = archived ? (group.archivedAt ?? new Date()) : null

    const updated = await prisma.sourceGroup.update({
      where: { id },
      data,
      select: { id: true, name: true, parentId: true, description: true, archivedAt: true },
    })
    return NextResponse.json(updated)
  } catch (error) {
    if (prismaErrorCode(error) === "P2025") return NextResponse.json({ error: "Group not found" }, { status: 404 })
    if (prismaErrorCode(error) === "P2002") {
      const error = clash ? await groupNameConflict(clash.parentId, clash.name, clash.id) : "There's already a group with that name there"
      return NextResponse.json({ error }, { status: 409 })
    }
    console.error("PATCH /api/source-groups/[id] error:", error)
    return NextResponse.json({ error: "Failed to update the group" }, { status: 500 })
  }
}

/**
 * Hard delete (Admin and Leadership). Refused while the group has child
 * groups. Its memberships go with it, so each member source gets a
 * GROUP_DELETE revision (noting the group's path) and a version bump, in the
 * same transaction; their past revisions keep the path too.
 */
export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canDeleteSourceGroup(session.user.appRole)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const { id } = await params

    const children = await prisma.sourceGroup.count({ where: { parentId: id } })
    if (children > 0) {
      return NextResponse.json(
        { error: "This group has groups inside it. Move or delete those first." },
        { status: 409 }
      )
    }
    await prisma.$transaction(
      async (tx) => {
        const groups = await loadGroupNodes(tx)
        if (!groups.some((g) => g.id === id)) throw new GroupNotFound()
        const path = groupPath(groups, id)
        const members = await tx.sourceGroupMember.findMany({ where: { groupId: id }, select: { sourceId: true } })
        const sourceIds = members.map((m) => m.sourceId)
        await tx.sourceGroup.delete({ where: { id } })
        if (sourceIds.length > 0) {
          await tx.source.updateMany({
            where: { id: { in: sourceIds } },
            data: { updatedAt: new Date(), updatedByName: editorNameFor(session), version: { increment: 1 } },
          })
          await writeRevisions(tx, sourceIds, "GROUP_DELETE", session, `Deleted the group “${path}”`)
        }
      },
      { timeout: 30_000 }
    )
    return new NextResponse(null, { status: 204 })
  } catch (error) {
    if (error instanceof GroupNotFound || prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Group not found" }, { status: 404 })
    }
    // A child added between the count and the delete trips the Restrict FK.
    if (prismaErrorCode(error) === "P2003") {
      return NextResponse.json(
        { error: "This group has groups inside it. Move or delete those first." },
        { status: 409 }
      )
    }
    console.error("DELETE /api/source-groups/[id] error:", error)
    return NextResponse.json({ error: "Failed to delete the group" }, { status: 500 })
  }
}

class GroupNotFound extends Error {}
