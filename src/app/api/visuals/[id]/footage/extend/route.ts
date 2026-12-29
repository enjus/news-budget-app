// "Keep 30 more days" on a closed Video edit request's footage
// (docs/video-edit-requests.md §8). A POST from the request page's button,
// never a GET: the warning email links to the page, and mail scanners open
// every link, so a link that extended would extend every request.
import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { canCreateContent } from "@/lib/utils"
import { checkWriteLimit, requireJSON } from "@/lib/api-helpers"
import { canActOnVisual, isTerminalStatus } from "@/lib/visual-requests"
import { extendedDeleteAfter } from "@/lib/visual-uploads"

export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ id: string }> }

type Outcome = { status: number; body: Record<string, unknown> }

/**
 * Moves the delete date to 30 days past the later of now and the current date,
 * and clears footageWarnedAt so the warning goes out again before the new
 * date. The assignee or an elevated role; no limit on how often (decision 10).
 * The row is locked for the read and write, as the cron's purge locks it, so
 * an extension and a purge can't cross.
 */
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 })
    }
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const jsonError = requireJSON(request)
    if (jsonError) return jsonError

    const { id } = await params
    const actor = { role: session.user.appRole, personId: session.user.personId ?? null }
    const now = new Date()

    const outcome = await prisma.$transaction(async (tx): Promise<Outcome> => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Visual" WHERE id = ${id} FOR UPDATE`
      if (locked.length === 0) return { status: 404, body: { error: "Request not found" } }
      const visual = await tx.visual.findUnique({
        where: { id },
        select: {
          status: true,
          type: true,
          personId: true,
          requestedById: true,
          editorId: true,
          footageDeleteAfter: true,
          footageDeletedAt: true,
        },
      })
      if (!visual) return { status: 404, body: { error: "Request not found" } }
      if (visual.footageDeletedAt) return { status: 409, body: { error: "This footage has already been deleted" } }
      if (!visual.footageDeleteAfter || !isTerminalStatus(visual.status)) {
        return { status: 409, body: { error: "This request's footage has no delete date to extend" } }
      }
      if (!canActOnVisual(actor, visual, "extendFootage")) {
        return { status: 403, body: { error: "Only the assignee or the desk can keep this footage longer" } }
      }
      const footageDeleteAfter = extendedDeleteAfter(visual.footageDeleteAfter, now)
      await tx.visual.update({ where: { id }, data: { footageDeleteAfter, footageWarnedAt: null } })
      return { status: 200, body: { footageDeleteAfter: footageDeleteAfter.toISOString() } }
    })
    return NextResponse.json(outcome.body, { status: outcome.status })
  } catch (error) {
    console.error("POST /api/visuals/[id]/footage/extend error:", error)
    return NextResponse.json({ error: "Couldn't keep the footage longer" }, { status: 500 })
  }
}
