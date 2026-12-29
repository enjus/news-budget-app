// Server side of footage uploads (docs/video-edit-requests.md §5–§7): the folder
// check, the upload routes' own auth, the tus server, and disk figures. The
// rules themselves are pure, in ./visual-uploads and ./visual-requests.
import { constants as fsConstants } from "node:fs"
import fs from "node:fs/promises"
import type { NextRequest } from "next/server"
import { getServerSession, type Session } from "next-auth"
import { getToken } from "next-auth/jwt"
import { Server as TusServer } from "@tus/server"
import { FileStore } from "@tus/file-store"
import { authOptions } from "./auth"
import { prisma } from "./prisma"
import {
  decodeUploadUrlId,
  encodeUploadUrlId,
  footageFilePath,
  footageFolderPath,
  isCuid,
  uploadConfig,
  type UploadConfig,
} from "./visual-uploads"
import type { VisualActor } from "./visual-requests"

// ─── Settings ─────────────────────────────────────────────────────────────────

export interface UploadSettings {
  config: UploadConfig
  /** Configured, and the folder exists, is a folder, and is writable. */
  enabled: boolean
  /** The folder, when enabled. */
  dir: string | null
}

let lastLoggedState: string | null = null

/** Logs a change of upload state once, not on every request. */
function logState(state: string, message: string) {
  if (state === lastLoggedState) return
  lastLoggedState = state
  console.warn(`[visual-uploads] ${message}`)
}

/**
 * The upload settings, checked against the disk on every call. The app never
 * creates VISUAL_UPLOAD_DIR: it lives on the mounted volume, so when the
 * volume isn't mounted the folder is missing and uploads refuse, instead of
 * filling the root disk. Checked per request (a stat and an access call), so
 * an unmount after startup is caught too, before anything is written.
 */
export async function uploadSettings(): Promise<UploadSettings> {
  const config = uploadConfig(process.env)
  if (!config.dir) {
    if (process.env.VISUAL_UPLOAD_DIR?.trim()) {
      logState("bad", "VISUAL_UPLOAD_DIR must be an absolute path; uploads are off")
    }
    return { config, enabled: false, dir: null }
  }
  try {
    const stat = await fs.stat(config.dir)
    if (!stat.isDirectory()) throw new Error("not a folder")
    await fs.access(config.dir, fsConstants.W_OK)
  } catch (error) {
    logState(
      `off:${config.dir}`,
      `VISUAL_UPLOAD_DIR ${config.dir} is missing or not writable (${(error as Error).message}); uploads are off`,
    )
    return { config, enabled: false, dir: null }
  }
  logState(`on:${config.dir}`, `uploads are on, to ${config.dir}`)
  return { config, enabled: true, dir: config.dir }
}

// ─── Auth for routes outside the proxy ───────────────────────────────────────

export interface UploadSession {
  session: Session
  actor: VisualActor
}

/**
 * The session for a route excluded from the auth proxy (the tus route, whose
 * bodies the proxy would truncate, and its config endpoint). Does what
 * src/proxy.ts does, rejecting a token the role refresh marked `revoked`,
 * then reads the session the way every other route does. Null means 401.
 */
export async function uploadRouteSession(req: NextRequest): Promise<UploadSession | null> {
  try {
    const token = await getToken({ req })
    if (!token || token.revoked) return null
  } catch {
    // A malformed Authorization header can make getToken throw: treat it as signed out.
    return null
  }
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return null
  return { session, actor: { role: session.user.appRole, personId: session.user.personId ?? null } }
}

// ─── Disk ─────────────────────────────────────────────────────────────────────

/** Bytes free to this process on the upload volume. */
export async function freeBytes(dir: string): Promise<number> {
  const s = await fs.statfs(dir)
  return Number(s.bavail) * Number(s.bsize)
}

/** A file's size on disk, or 0 when it isn't there (an upload that never got its first byte). */
async function sizeOnDisk(path: string): Promise<number> {
  try {
    return (await fs.stat(path)).size
  } catch {
    return 0
  }
}

/**
 * Bytes still to arrive for every unfinished upload on the volume, so two big
 * uploads starting together can't both count the same free space.
 */
export async function reservedBytes(dir: string): Promise<number> {
  const uploading = await prisma.visualFile.findMany({
    where: { status: "UPLOADING", deletedAt: null },
    select: { id: true, visualId: true, size: true },
  })
  let total = 0
  for (const f of uploading) {
    if (!isCuid(f.visualId) || !isCuid(f.id)) continue
    const received = await sizeOnDisk(footageFilePath(dir, f.visualId, f.id))
    total += Math.max(0, Number(f.size) - received)
  }
  return total
}

/**
 * How far an unfinished upload has got: bytes on disk and when the last one
 * arrived, for the request page's "2.1 of 4 GB" and its stalled-upload notice.
 * Null when nothing is on disk yet.
 */
export async function uploadProgress(dir: string, visualId: string, fileId: string): Promise<{ bytes: number; at: Date } | null> {
  if (!isCuid(visualId) || !isCuid(fileId)) return null
  try {
    const s = await fs.stat(footageFilePath(dir, visualId, fileId))
    return { bytes: s.size, at: s.mtime }
  } catch {
    return null
  }
}

/** Removes one file and the tus store's `.json` sidecar beside it. Missing files are fine. */
export async function removeFootageFile(dir: string, visualId: string, fileId: string): Promise<void> {
  const path = footageFilePath(dir, visualId, fileId)
  await fs.rm(path, { force: true })
  await fs.rm(`${path}.json`, { force: true })
}

/** A request's footage folder path (for the zip and, later, the purge). */
export { footageFolderPath, footageFilePath }

// ─── tus ──────────────────────────────────────────────────────────────────────

/** The tus endpoint's path, with BASE_PATH: what the client posts to and Location headers start with. */
export function tusEndpointPath(): string {
  return `${process.env.BASE_PATH ?? ""}/api/visuals/uploads`
}

/**
 * The file id a POST is about to create, set by the route after it has
 * checked permissions and limits and inserted the VisualFile row. The tus
 * naming function reads it, so the upload's id is `<visualId>/<fileId>`.
 */
export const pendingUploadIds = new WeakMap<Request, string>()

let tus: { server: TusServer; dir: string; maxFileBytes: number } | null = null

/**
 * One tus server per process (rebuilt if the folder or file limit changes).
 * Built only after uploadSettings() found the folder, because FileStore's
 * constructor would otherwise create it.
 */
export function tusServer(settings: UploadSettings): TusServer {
  if (!settings.dir) throw new Error("Uploads are off")
  const { dir } = settings
  const maxFileBytes = settings.config.maxFileBytes
  if (tus && tus.dir === dir && tus.maxFileBytes === maxFileBytes) return tus.server

  const server = new TusServer({
    path: tusEndpointPath(),
    datastore: new FileStore({ directory: dir }),
    maxSize: maxFileBytes,
    // Same-origin only: the browser sends the session cookie with each chunk,
    // and no other origin is given CORS access to that.
    allowedOrigins: () => false,
    // A finished file is deleted through DELETE /api/visuals/[id]/files/[fileId].
    disableTerminationForFinishedUploads: true,
    namingFunction: (req) => {
      const id = pendingUploadIds.get(req as unknown as Request)
      if (!id) throw { status_code: 500, body: "Upload id missing\n" }
      return id
    },
    // The id has a "/", so URLs carry it base64url-encoded (the tus docs' nested-folder pattern).
    generateUrl: (_req, { path, id }) => {
      const [visualId, fileId] = id.split("/")
      return `${path}/${encodeUploadUrlId(visualId, fileId)}`
    },
    getFileIdFromRequest: (_req, lastPath) => {
      const ids = lastPath ? decodeUploadUrlId(lastPath) : null
      return ids ? `${ids.visualId}/${ids.fileId}` : undefined
    },
    onUploadFinish: async (_req, upload) => {
      await markUploadComplete(upload.id)
      return {}
    },
  })
  tus = { server, dir, maxFileBytes }
  return server
}

/** Marks a finished upload COMPLETE. `uploadId` is `<visualId>/<fileId>`. Repeating it is harmless. */
export async function markUploadComplete(uploadId: string): Promise<void> {
  const [visualId, fileId] = uploadId.split("/")
  if (!isCuid(visualId) || !isCuid(fileId)) return
  await prisma.visualFile.updateMany({
    where: { id: fileId, visualId, status: "UPLOADING" },
    data: { status: "COMPLETE", completedAt: new Date() },
  })
}
