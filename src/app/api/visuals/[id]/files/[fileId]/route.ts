// One footage file (docs/video-edit-requests.md §7): download it, or delete it.
//
// GET serves only through this authenticated route, never a public URL, and
// only to the requester, editor, assignee and elevated roles ("downloadFootage",
// decision 5). Always an attachment (octet-stream, so an uploaded .html or .svg
// can't run on the app's origin), read from <dir>/<visualId>/<fileId> (ids, never
// the filename), with Range support so a cut download can resume.
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import { Readable } from "node:stream"
import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { checkReadLimit, checkWriteLimit } from "@/lib/api-helpers"
import { canActOnVisual, type VisualActor } from "@/lib/visual-requests"
import { contentDisposition, footageEtag, isCuid, parseRange } from "@/lib/visual-uploads"
import { footageFilePath, removeFootageFile, uploadSettings } from "@/lib/visual-uploads-server"

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string; fileId: string }> }

const fileSelect = {
  id: true,
  visualId: true,
  filename: true,
  size: true,
  status: true,
  uploadedById: true,
  completedAt: true,
  deletedAt: true,
  visual: {
    select: { status: true, type: true, personId: true, requestedById: true, editorId: true, footageDeletedAt: true },
  },
} as const

async function findFile(id: string, fileId: string) {
  if (!isCuid(id) || !isCuid(fileId)) return null
  return prisma.visualFile.findFirst({ where: { id: fileId, visualId: id }, select: fileSelect })
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authorized" }, { status: 401 })
    const limited = checkReadLimit(session.user.id)
    if (limited) return limited
    const actor: VisualActor = { role: session.user.appRole, personId: session.user.personId ?? null }

    const settings = await uploadSettings()
    if (!settings.dir) return NextResponse.json({ error: "Footage isn't available right now" }, { status: 503 })

    const { id, fileId } = await params
    const file = await findFile(id, fileId)
    if (!file) return NextResponse.json({ error: "File not found" }, { status: 404 })
    if (file.deletedAt || file.visual.footageDeletedAt) {
      return NextResponse.json({ error: "This footage has been deleted" }, { status: 410 })
    }
    if (file.status !== "COMPLETE") {
      return NextResponse.json({ error: "This file is still uploading" }, { status: 409 })
    }
    if (!canActOnVisual(actor, file.visual, "downloadFootage", file)) {
      return NextResponse.json(
        { error: "Footage can be downloaded by the requester, editor, assignee and the desk" },
        { status: 403 },
      )
    }

    const path = footageFilePath(settings.dir, file.visualId, file.id)
    let size: number
    try {
      size = (await fs.stat(path)).size
    } catch {
      console.error(`GET footage: ${path} is missing on disk`)
      return NextResponse.json({ error: "File not found" }, { status: 404 })
    }

    const etag = footageEtag(file.id, size)
    const headers = new Headers({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": contentDisposition(file.filename),
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Cache-Control": "private, no-store",
    })
    if (file.completedAt) headers.set("Last-Modified", file.completedAt.toUTCString())

    const range = parseRange(request.headers.get("range"), size, { ifRange: request.headers.get("if-range"), etag })
    if (range.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    const start = range.kind === "partial" ? range.start : 0
    const end = range.kind === "partial" ? range.end : size - 1
    headers.set("Content-Length", String(size === 0 ? 0 : end - start + 1))
    if (range.kind === "partial") headers.set("Content-Range", `bytes ${start}-${end}/${size}`)

    const stream = size === 0 ? null : createReadStream(path, { start, end })
    // Stop reading if the client goes away mid-download.
    request.signal.addEventListener("abort", () => stream?.destroy(), { once: true })
    const body = stream ? (Readable.toWeb(stream) as ReadableStream<Uint8Array>) : null
    return new Response(body, { status: range.kind === "partial" ? 206 : 200, headers })
  } catch (error) {
    console.error("GET /api/visuals/[id]/files/[fileId] error:", error)
    return NextResponse.json({ error: "Failed to download the file" }, { status: 500 })
  }
}

/** Deletes a finished file: its uploader, the assignee or elevated roles, while the request is open ("deleteFile"). */
export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) return NextResponse.json({ error: "Not authorized" }, { status: 401 })
    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited
    const actor: VisualActor = { role: session.user.appRole, personId: session.user.personId ?? null }

    const settings = await uploadSettings()
    if (!settings.dir) return NextResponse.json({ error: "Footage isn't available right now" }, { status: 503 })

    const { id, fileId } = await params
    const file = await findFile(id, fileId)
    if (!file || file.deletedAt) return NextResponse.json({ error: "File not found" }, { status: 404 })
    if (!canActOnVisual(actor, file.visual, "deleteFile", file)) {
      return NextResponse.json({ error: "You can't delete this file" }, { status: 403 })
    }
    if (file.status !== "COMPLETE") {
      return NextResponse.json({ error: "This file is still uploading; cancel the upload instead" }, { status: 409 })
    }

    // The row goes only if the disk removal succeeds: a failure rolls it back,
    // so the list never shows a file that's gone or hides one that isn't.
    const dir = settings.dir
    await prisma.$transaction(async (tx) => {
      await tx.visualFile.delete({ where: { id: file.id } })
      await removeFootageFile(dir, file.visualId, file.id)
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("DELETE /api/visuals/[id]/files/[fileId] error:", error)
    return NextResponse.json({ error: "Failed to delete the file" }, { status: 500 })
  }
}
