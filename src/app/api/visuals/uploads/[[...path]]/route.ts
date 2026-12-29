// tus endpoint for footage uploads (docs/video-edit-requests.md §6).
//
// Excluded from the auth proxy (src/proxy.ts): Next 16's proxy buffers request
// bodies and truncates them at 10 MB, which would corrupt every 16 MiB chunk.
// So every method here does its own auth (uploadRouteSession), and our checks
// run before the request reaches the tus server:
//
// - POST (create): the "upload" permission, the per-file, per-request and
//   file-count limits and free space, checked and the VisualFile row inserted
//   under a lock on the request, then tus creates the file as
//   <visualId>/<fileId>. Write-limited.
// - HEAD / PATCH (resume, chunks): the file's uploader only, and not once the
//   request is finished. Not write-limited: a 5 GB file is ~320 PATCHes.
// - DELETE (cancel an unfinished upload): the uploader; the row goes too.
//
// No GET: finished files are served only by GET /api/visuals/[id]/files/[fileId].
import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { checkWriteLimit } from "@/lib/api-helpers"
import { canActOnVisual, isTerminalStatus } from "@/lib/visual-requests"
import { decodeUploadUrlId, parseTusMetadata, uploadAllowed, type UploadRefusal } from "@/lib/visual-uploads"
import {
  freeBytes,
  markUploadComplete,
  pendingUploadIds,
  removeFootageFile,
  reservedBytes,
  tusServer,
  uploadRouteSession,
  uploadSettings,
  type UploadSession,
  type UploadSettings,
} from "@/lib/visual-uploads-server"

export const dynamic = 'force-dynamic'

type TusRequest = Parameters<ReturnType<typeof tusServer>["handleWeb"]>[0]

/** A plain-text reply with the tus header, so tus-js-client shows the message. */
function reply(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { "Tus-Resumable": "1.0.0", "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  })
}

const REFUSAL_STATUS: Record<UploadRefusal, number> = {
  empty: 400,
  fileTooLarge: 413,
  requestFull: 413,
  tooManyFiles: 409,
  diskFull: 507,
}

type Ready = { error: null; auth: UploadSession; settings: UploadSettings } | { error: Response }

/** Shared preamble: signed in, uploads on, and no method override (tus would act on it after our checks). */
async function preamble(req: NextRequest): Promise<Ready> {
  const auth = await uploadRouteSession(req)
  if (!auth) return { error: reply(401, "Unauthorized") }
  const settings = await uploadSettings()
  if (!settings.enabled) return { error: reply(503, "Footage uploads aren't available right now") }
  if (req.headers.has("x-http-method-override")) return { error: reply(400, "Method override isn't supported") }
  return { error: null, auth, settings }
}

/** The VisualFile a HEAD, PATCH or DELETE is about, from the last path segment, for its uploader only. */
async function uploadFor(req: NextRequest, personId: string | null) {
  const last = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? ""
  const ids = decodeUploadUrlId(last)
  if (!ids) return { error: reply(404, "Upload not found") }
  const file = await prisma.visualFile.findFirst({
    where: { id: ids.fileId, visualId: ids.visualId, deletedAt: null },
    select: { id: true, visualId: true, status: true, uploadedById: true, visual: { select: { status: true } } },
  })
  if (!file) return { error: reply(404, "Upload not found") }
  // Only the person who started an upload may continue or cancel it.
  if (personId === null || file.uploadedById !== personId) {
    return { error: reply(403, "Only the person who started this upload can continue it") }
  }
  return { file }
}

export async function POST(req: NextRequest) {
  try {
    const pre = await preamble(req)
    if (pre.error) return pre.error
    const { auth, settings } = pre
    const { actor, session } = auth

    const limited = checkWriteLimit(session.user.id)
    if (limited) return limited

    // Uploads are tracked by uploader (only they may resume one, and may delete
    // their own files), so the account must be linked to a Person.
    if (actor.personId === null) {
      return reply(403, "Your account isn't linked to a person on the roster, so it can't upload footage")
    }

    const lengthHeader = req.headers.get("upload-length")
    if (req.headers.has("upload-defer-length") || !lengthHeader || !/^\d{1,16}$/.test(lengthHeader)) {
      return reply(400, "Upload-Length is required")
    }
    const size = Number(lengthHeader)
    const meta = parseTusMetadata(req.headers.get("upload-metadata"))
    if (!meta.ok) return reply(400, meta.error)
    const { visualId, filename, filetype } = meta.value

    const dir = settings.dir!
    // Disk figures are read outside the lock; the free-space floor leaves room for a near-simultaneous start.
    const [free, reserved] = await Promise.all([freeBytes(dir), reservedBytes(dir)])

    const created = await prisma.$transaction(async (tx): Promise<{ error: Response } | { error: null; fileId: string }> => {
      // Lock the request so two uploads starting together can't both fit under its limits.
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Visual" WHERE id = ${visualId} FOR UPDATE`
      if (locked.length === 0) return { error: reply(404, "Request not found") }
      const visual = await tx.visual.findUnique({
        where: { id: visualId },
        select: {
          status: true,
          type: true,
          personId: true,
          requestedById: true,
          editorId: true,
          files: { where: { deletedAt: null }, select: { size: true } },
        },
      })
      if (!visual) return { error: reply(404, "Request not found") }
      if (!canActOnVisual(actor, visual, "upload")) {
        return {
          error: reply(
            403,
            visual.type !== "VIDEO"
              ? "Footage can only be uploaded to Video edit requests"
              : isTerminalStatus(visual.status)
                ? "This request is finished, so footage can't be added"
                : "Only the requester, editor, assignee or the desk can upload footage to this request",
          ),
        }
      }
      const allowed = uploadAllowed({
        size,
        requestBytes: visual.files.reduce((sum, f) => sum + Number(f.size), 0),
        fileCount: visual.files.length,
        freeBytes: free,
        reservedBytes: reserved,
        limits: settings.config,
      })
      if (!allowed.ok) return { error: reply(REFUSAL_STATUS[allowed.reason], allowed.error) }
      const file = await tx.visualFile.create({
        data: { visualId, filename, contentType: filetype, size: BigInt(size), uploadedById: actor.personId },
        select: { id: true },
      })
      return { error: null, fileId: file.id }
    })
    if (created.error) return created.error
    const { fileId } = created

    pendingUploadIds.set(req, `${visualId}/${fileId}`)
    let res: Response
    try {
      res = await tusServer(settings).handleWeb(req as unknown as TusRequest)
    } catch (error) {
      res = reply(500, "Couldn't start the upload")
      console.error("POST /api/visuals/uploads tus error:", error)
    }
    if (res.status !== 201) {
      // tus refused or failed: don't leave a row (or a partial file) behind.
      await prisma.visualFile.delete({ where: { id: fileId } }).catch(() => {})
      await removeFootageFile(dir, visualId, fileId).catch(() => {})
    }
    return res
  } catch (error) {
    console.error("POST /api/visuals/uploads error:", error)
    return reply(500, "Couldn't start the upload")
  }
}

async function resume(req: NextRequest, method: "HEAD" | "PATCH") {
  try {
    const pre = await preamble(req)
    if (pre.error) return pre.error
    const { auth, settings } = pre
    const found = await uploadFor(req, auth.actor.personId)
    if (found.error) return found.error
    const { file } = found
    if (isTerminalStatus(file.visual.status)) {
      return reply(409, "This request is finished, so footage can't be added")
    }

    const res = await tusServer(settings).handleWeb(req as unknown as TusRequest)

    // If the last chunk landed but marking it COMPLETE failed, the client's next
    // HEAD sees offset = length and stops: finish the row here instead.
    if (method === "HEAD" && res.status === 200 && file.status === "UPLOADING") {
      const offset = res.headers.get("upload-offset")
      if (offset !== null && offset === res.headers.get("upload-length")) {
        await markUploadComplete(`${file.visualId}/${file.id}`)
      }
    }
    return res
  } catch (error) {
    console.error(`${method} /api/visuals/uploads error:`, error)
    return reply(500, "Upload failed")
  }
}

export async function HEAD(req: NextRequest) {
  return resume(req, "HEAD")
}

export async function PATCH(req: NextRequest) {
  return resume(req, "PATCH")
}

/** tus termination: cancels an unfinished upload. Finished files are deleted through /api/visuals/[id]/files/[fileId]. */
export async function DELETE(req: NextRequest) {
  try {
    const pre = await preamble(req)
    if (pre.error) return pre.error
    const { auth, settings } = pre
    const found = await uploadFor(req, auth.actor.personId)
    if (found.error) return found.error
    const { file } = found
    if (file.status !== "UPLOADING") return reply(409, "This upload has finished; delete the file instead")

    const res = await tusServer(settings).handleWeb(req as unknown as TusRequest)
    if (res.status === 204) {
      await prisma.visualFile.deleteMany({ where: { id: file.id, status: "UPLOADING" } })
    }
    return res
  } catch (error) {
    console.error("DELETE /api/visuals/uploads error:", error)
    return reply(500, "Couldn't cancel the upload")
  }
}

/** tus discovery (Tus-Version, Tus-Extension, Tus-Max-Size). Signed-in, same-origin callers only. */
export async function OPTIONS(req: NextRequest) {
  const auth = await uploadRouteSession(req)
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const settings = await uploadSettings()
  if (!settings.enabled) return reply(503, "Footage uploads aren't available right now")
  return tusServer(settings).handleWeb(req as unknown as TusRequest)
}
