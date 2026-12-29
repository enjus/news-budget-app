// Footage uploads on Video edit requests (docs/video-edit-requests.md §5–§8):
// settings, limits, tus metadata, download names and retention dates. Pure
// functions only, with no Node imports, so the client can share the types and
// formatBytes(). Permissions are in ./visual-requests (canActOnVisual).
import { isTerminalStatus } from "./visual-statuses"

// ─── Units ────────────────────────────────────────────────────────────────────

export const MIB = 1024 * 1024
/** The settings say "GB"; they mean GiB, as the volume's tools report it. */
export const GIB = 1024 * MIB
const DAY_MS = 24 * 60 * 60 * 1000

/** "12.4 GB", "850 MB", "12 KB", "0 bytes": for emails, the file list and error messages. Binary units, labeled GB/MB/KB. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 bytes"
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${Math.round(bytes)} bytes`
  const units = ["KB", "MB", "GB", "TB"] as const
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  // One decimal under 100 ("12.4 GB"), whole numbers above ("850 MB"); never "5.0 GB".
  const rounded = value < 100 ? Math.round(value * 10) / 10 : Math.round(value)
  return `${rounded} ${units[unit]}`
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export const UPLOAD_DEFAULTS = {
  maxFileGb: 5,
  maxRequestGb: 20,
  minFreeGb: 10,
  maxFiles: 50,
  chunkMb: 16,
} as const

export interface UploadLimits {
  maxFileBytes: number
  /** Per request, counting files still uploading at their declared size. */
  maxRequestBytes: number
  /** Refuse a new upload if free space, minus reservations and its size, would fall below this. */
  minFreeBytes: number
  maxFiles: number
}

export interface UploadConfig extends UploadLimits {
  /**
   * VISUAL_UPLOAD_DIR: an absolute path, or null when unset or not absolute.
   * Configured isn't enabled: the server must also find the folder existing and
   * writable (it never creates it, so an unmounted volume refuses uploads).
   */
  dir: string | null
  chunkBytes: number
}

type Env = Record<string, string | undefined>

/** A positive number from the env, or the default when unset, blank, zero, negative or not a number. */
function positiveNumber(raw: string | undefined, fallback: number): number {
  const trimmed = (raw ?? "").trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return fallback
  const n = Number(trimmed)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** A positive whole number from the env, or the default. */
function positiveInteger(raw: string | undefined, fallback: number): number {
  const trimmed = (raw ?? "").trim()
  if (!/^\d+$/.test(trimmed)) return fallback
  const n = Number(trimmed)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

/**
 * The upload settings from the runtime env (never NEXT_PUBLIC_, so a restart
 * turns uploads on or off without a rebuild). Bad values fall back to the
 * defaults rather than failing: a typo shouldn't take the app down. Sizes are
 * GiB (MiB for the chunk) and may be fractional, which helps testing limits.
 */
export function uploadConfig(env: Env): UploadConfig {
  const rawDir = (env.VISUAL_UPLOAD_DIR ?? "").trim()
  // Relative paths would resolve against the process's working directory,
  // which is not where anyone meant: treat them as unset.
  const dir = rawDir.startsWith("/") ? rawDir.replace(/\/+$/, "") || null : null
  return {
    dir,
    maxFileBytes: Math.floor(positiveNumber(env.VISUAL_UPLOAD_MAX_FILE_GB, UPLOAD_DEFAULTS.maxFileGb) * GIB),
    maxRequestBytes: Math.floor(positiveNumber(env.VISUAL_UPLOAD_MAX_REQUEST_GB, UPLOAD_DEFAULTS.maxRequestGb) * GIB),
    minFreeBytes: Math.floor(positiveNumber(env.VISUAL_UPLOAD_MIN_FREE_GB, UPLOAD_DEFAULTS.minFreeGb) * GIB),
    maxFiles: positiveInteger(env.VISUAL_UPLOAD_MAX_FILES, UPLOAD_DEFAULTS.maxFiles),
    chunkBytes: Math.floor(positiveNumber(env.VISUAL_UPLOAD_CHUNK_MB, UPLOAD_DEFAULTS.chunkMb) * MIB),
  }
}

/** What GET /api/visuals/uploads/config returns to the client: no paths, no free-space figures. */
export interface PublicUploadConfig {
  enabled: boolean
  maxFileBytes: number
  maxRequestBytes: number
  maxFiles: number
  chunkBytes: number
}

/** The client's view of the settings. `enabled` is the server's verdict (configured, and the folder is there and writable). */
export function publicUploadConfig(config: UploadConfig, enabled: boolean): PublicUploadConfig {
  return {
    enabled: enabled && config.dir !== null,
    maxFileBytes: config.maxFileBytes,
    maxRequestBytes: config.maxRequestBytes,
    maxFiles: config.maxFiles,
    chunkBytes: config.chunkBytes,
  }
}

// ─── Limits ───────────────────────────────────────────────────────────────────

export interface UploadRequestState {
  /** The new file's declared Upload-Length. */
  size: number
  /** Bytes of the request's files not deleted, counting unfinished ones at their declared size. */
  requestBytes: number
  /** The request's files not deleted, finished or not. */
  fileCount: number
  /** Free bytes on the upload volume (fs.statfs). */
  freeBytes: number
  /** Bytes still to arrive for every other unfinished upload on the volume: declared size minus received. */
  reservedBytes: number
  limits: UploadLimits
}

export type UploadRefusal = "empty" | "fileTooLarge" | "requestFull" | "tooManyFiles" | "diskFull"

export type UploadAllowed = { ok: true } | { ok: false; reason: UploadRefusal; error: string }

/**
 * Whether a new upload may start. Every limit is inclusive: a file exactly at
 * the per-file limit, a request landing exactly on its total, or free space
 * landing exactly on the floor is allowed. Checked in this order, so the
 * message names the first limit hit.
 */
export function uploadAllowed(s: UploadRequestState): UploadAllowed {
  const { limits } = s
  if (!Number.isSafeInteger(s.size) || s.size <= 0) {
    return { ok: false, reason: "empty", error: "That file is empty" }
  }
  if (s.size > limits.maxFileBytes) {
    return {
      ok: false,
      reason: "fileTooLarge",
      error: `That file is ${formatBytes(s.size)}. Files can be up to ${formatBytes(limits.maxFileBytes)} each.`,
    }
  }
  if (s.fileCount + 1 > limits.maxFiles) {
    return { ok: false, reason: "tooManyFiles", error: `A request can have up to ${limits.maxFiles} files` }
  }
  if (s.requestBytes + s.size > limits.maxRequestBytes) {
    const left = Math.max(0, limits.maxRequestBytes - s.requestBytes)
    return {
      ok: false,
      reason: "requestFull",
      error: `A request can hold up to ${formatBytes(limits.maxRequestBytes)} of footage, and this one has ${formatBytes(left)} left`,
    }
  }
  if (s.freeBytes - s.reservedBytes - s.size < limits.minFreeBytes) {
    return {
      ok: false,
      reason: "diskFull",
      error: "The footage drive is nearly full, so uploads are paused. Tell the video desk.",
    }
  }
  return { ok: true }
}

// ─── Ids and paths ────────────────────────────────────────────────────────────

/**
 * A Prisma cuid() (v1): "c" plus 24 lowercase letters and digits. Strict on
 * purpose: ids become folder names, and the orphan sweep deletes only folders
 * whose names pass this.
 */
const CUID = /^c[a-z0-9]{24}$/

export function isCuid(value: unknown): value is string {
  return typeof value === "string" && CUID.test(value)
}

/** `<dir>/<visualId>`: a request's footage folder. Throws on an id that isn't a cuid, so no input can climb out of `dir`. */
export function footageFolderPath(dir: string, visualId: string): string {
  if (!isCuid(visualId)) throw new Error("Not a visual id")
  return `${dir.replace(/\/+$/, "")}/${visualId}`
}

/** `<dir>/<visualId>/<fileId>`: one file, built only from database ids, never from its filename. */
export function footageFilePath(dir: string, visualId: string, fileId: string): string {
  if (!isCuid(fileId)) throw new Error("Not a file id")
  return `${footageFolderPath(dir, visualId)}/${fileId}`
}

/** The tus store's id for a file: `<visualId>/<fileId>`, which is also its path under the upload folder. */
export function tusUploadId(visualId: string, fileId: string): string {
  if (!isCuid(visualId) || !isCuid(fileId)) throw new Error("Not a visual or file id")
  return `${visualId}/${fileId}`
}

function base64UrlEncode(ascii: string): string {
  return btoa(ascii).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** The upload id as it appears in a tus URL: base64url, since the id has a "/" (the tus docs' nested-folder pattern). */
export function encodeUploadUrlId(visualId: string, fileId: string): string {
  return base64UrlEncode(tusUploadId(visualId, fileId))
}

/** The reverse of encodeUploadUrlId(), or null for anything that doesn't decode to two cuids. */
export function decodeUploadUrlId(encoded: string): { visualId: string; fileId: string } | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(encoded)) return null
  let decoded: string
  try {
    decoded = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"))
  } catch {
    return null
  }
  const parts = decoded.split("/")
  if (parts.length !== 2 || !isCuid(parts[0]) || !isCuid(parts[1])) return null
  return { visualId: parts[0], fileId: parts[1] }
}

// ─── Filenames ────────────────────────────────────────────────────────────────

export const FILENAME_MAX = 255

/**
 * A file's name as the uploader's browser gave it, made safe to show and to
 * offer as a download name: the last path segment only (either slash),
 * control characters removed, whitespace trimmed, NFC, at most FILENAME_MAX
 * characters (keeping the extension). Blank, "." or ".." becomes "file".
 * Still display-only: paths on disk never use it.
 */
export function sanitizeFilename(input: string | null | undefined): string {
  const base = (input ?? "").normalize("NFC").split(/[/\\]/).pop() ?? ""
  let name = base.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim()
  if (name === "" || /^\.+$/.test(name)) return "file"
  if (name.length > FILENAME_MAX) {
    const { stem, ext } = splitExtension(name)
    const keptExt = ext.length <= 20 ? ext : ""
    name = stem.slice(0, FILENAME_MAX - keptExt.length).trimEnd() + keptExt
  }
  return name
}

/** "clip.mp4" → { stem: "clip", ext: ".mp4" }. A leading dot isn't an extension (".env" has none). */
function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".")
  if (dot <= 0) return { stem: name, ext: "" }
  return { stem: name.slice(0, dot), ext: name.slice(dot) }
}

/** RFC 5987 percent-encoding: encodeURIComponent plus the characters it leaves that the header grammar doesn't allow. */
function rfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/**
 * The Content-Disposition for a footage download: always `attachment` (never
 * inline, so an uploaded .html or .svg can't run on the app's origin), with an
 * ASCII `filename` fallback and the real name in RFC 5987 `filename*`. The
 * fallback swaps quotes, backslashes and non-ASCII characters for "_".
 */
export function contentDisposition(filename: string): string {
  const name = sanitizeFilename(filename)
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_")
  return `attachment; filename="${fallback}"; filename*=UTF-8''${rfc5987(name)}`
}

/**
 * Names for "Download all"'s zip entries, in the files' order: each sanitized
 * (no paths, so nothing can extract outside the folder), and duplicates
 * numbered like a desktop does, "clip.mp4", "clip (2).mp4". Compared
 * case-insensitively, since Macs and Windows would overwrite "Clip.mp4" with
 * "clip.mp4" on extraction, and a numbered name never collides with a real one.
 */
export function zipEntryNames(files: readonly { filename: string }[]): string[] {
  const sanitized = files.map((f) => sanitizeFilename(f.filename))
  const taken = new Set(sanitized.map((n) => n.toLowerCase()))
  const used = new Set<string>()
  return sanitized.map((name) => {
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase())
      return name
    }
    const { stem, ext } = splitExtension(name)
    for (let n = 2; ; n++) {
      const candidate = `${stem} (${n})${ext}`
      const key = candidate.toLowerCase()
      if (!used.has(key) && !taken.has(key)) {
        used.add(key)
        return candidate
      }
    }
  })
}

// ─── tus metadata ─────────────────────────────────────────────────────────────

export interface TusUploadMetadata {
  visualId: string
  filename: string
  /** The browser's MIME type, or null when missing or malformed. Stored, never used when serving. */
  filetype: string | null
}

export type ParsedTusMetadata = { ok: true; value: TusUploadMetadata } | { ok: false; error: string }

const METADATA_MAX = 4096
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i

function decodeBase64Utf8(value: string): string | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) return null
  try {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/**
 * Reads a tus `Upload-Metadata` header: comma-separated `key base64value`
 * pairs (a value may be absent). Needs `visualId` (a cuid) and `filename`;
 * `filetype` is optional. Unknown keys are ignored; a repeated key, bad
 * base64 or invalid UTF-8 is an error. The filename comes back sanitized.
 */
export function parseTusMetadata(header: string | null | undefined): ParsedTusMetadata {
  const raw = (header ?? "").trim()
  if (raw === "") return { ok: false, error: "Upload-Metadata is missing" }
  if (raw.length > METADATA_MAX) return { ok: false, error: "Upload-Metadata is too long" }

  const pairs = new Map<string, string>()
  for (const part of raw.split(",")) {
    const [key, value, ...extra] = part.trim().split(" ")
    if (!key || extra.length > 0) return { ok: false, error: "Upload-Metadata is malformed" }
    if (pairs.has(key)) return { ok: false, error: `Upload-Metadata repeats "${key}"` }
    const decoded = value === undefined ? "" : decodeBase64Utf8(value)
    if (decoded === null) return { ok: false, error: `Upload-Metadata "${key}" isn't valid base64` }
    pairs.set(key, decoded)
  }

  const visualId = pairs.get("visualId") ?? ""
  if (!isCuid(visualId)) return { ok: false, error: "Upload-Metadata needs the request's visualId" }
  const rawName = pairs.get("filename") ?? ""
  if (rawName.trim() === "") return { ok: false, error: "Upload-Metadata needs a filename" }
  const filetype = (pairs.get("filetype") ?? "").trim()
  return {
    ok: true,
    value: { visualId, filename: sanitizeFilename(rawName), filetype: MIME.test(filetype) ? filetype.toLowerCase() : null },
  }
}

// ─── Retention ────────────────────────────────────────────────────────────────

export const FOOTAGE_RETENTION_DAYS = 60
export const FOOTAGE_WARNING_DAYS = 7
export const FOOTAGE_EXTENSION_DAYS = 30
/** An unfinished upload with no progress for this long is removed by the cron. */
export const STALE_UPLOAD_DAYS = 7

const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS)

/** When a closed request's footage goes: 60 days after it was delivered, declined or canceled. */
export function footageDeleteAfter(closedAt: Date): Date {
  return addDays(closedAt, FOOTAGE_RETENTION_DAYS)
}

/**
 * The `footageDeleteAfter` a status change should write, or undefined to leave
 * it alone: set when a request with files (not yet deleted) moves into
 * DELIVERED, DECLINED or CANCELED. Terminal statuses have no way out, so this
 * fires once per request and can't undo a later extension.
 */
export function footageDeleteAfterOnClose(
  statusBefore: string,
  statusAfter: string,
  hasFiles: boolean,
  now: Date,
): Date | undefined {
  const closing = !isTerminalStatus(statusBefore) && isTerminalStatus(statusAfter)
  return closing && hasFiles ? footageDeleteAfter(now) : undefined
}

/** "Keep 30 more days": 30 days past the later of now and the current date. No limit on how often (decision 10). */
export function extendedDeleteAfter(current: Date, now: Date): Date {
  return addDays(current.getTime() > now.getTime() ? current : now, FOOTAGE_EXTENSION_DAYS)
}

export interface FootageRetentionRow {
  footageDeleteAfter: Date | null
  footageWarnedAt: Date | null
  footageDeletedAt: Date | null
}

/** The cron's warning step: due within 7 days, not warned since the date was last set, not already deleted. */
export function footageWarningDue(row: FootageRetentionRow, now: Date): boolean {
  return (
    row.footageDeleteAfter !== null &&
    row.footageWarnedAt === null &&
    row.footageDeletedAt === null &&
    row.footageDeleteAfter.getTime() <= addDays(now, FOOTAGE_WARNING_DAYS).getTime()
  )
}

/** The cron's purge step: the date has come, and the files aren't deleted yet. */
export function footagePurgeDue(row: FootageRetentionRow, now: Date): boolean {
  return (
    row.footageDeleteAfter !== null &&
    row.footageDeletedAt === null &&
    row.footageDeleteAfter.getTime() <= now.getTime()
  )
}

/** footageWarningDue() as a Prisma `where` on Visual, so the query and the rule can't drift. */
export function footageWarningWhere(now: Date) {
  return {
    footageDeleteAfter: { not: null, lte: addDays(now, FOOTAGE_WARNING_DAYS) },
    footageWarnedAt: null,
    footageDeletedAt: null,
  }
}

/** footagePurgeDue() as a Prisma `where` on Visual. */
export function footagePurgeWhere(now: Date) {
  return {
    footageDeleteAfter: { not: null, lte: now },
    footageDeletedAt: null,
  }
}

/**
 * An unfinished upload to remove: still UPLOADING and no bytes for 7 days.
 * `lastProgressAt` is the partial file's mtime (the store writes it with each
 * chunk), or null when there's no file yet, which falls back to `createdAt`.
 */
export function staleUploadDue(
  file: { status: string; createdAt: Date; lastProgressAt: Date | null },
  now: Date,
): boolean {
  if (file.status !== "UPLOADING") return false
  const last = file.lastProgressAt ?? file.createdAt
  return last.getTime() <= addDays(now, -STALE_UPLOAD_DAYS).getTime()
}

/**
 * Folders under VISUAL_UPLOAD_DIR to remove because their request is gone (an
 * admin delete, or a story delete). Only names that are cuids qualify, so a
 * stray folder or the tus store's own files are never touched.
 */
export function orphanFolders(folderNames: readonly string[], existingVisualIds: ReadonlySet<string>): string[] {
  return folderNames.filter((name) => isCuid(name) && !existingVisualIds.has(name))
}

// ─── Downloads ────────────────────────────────────────────────────────────────

export type ByteRange =
  /** Send the whole file (no Range, one we don't serve, or an If-Range that no longer matches). */
  | { kind: "full" }
  /** Send bytes start..end inclusive, as a 206. */
  | { kind: "partial"; start: number; end: number }
  /** 416, with `Content-Range: bytes *\/size`. */
  | { kind: "unsatisfiable" }

/**
 * Reads a download's `Range` header against the file's size, so browsers and
 * download managers can resume a big file. One range only: `bytes=a-b`,
 * `bytes=a-` and the suffix form `bytes=-n`. Multiple ranges, other units and
 * malformed headers are ignored (the whole file, as RFC 9110 allows). `ifRange`
 * is the request's If-Range and `etag` the file's: if they differ, the file
 * may have changed, so the whole file is sent.
 */
export function parseRange(
  header: string | null | undefined,
  size: number,
  { ifRange, etag }: { ifRange?: string | null; etag?: string } = {},
): ByteRange {
  const raw = (header ?? "").trim()
  if (raw === "") return { kind: "full" }
  if (ifRange && ifRange.trim() !== etag) return { kind: "full" }
  const m = /^bytes=(\d*)-(\d*)$/i.exec(raw)
  if (!m || (m[1] === "" && m[2] === "")) return { kind: "full" }
  if (m[1] === "") {
    // Suffix: the last n bytes.
    const n = Number(m[2])
    if (n === 0 || size === 0) return { kind: "unsatisfiable" }
    return { kind: "partial", start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1)
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" }
  if (end < start) return { kind: "full" }
  return { kind: "partial", start, end }
}

/** A finished file's validator for If-Range: its id and size never change once it's complete. */
export function footageEtag(fileId: string, size: number): string {
  return `"${fileId}-${size}"`
}

// ─── Upload UI (stage 7) ──────────────────────────────────────────────────────

/** A file row as the request page and the email senders read it. */
export interface FootageFileState {
  status: string
  size: number | bigint
  deletedAt: Date | string | null
}

/** What the emails say about a request's footage. */
export interface FootageSummary {
  /** Finished files not deleted. */
  files: number
  /** Their total size. */
  bytes: number
  /** Footage is on its way: queued on the filing form, or an upload not yet finished. */
  uploading: boolean
}

/**
 * The emails' footage line (docs/video-edit-requests.md §3), from the
 * request's file rows. `filesQueued` is the filing body's flag: at filing no
 * upload has started yet, so the desk email would otherwise say nothing.
 * Null when there's nothing to say (no files, none coming, or all deleted).
 */
export function footageSummary(files: readonly FootageFileState[], filesQueued = false): FootageSummary | null {
  const live = files.filter((f) => !f.deletedAt)
  const done = live.filter((f) => f.status === "COMPLETE")
  const uploading = filesQueued || live.some((f) => f.status === "UPLOADING")
  if (done.length === 0 && !uploading) return null
  return { files: done.length, bytes: done.reduce((sum, f) => sum + Number(f.size), 0), uploading }
}

/** "Uploaded footage: 3 files, 12.4 GB", or "Footage: being uploaded to the request page". Null for nothing. */
export function footageLine(summary: FootageSummary | null | undefined): { label: string; text: string } | null {
  if (!summary) return null
  if (summary.files > 0) {
    return {
      label: "Uploaded footage",
      text: `${summary.files} ${summary.files === 1 ? "file" : "files"}, ${formatBytes(summary.bytes)}`,
    }
  }
  return summary.uploading ? { label: "Footage", text: "being uploaded to the request page" } : null
}

/** A file the person picked, before it's uploaded. */
export interface PickedFile {
  name: string
  size: number
}

export type PickedFileCheck = { ok: true } | { ok: false; error: string }

/**
 * Checks picked files against the limits before any upload starts, so a
 * 6 GB file is refused at once instead of after a round trip. Files are
 * counted in order, each accepted one using up room for the next. `existing`
 * is the request's files not deleted (none on the filing form). The server
 * checks again, plus free space, which only it knows.
 */
export function checkPickedFiles(
  picked: readonly PickedFile[],
  existing: { count: number; bytes: number },
  limits: Pick<UploadLimits, "maxFileBytes" | "maxRequestBytes" | "maxFiles">,
): PickedFileCheck[] {
  let count = existing.count
  let bytes = existing.bytes
  return picked.map((file) => {
    const allowed = uploadAllowed({
      size: file.size,
      requestBytes: bytes,
      fileCount: count,
      freeBytes: Number.POSITIVE_INFINITY,
      reservedBytes: 0,
      limits: { ...limits, minFreeBytes: 0 },
    })
    if (!allowed.ok) return { ok: false, error: allowed.error }
    count += 1
    bytes += file.size
    return { ok: true }
  })
}

/**
 * The key tus-js-client stores an upload's URL under in localStorage, so
 * re-adding the same file resumes it. Includes the request: the same clip
 * added to a second request must start a new upload there, not continue the
 * first request's.
 */
export function uploadFingerprint(visualId: string, file: { name: string; size: number; type?: string; lastModified?: number }): string {
  return ["footage", visualId, file.name, file.type ?? "", file.size, file.lastModified ?? 0].join("-")
}

/** The tus route's message when the request has closed, which a retry can't fix. */
export const UPLOAD_FINISHED_MESSAGE = "This request is finished, so footage can't be added"

/**
 * Whether tus-js-client should retry after a failed request. Status 0 is a
 * dropped connection (or App Proxy redirecting an expired sign-in, which the
 * browser reports the same way): retried, even while the browser thinks it's
 * offline, since the retry delays outlast a short drop. Server errors and rate
 * limits are retried; 503 (uploads off) and 507 (drive full) aren't, nor any
 * other 4xx. A 409 on a PATCH is an offset mismatch, which tus fixes by asking
 * for the offset again, unless it's the route's "request is finished".
 */
export function shouldRetryUpload(r: { status: number; method: string; body: string }): boolean {
  const { status } = r
  if (status === 0) return true
  if (status === 409) return r.method.toUpperCase() === "PATCH" && !r.body.startsWith(UPLOAD_FINISHED_MESSAGE)
  if (status === 423 || status === 429) return true
  if (status === 503 || status === 507) return false
  return status >= 500
}

/** Waits between retries, in ms: quick at first, then up to a minute, about five minutes in all. */
export const UPLOAD_RETRY_DELAYS = [0, 1_000, 3_000, 5_000, 10_000, 20_000, 30_000, 60_000, 60_000, 60_000, 60_000]

/**
 * What to tell the person when an upload stops for good. The tus route
 * answers in plain sentences, so a 4xx/5xx body is shown as is.
 */
export function uploadErrorMessage(r: { status: number; body: string } | null): string {
  if (!r || r.status === 0) {
    return "The upload stopped: the connection dropped, or your sign-in expired. Reload the page, then add the same file to pick up where it left off."
  }
  if (r.status === 401) return "You've been signed out. Reload the page and sign in, then add the same file to resume."
  const body = r.body.trim()
  if (body && body.length <= 300 && !body.startsWith("<")) return body
  return `The upload failed (error ${r.status}). Add the same file to try again.`
}

/** Smooths an upload's speed: the new sample's weight grows with its length, so a burst of quick events doesn't jump it about. */
export function nextSpeed(previous: number | null, bytes: number, ms: number): number | null {
  if (ms <= 0 || bytes < 0) return previous
  const sample = (bytes * 1000) / ms
  if (previous === null) return sample
  const weight = Math.min(1, ms / 5_000)
  return previous + (sample - previous) * weight
}

/** "12.4 MB/s". */
export function formatSpeed(bytesPerSecond: number | null): string | null {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return null
  return `${formatBytes(bytesPerSecond)}/s`
}

/** "about 3 min left", "less than a minute left", "about 1 hr 20 min left". Null when there's no speed yet. */
export function formatTimeLeft(bytesLeft: number, bytesPerSecond: number | null): string | null {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return null
  const seconds = bytesLeft / bytesPerSecond
  if (seconds < 60) return "less than a minute left"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `about ${minutes} min left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `about ${hours} hr${rest ? ` ${rest} min` : ""} left`
}

/** How long an unfinished upload must sit still before the page calls it stopped rather than still going in another tab. */
export const UPLOAD_IDLE_MS = 2 * 60_000

/**
 * The viewer's own unfinished uploads that aren't running in this tab and
 * haven't moved for UPLOAD_IDLE_MS: the ones "Add the same files here to
 * resume" is about. Someone else's can't be resumed by the viewer (only the
 * uploader may continue an upload), so they never count.
 */
export function stalledOwnUploads<
  F extends { id: string; status: string; deletedAt: string | Date | null; uploadedById: string | null; createdAt: string | Date; lastProgressAt: string | Date | null },
>(files: readonly F[], viewerPersonId: string | null, activeFileIds: ReadonlySet<string>, now: Date): F[] {
  if (viewerPersonId === null) return []
  return files.filter((f) => {
    if (f.status !== "UPLOADING" || f.deletedAt || f.uploadedById !== viewerPersonId) return false
    if (activeFileIds.has(f.id)) return false
    const last = new Date(f.lastProgressAt ?? f.createdAt).getTime()
    return now.getTime() - last >= UPLOAD_IDLE_MS
  })
}

// ─── Retention on the page and in the warning (stage 8) ──────────────────────

/** "Feb 21, 2027": a footage date (a genuine instant) as the newsroom's calendar date. */
export function footageDateLabel(date: Date | string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(typeof date === "string" ? new Date(date) : date)
}

/** Whole days from now until `date`, rounded up; 0 once it has passed. */
export function daysUntil(date: Date, now: Date): number {
  return Math.max(0, Math.ceil((date.getTime() - now.getTime()) / DAY_MS))
}

/** What the request page says about keeping its footage. */
export type FootageRetentionNotice =
  | { kind: "none" }
  /** Open request: "kept for 60 days after this request is delivered, declined or canceled". */
  | { kind: "policy" }
  /** Closed, with a date: "will be deleted on Feb 21, 2027". */
  | { kind: "scheduled"; date: string }
  /** Purged: "was deleted on Feb 21, 2027". */
  | { kind: "deleted"; date: string }

/**
 * The retention line in the Footage section (docs/video-edit-requests.md §8).
 * `hasFiles` is whether the request has files not deleted; an open request
 * with none says nothing (the upload hint covers it).
 */
export function footageRetentionNotice(r: {
  status: string
  footageDeleteAfter: Date | string | null
  footageDeletedAt: Date | string | null
  hasFiles: boolean
}): FootageRetentionNotice {
  if (r.footageDeletedAt) return { kind: "deleted", date: footageDateLabel(r.footageDeletedAt) }
  if (isTerminalStatus(r.status)) {
    return r.footageDeleteAfter ? { kind: "scheduled", date: footageDateLabel(r.footageDeleteAfter) } : { kind: "none" }
  }
  return r.hasFiles ? { kind: "policy" } : { kind: "none" }
}
