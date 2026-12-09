import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkWriteLimit, requireJSON, validationErrorResponse } from "@/lib/api-helpers"
import { SOURCE_IMPORT_MAX_CONTACTS, sourceImportPreviewSchema } from "@/lib/validations"
import {
  GROUP_PATH_SEPARATOR, canAdministerSources, dropArchivedGroupPaths, findDuplicates, planGroupPaths, sourceNameKey,
} from "@/lib/sources"
import { duplicateCandidates, loadGroupNodes } from "@/lib/sources-server"
import { parseSourceVCards } from "@/lib/vcard"

export const dynamic = "force-dynamic"

/**
 * POST { vcf }: parse a vCard file and say what importing it would do, row
 * by row (fields, warnings, groups it would create, likely duplicates in the
 * database and earlier in the file). Writes nothing. Admin and Leadership.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 })
    if (!canAdministerSources(session.user.appRole)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const badType = requireJSON(request)
    if (badType) return badType

    const result = sourceImportPreviewSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)

    const fromFile = parseSourceVCards(result.data.vcf)
    if (fromFile.length === 0) {
      return NextResponse.json({ error: "No contacts found. Is it a .vcf file?" }, { status: 400 })
    }
    if (fromFile.length > SOURCE_IMPORT_MAX_CONTACTS) {
      return NextResponse.json(
        { error: `That file has ${fromFile.length} contacts; split it into files of ${SOURCE_IMPORT_MAX_CONTACTS} or fewer.` },
        { status: 400 }
      )
    }

    const live = fromFile.filter((r) => !r.error)
    const candidateOf = (r: (typeof fromFile)[number]) => ({
      name: r.name,
      phones: r.phones.map((p) => p.number),
      emails: r.emails.map((e) => e.email),
    })
    const [groups, existing] = await Promise.all([
      loadGroupNodes(prisma),
      duplicateCandidates(live.map(candidateOf)),
    ])
    // The commit route drops the same paths, so the preview shows what will happen.
    const parsed = fromFile.map((row) => {
      if (row.error) return row
      const { kept, warnings } = dropArchivedGroupPaths(row.groupPaths, groups)
      return { ...row, groupPaths: kept, warnings: [...row.warnings, ...warnings] }
    })

    // The file against itself: index earlier rows by name key, phone and email.
    const seen = new Map<string, number[]>()
    const rows = parsed.map((row) => {
      if (row.error) return { ...row, groups: [], newGroups: [], duplicates: [], fileDuplicates: [] }
      const candidate = candidateOf(row)
      const keys = [
        ...(sourceNameKey(row.name) ? [`n:${sourceNameKey(row.name)}`] : []),
        ...candidate.phones.map((p) => `p:${p}`),
        ...candidate.emails.map((e) => `e:${e}`),
      ]
      const fileDuplicates = [...new Set(keys.flatMap((k) => seen.get(k) ?? []))].sort((a, b) => a - b)
      for (const k of keys) seen.set(k, [...(seen.get(k) ?? []), row.index])
      return {
        ...row,
        groups: row.groupPaths.map((p) => p.join(GROUP_PATH_SEPARATOR)),
        newGroups: planGroupPaths(row.groupPaths, groups),
        duplicates: findDuplicates(candidate, existing),
        fileDuplicates,
      }
    })

    return NextResponse.json({
      rows,
      newGroups: planGroupPaths(
        parsed.filter((r) => !r.error).flatMap((r) => r.groupPaths),
        groups
      ),
    })
  } catch (error) {
    console.error("POST /api/sources/import/preview error:", error)
    return NextResponse.json({ error: "Failed to read the file" }, { status: 500 })
  }
}
