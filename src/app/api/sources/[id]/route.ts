import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  checkReadLimit, checkWriteLimit, prismaErrorCode, requireJSON, validationErrorResponse,
} from "@/lib/api-helpers"
import { archiveSourceSchema, updateSourceSchema } from "@/lib/validations"
import { SHARED_SOURCE_WHERE, canAdministerSources, canWriteSources } from "@/lib/sources"
import {
  checkMembershipGroups, editorNameFor, loadSourceDetail, sourceChildData, sourceScalarData, writeRevision,
} from "@/lib/sources-server"

export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ id: string }> }

/** Thrown inside a transaction to roll it back and answer with `status`. */
class Rejected extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

const CONFLICT = "Someone else just edited this source. Reload to see their changes."

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited
    const { id } = await params
    const source = await loadSourceDetail(id)
    if (!source) return NextResponse.json({ error: "Source not found" }, { status: 404 })
    return NextResponse.json(source)
  } catch (error) {
    console.error("GET /api/sources/[id] error:", error)
    return NextResponse.json({ error: "Failed to load the source" }, { status: 500 })
  }
}

/**
 * Either the whole edit form (fields, phones, emails and memberships, which
 * replace the stored lists) or `{ archived, version }` alone. Both check
 * `version`, bump "last updated" and write a revision in the same
 * transaction. This is the only route that changes memberships.
 */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canWriteSources(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType
    const { id } = await params

    const body = await request.json().catch(() => null)
    const stamp = { updatedAt: new Date(), updatedByName: editorNameFor(session), version: { increment: 1 } }

    if (body && typeof body === "object" && "archived" in body) {
      const result = archiveSourceSchema.safeParse(body)
      if (!result.success) return validationErrorResponse(result.error)
      const { archived, version } = result.data
      await prisma.$transaction(async (tx) => {
        const current = await tx.source.findFirst({
          where: { ...SHARED_SOURCE_WHERE, id },
          select: { archivedAt: true },
        })
        if (!current) throw new Rejected(404, "Source not found")
        if (!!current.archivedAt === archived) return
        const { count } = await tx.source.updateMany({
          where: { id, version },
          data: { ...stamp, archivedAt: archived ? new Date() : null },
        })
        if (count === 0) throw new Rejected(409, CONFLICT)
        await writeRevision(tx, id, archived ? "ARCHIVE" : "RESTORE", session)
      })
    } else {
      const result = updateSourceSchema.safeParse(body)
      if (!result.success) return validationErrorResponse(result.error)
      const { version, ...fields } = result.data
      await prisma.$transaction(async (tx) => {
        const current = await tx.source.findFirst({
          where: { ...SHARED_SOURCE_WHERE, id },
          select: { memberships: { select: { groupId: true } } },
        })
        if (!current) throw new Rejected(404, "Source not found")
        const groupError = await checkMembershipGroups(
          tx,
          fields.groups.map((g) => g.groupId),
          current.memberships.map((m) => m.groupId)
        )
        if (groupError) throw new Rejected(400, groupError)

        const { count } = await tx.source.updateMany({
          where: { id, version },
          data: { ...sourceScalarData(fields), ...stamp },
        })
        if (count === 0) throw new Rejected(409, CONFLICT)

        await tx.sourcePhone.deleteMany({ where: { sourceId: id } })
        await tx.sourceEmail.deleteMany({ where: { sourceId: id } })
        await tx.sourceGroupMember.deleteMany({ where: { sourceId: id } })
        await tx.source.update({ where: { id }, data: sourceChildData(fields) })
        await writeRevision(tx, id, "EDIT", session)
      })
    }

    return NextResponse.json(await loadSourceDetail(id))
  } catch (error) {
    if (error instanceof Rejected) return NextResponse.json({ error: error.message }, { status: error.status })
    if (prismaErrorCode(error) === "P2025") return NextResponse.json({ error: "Source not found" }, { status: 404 })
    console.error("PATCH /api/sources/[id] error:", error)
    return NextResponse.json({ error: "Failed to save the source" }, { status: 500 })
  }
}

/** Hard delete (Admin and Leadership): the contact log, phones, emails, memberships and history go too. */
export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canAdministerSources(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const { id } = await params
    await prisma.source.delete({ where: { id } })
    return new NextResponse(null, { status: 204 })
  } catch (error) {
    if (prismaErrorCode(error) === "P2025") return NextResponse.json({ error: "Source not found" }, { status: 404 })
    console.error("DELETE /api/sources/[id] error:", error)
    return NextResponse.json({ error: "Failed to delete the source" }, { status: 500 })
  }
}
