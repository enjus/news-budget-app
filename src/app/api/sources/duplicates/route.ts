import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { checkReadLimit } from "@/lib/api-helpers"
import { normalizeSourcePhone } from "@/lib/sources"
import { duplicateMatches } from "@/lib/sources-server"

export const dynamic = "force-dynamic"

/**
 * GET /api/sources/duplicates?name=&phone=&phone=&email=&exclude=
 * Possible duplicates of what's in the source form: the same name (ignoring
 * case, punctuation, initials and order), phone or email. Archived sources
 * are included and labeled. A warning only; nothing is blocked.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited

    const params = request.nextUrl.searchParams
    const phones = params
      .getAll("phone")
      .slice(0, 20)
      .map((p) => normalizeSourcePhone(p)?.number)
      .filter((p): p is string => !!p)
    const emails = params
      .getAll("email")
      .slice(0, 20)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes("@"))

    const matches = await duplicateMatches(
      { name: (params.get("name") ?? "").slice(0, 150), phones, emails },
      params.get("exclude") ?? undefined
    )
    return NextResponse.json(matches)
  } catch (error) {
    console.error("GET /api/sources/duplicates error:", error)
    return NextResponse.json({ error: "Failed to check for duplicates" }, { status: 500 })
  }
}
