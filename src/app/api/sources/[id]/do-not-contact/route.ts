import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  checkWriteLimit, prismaErrorCode, requireJSON, validationErrorResponse,
} from "@/lib/api-helpers"
import { doNotContactSchema } from "@/lib/validations"
import { SHARED_SOURCE_WHERE, canSetDoNotContact } from "@/lib/sources"
import { editorNameFor, loadSourceDetail, writeRevision } from "@/lib/sources-server"

export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ id: string }> }

/**
 * PUT { doNotContact, reason }: set or clear the flag (Admin and Leadership).
 * Both need a reason. A set reason is shown to everyone on the banner; a
 * clearing reason is kept as the revision's note. Neither checks nor bumps
 * `version`: the edit form doesn't carry the flag, so a form open elsewhere
 * can still save without clobbering it.
 */
export async function PUT(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canSetDoNotContact(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType
    const { id } = await params

    const result = doNotContactSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)
    const { doNotContact, reason } = result.data

    const exists = await prisma.source.findFirst({ where: { ...SHARED_SOURCE_WHERE, id }, select: { id: true } })
    if (!exists) return NextResponse.json({ error: "Source not found" }, { status: 404 })

    await prisma.$transaction(async (tx) => {
      await tx.source.update({
        where: { id },
        data: {
          doNotContact,
          doNotContactReason: doNotContact ? reason : null,
          doNotContactSetById: doNotContact ? session.user.id : null,
          doNotContactSetAt: doNotContact ? new Date() : null,
          updatedAt: new Date(),
          updatedByName: editorNameFor(session),
        },
      })
      await writeRevision(tx, id, "DO_NOT_CONTACT", session, doNotContact ? null : reason)
    })
    return NextResponse.json(await loadSourceDetail(id))
  } catch (error) {
    if (prismaErrorCode(error) === "P2025") return NextResponse.json({ error: "Source not found" }, { status: 404 })
    console.error("PUT /api/sources/[id]/do-not-contact error:", error)
    return NextResponse.json({ error: "Failed to update do-not-contact" }, { status: 500 })
  }
}
