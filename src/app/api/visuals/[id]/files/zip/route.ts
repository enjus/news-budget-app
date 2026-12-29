// "Download all" (docs/video-edit-requests.md §7): every finished file of a
// request as one streamed zip, for the same people as a single download
// ("downloadFootage"). Store mode (video doesn't compress; the CPU stays idle).
// A streamed zip has no Content-Length and can't resume (decision 9).
//
// ZIP64 is left to archiver (added where sizes or offsets pass 4 GB), not
// forced: macOS's Archive Utility (ditto) can't open forceZip64 archives with
// an entry of 2 GB or more, but opens automatic-ZIP64 ones, archives over 4 GB
// included (tested Dec 29). One case still fails there: a single file over
// 4 GB, whose streamed entry Archive Utility rejects (unzip, 7-Zip and The
// Unarchiver are fine). Per-file downloads always work.
import { createReadStream, type ReadStream } from "node:fs"
import fs from "node:fs/promises"
import { Readable } from "node:stream"
import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { ZipArchive } from "archiver"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkReadLimit } from "@/lib/api-helpers"
import { canActOnVisual, requestDisplayName, type VisualActor } from "@/lib/visual-requests"
import { contentDisposition, isCuid, zipEntryNames } from "@/lib/visual-uploads"
import { footageFilePath, uploadSettings } from "@/lib/visual-uploads-server"

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authorized" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited
    const actor: VisualActor = { role: session.user.appRole, personId: session.user.personId ?? null }

    const settings = await uploadSettings()
    if (!settings.dir) return NextResponse.json({ error: "Footage isn't available right now" }, { status: 503 })

    const { id } = await params
    if (!isCuid(id)) return NextResponse.json({ error: "Request not found" }, { status: 404 })
    const visual = await prisma.visual.findUnique({
      where: { id },
      select: {
        status: true,
        type: true,
        description: true,
        videoHeadline: true,
        personId: true,
        requestedById: true,
        editorId: true,
        footageDeletedAt: true,
        story: { select: { slug: true } },
        files: {
          where: { status: "COMPLETE", deletedAt: null },
          orderBy: { createdAt: "asc" },
          select: { id: true, filename: true, completedAt: true },
        },
      },
    })
    if (!visual) return NextResponse.json({ error: "Request not found" }, { status: 404 })
    if (visual.footageDeletedAt) return NextResponse.json({ error: "This footage has been deleted" }, { status: 410 })
    if (!canActOnVisual(actor, visual, "downloadFootage")) {
      return NextResponse.json(
        { error: "Footage can be downloaded by the requester, editor, assignee and the desk" },
        { status: 403 },
      )
    }
    if (visual.files.length === 0) return NextResponse.json({ error: "There's no finished footage to download" }, { status: 404 })

    const dir = settings.dir
    const paths = visual.files.map((f) => footageFilePath(dir, id, f.id))
    // Check every file is there before starting: once streaming, an error can only cut the zip short.
    for (const p of paths) {
      try {
        await fs.access(p)
      } catch {
        console.error(`GET footage zip: ${p} is missing on disk`)
        return NextResponse.json({ error: "Some footage is missing; tell the video desk" }, { status: 500 })
      }
    }

    const archive = new ZipArchive({ store: true })
    const streams: ReadStream[] = []
    const stop = () => {
      archive.abort()
      for (const s of streams) s.destroy()
    }
    archive.on("error", (error) => {
      console.error("GET footage zip: archive error", error)
      stop()
    })
    request.signal.addEventListener("abort", stop, { once: true })

    const names = zipEntryNames(visual.files)
    visual.files.forEach((f, i) => {
      const stream = createReadStream(paths[i])
      streams.push(stream)
      archive.append(stream, { name: names[i], date: f.completedAt ?? new Date() })
    })
    void archive.finalize().catch(() => {})

    const zipName = `${visual.story?.slug ?? requestDisplayName(visual)} footage.zip`
    return new Response(Readable.toWeb(archive) as ReadableStream<Uint8Array>, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": contentDisposition(zipName),
        "Cache-Control": "private, no-store",
      },
    })
  } catch (error) {
    console.error("GET /api/visuals/[id]/files/zip error:", error)
    return NextResponse.json({ error: "Failed to build the zip" }, { status: 500 })
  }
}
