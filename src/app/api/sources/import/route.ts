import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import type { Prisma } from "@prisma/client"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkWriteLimit, requireJSON, validationErrorResponse } from "@/lib/api-helpers"
import { SOURCE_IMPORT_MAX_CONTACTS, sourceImportCommitSchema } from "@/lib/validations"
import { buildSnapshot, canAdministerSources, dropArchivedGroupPaths, sourceNameKey } from "@/lib/sources"
import { editorNameFor, ensureGroupPath, loadGroupNodes } from "@/lib/sources-server"
import { parseSourceVCards, type ImportedSource } from "@/lib/vcard"

export const dynamic = "force-dynamic"

const BATCH = 25

/**
 * POST { vcf, include }: import the chosen rows. The file is parsed again
 * here rather than trusting the preview's payload. Group paths are found or
 * created first, in one transaction; then sources are written in batches,
 * each with an IMPORT revision crediting the importer. A failed batch is
 * reported and the rest carry on. Admin and Leadership.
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

    const result = sourceImportCommitSchema.safeParse(await request.json().catch(() => null))
    if (!result.success) return validationErrorResponse(result.error)

    const parsed = parseSourceVCards(result.data.vcf)
    if (parsed.length > SOURCE_IMPORT_MAX_CONTACTS) {
      return NextResponse.json({ error: "Too many contacts in one file" }, { status: 400 })
    }
    const include = new Set(result.data.include)
    const groupsBefore = await loadGroupNodes(prisma)
    // Memberships in archived groups are skipped, as the preview warned.
    const rows = parsed
      .filter((r) => include.has(r.index) && !r.error)
      .map((r) => ({ ...r, groupPaths: dropArchivedGroupPaths(r.groupPaths, groupsBefore).kept }))
    if (rows.length === 0) return NextResponse.json({ error: "Nothing selected to import" }, { status: 400 })

    // Group paths first: "Politics>Oregon Legislature" → the deepest group's id.
    const pathKey = (path: string[]) => path.map((p) => p.toLowerCase()).join(">")
    const pathIds = new Map<string, string>()
    const uniquePaths = new Map(rows.flatMap((r) => r.groupPaths).map((p) => [pathKey(p), p]))
    await prisma.$transaction(
      async (tx) => {
        for (const [key, path] of uniquePaths) {
          pathIds.set(key, await ensureGroupPath(tx, path, session.user.id))
        }
      },
      { timeout: 60_000 }
    )
    const groups = await loadGroupNodes(prisma)
    const editorName = editorNameFor(session)

    let created = 0
    const failed: { index: number; name: string }[] = []
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH)
      try {
        await prisma.$transaction(
          async (tx) => {
            const revisions: Prisma.SourceRevisionCreateManyInput[] = []
            for (const row of batch) {
              const memberships = row.groupPaths.map((p) => ({ groupId: pathIds.get(pathKey(p))!, role: null }))
              const data = sourceData(row)
              const source = await tx.source.create({
                data: {
                  ...data,
                  createdById: session.user.id,
                  updatedByName: editorName,
                  phones: { create: row.phones.map((p, n) => ({ ...p, sortOrder: n })) },
                  emails: { create: row.emails.map((e, n) => ({ ...e, sortOrder: n })) },
                  memberships: { create: memberships },
                },
                select: { id: true },
              })
              // Built from what was just written, rather than read back, to keep a big import quick.
              const snapshot = buildSnapshot(
                { ...data, archivedAt: null, doNotContact: false, doNotContactReason: null, phones: row.phones, emails: row.emails, memberships },
                groups
              )
              revisions.push({
                sourceId: source.id,
                kind: "IMPORT",
                snapshot: snapshot as unknown as Prisma.InputJsonValue,
                editedById: session.user.id,
                editorName,
              })
            }
            await tx.sourceRevision.createMany({ data: revisions })
          },
          { timeout: 60_000 }
        )
        created += batch.length
      } catch (error) {
        console.error("POST /api/sources/import batch failed:", error)
        failed.push(...batch.map((r) => ({ index: r.index, name: r.name })))
      }
    }

    return NextResponse.json({ created, failed, groupsCreated: groups.length - groupsBefore.length })
  } catch (error) {
    console.error("POST /api/sources/import error:", error)
    return NextResponse.json({ error: "Import failed" }, { status: 500 })
  }
}

function sourceData(row: ImportedSource) {
  return {
    name: row.name,
    nameKey: sourceNameKey(row.name),
    title: row.title,
    pronouns: row.pronouns,
    notes: row.notes,
    xHandle: row.xHandle,
    blueskyHandle: row.blueskyHandle,
    linkedinSlug: row.linkedinSlug,
    instagramHandle: row.instagramHandle,
  }
}
