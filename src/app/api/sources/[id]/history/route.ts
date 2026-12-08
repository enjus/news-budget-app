import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkReadLimit } from "@/lib/api-helpers"
import { SHARED_SOURCE_WHERE, diffSnapshots, type SourceSnapshot } from "@/lib/sources"

export const dynamic = "force-dynamic"

type RouteContext = { params: Promise<{ id: string }> }

/** Every revision, newest first, each with what changed since the one before. */
export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited
    const { id } = await params

    const source = await prisma.source.findFirst({ where: { ...SHARED_SOURCE_WHERE, id }, select: { id: true } })
    if (!source) return NextResponse.json({ error: "Source not found" }, { status: 404 })

    const revisions = await prisma.sourceRevision.findMany({
      where: { sourceId: id },
      orderBy: { createdAt: "asc" },
      select: { id: true, kind: true, editorName: true, createdAt: true, note: true, snapshot: true },
    })

    const views = revisions.map((r, i) => ({
      id: r.id,
      kind: r.kind,
      editorName: r.editorName,
      createdAt: r.createdAt,
      note: r.note,
      changes: diffSnapshots(
        i > 0 ? (revisions[i - 1].snapshot as unknown as SourceSnapshot) : null,
        r.snapshot as unknown as SourceSnapshot
      ),
    }))
    return NextResponse.json(views.reverse())
  } catch (error) {
    console.error("GET /api/sources/[id]/history error:", error)
    return NextResponse.json({ error: "Failed to load the history" }, { status: 500 })
  }
}
