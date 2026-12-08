import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkReadLimit } from "@/lib/api-helpers"
import { CSV_BOM, toCsvRow } from "@/lib/csv"
import { SHARED_SOURCE_WHERE, buildSourcesCsv, canAdministerSources, groupPath } from "@/lib/sources"
import { loadGroupNodes } from "@/lib/sources-server"
import { todayString } from "@/lib/utils"

export const dynamic = "force-dynamic"

/** The whole source database as a CSV, archived sources included (Admin and Leadership only). */
export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canAdministerSources(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited

    const [sources, groups] = await Promise.all([
      prisma.source.findMany({
        where: SHARED_SOURCE_WHERE,
        orderBy: { name: "asc" },
        include: {
          phones: { orderBy: { sortOrder: "asc" } },
          emails: { orderBy: { sortOrder: "asc" } },
          memberships: { select: { groupId: true, role: true } },
        },
      }),
      loadGroupNodes(prisma),
    ])
    const byId = new Map(groups.map((g) => [g.id, g]))

    const rows = buildSourcesCsv(
      sources.map((s) => ({
        ...s,
        groups: s.memberships.map((m) => ({ path: groupPath(byId, m.groupId), role: m.role })),
      }))
    )
    const csv = rows.map(toCsvRow).join("\r\n") + "\r\n"

    return new Response(CSV_BOM + csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="newsroom-sources-${todayString()}.csv"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (error) {
    console.error("GET /api/admin/sources/export error:", error)
    return NextResponse.json({ error: "Failed to export sources" }, { status: 500 })
  }
}
