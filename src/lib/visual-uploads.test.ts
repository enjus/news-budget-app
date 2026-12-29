import { describe, it, expect } from "vitest"
import {
  GIB,
  MIB,
  FOOTAGE_RETENTION_DAYS,
  FOOTAGE_WARNING_DAYS,
  FOOTAGE_EXTENSION_DAYS,
  STALE_UPLOAD_DAYS,
  FILENAME_MAX,
  formatBytes,
  uploadConfig,
  publicUploadConfig,
  uploadAllowed,
  type UploadLimits,
  type UploadRequestState,
  isCuid,
  footageFolderPath,
  footageFilePath,
  tusUploadId,
  encodeUploadUrlId,
  decodeUploadUrlId,
  sanitizeFilename,
  contentDisposition,
  zipEntryNames,
  parseTusMetadata,
  footageDeleteAfter,
  footageDeleteAfterOnClose,
  extendedDeleteAfter,
  footageWarningDue,
  footagePurgeDue,
  footageWarningWhere,
  footagePurgeWhere,
  staleUploadDue,
  orphanFolders,
  type FootageRetentionRow,
  parseRange,
  footageEtag,
  footageSummary,
  footageLine,
  checkPickedFiles,
  uploadFingerprint,
  shouldRetryUpload,
  UPLOAD_FINISHED_MESSAGE,
  uploadErrorMessage,
  nextSpeed,
  formatSpeed,
  formatTimeLeft,
  stalledOwnUploads,
  UPLOAD_IDLE_MS,
  footageDateLabel,
  daysUntil,
  footageRetentionNotice,
} from "./visual-uploads"

// Real Prisma cuid()s, from the local database.
const VISUAL = "cmwlfsiyj000166kdfdc8207y"
const FILE = "cmvu1hnto0003lflg1245lsmk"
const DAY = 24 * 60 * 60 * 1000

describe("formatBytes", () => {
  it("formats sizes for people", () => {
    expect(formatBytes(0)).toBe("0 bytes")
    expect(formatBytes(1)).toBe("1 byte")
    expect(formatBytes(512)).toBe("512 bytes")
    expect(formatBytes(12 * 1024)).toBe("12 KB")
    expect(formatBytes(850 * MIB)).toBe("850 MB")
    expect(formatBytes(5 * GIB)).toBe("5 GB")
    expect(formatBytes(12.4 * GIB)).toBe("12.4 GB")
    expect(formatBytes(123.4 * GIB)).toBe("123 GB")
    expect(formatBytes(1.04 * GIB)).toBe("1 GB")
    expect(formatBytes(2.45 * GIB)).toBe("2.5 GB")
    expect(formatBytes(2048 * GIB)).toBe("2 TB")
  })

  it("treats junk as nothing", () => {
    expect(formatBytes(-5)).toBe("0 bytes")
    expect(formatBytes(NaN)).toBe("0 bytes")
  })
})

describe("uploadConfig", () => {
  it("defaults: off, 5 GB a file, 20 GB a request, 10 GB free floor, 50 files, 16 MiB chunks", () => {
    expect(uploadConfig({})).toEqual({
      dir: null,
      maxFileBytes: 5 * GIB,
      maxRequestBytes: 20 * GIB,
      minFreeBytes: 10 * GIB,
      maxFiles: 50,
      chunkBytes: 16 * MIB,
    })
  })

  it("reads overrides, fractional sizes included", () => {
    const c = uploadConfig({
      VISUAL_UPLOAD_DIR: " /srv/newsbudget/uploads/ ",
      VISUAL_UPLOAD_MAX_FILE_GB: "0.5",
      VISUAL_UPLOAD_MAX_REQUEST_GB: "40",
      VISUAL_UPLOAD_MIN_FREE_GB: "2",
      VISUAL_UPLOAD_MAX_FILES: "10",
      VISUAL_UPLOAD_CHUNK_MB: "8",
    })
    expect(c).toEqual({
      dir: "/srv/newsbudget/uploads",
      maxFileBytes: GIB / 2,
      maxRequestBytes: 40 * GIB,
      minFreeBytes: 2 * GIB,
      maxFiles: 10,
      chunkBytes: 8 * MIB,
    })
  })

  it("ignores bad values, falling back to the defaults", () => {
    for (const bad of ["", "  ", "abc", "-5", "0", "1e3", "5GB", "Infinity", "NaN"]) {
      const c = uploadConfig({
        VISUAL_UPLOAD_MAX_FILE_GB: bad,
        VISUAL_UPLOAD_MAX_REQUEST_GB: bad,
        VISUAL_UPLOAD_MIN_FREE_GB: bad,
        VISUAL_UPLOAD_MAX_FILES: bad,
        VISUAL_UPLOAD_CHUNK_MB: bad,
      })
      expect(c, JSON.stringify(bad)).toEqual(uploadConfig({}))
    }
    // A file count must be whole.
    expect(uploadConfig({ VISUAL_UPLOAD_MAX_FILES: "2.5" }).maxFiles).toBe(50)
  })

  it("treats a relative or root-only folder as unset", () => {
    expect(uploadConfig({ VISUAL_UPLOAD_DIR: "uploads" }).dir).toBeNull()
    expect(uploadConfig({ VISUAL_UPLOAD_DIR: "./uploads" }).dir).toBeNull()
    expect(uploadConfig({ VISUAL_UPLOAD_DIR: "/" }).dir).toBeNull()
    expect(uploadConfig({ VISUAL_UPLOAD_DIR: "   " }).dir).toBeNull()
  })
})

describe("publicUploadConfig", () => {
  const configured = uploadConfig({ VISUAL_UPLOAD_DIR: "/srv/newsbudget/uploads" })

  it("gives the client limits and the server's verdict, never the folder", () => {
    const pub = publicUploadConfig(configured, true)
    expect(pub).toEqual({ enabled: true, maxFileBytes: 5 * GIB, maxRequestBytes: 20 * GIB, maxFiles: 50, chunkBytes: 16 * MIB })
    expect(JSON.stringify(pub)).not.toContain("/srv")
  })

  it("is off when the folder check failed, or no folder is configured", () => {
    expect(publicUploadConfig(configured, false).enabled).toBe(false)
    expect(publicUploadConfig(uploadConfig({}), true).enabled).toBe(false)
  })
})

describe("uploadAllowed", () => {
  const limits: UploadLimits = { maxFileBytes: 5 * GIB, maxRequestBytes: 20 * GIB, minFreeBytes: 10 * GIB, maxFiles: 50 }
  const base: UploadRequestState = { size: GIB, requestBytes: 0, fileCount: 0, freeBytes: 60 * GIB, reservedBytes: 0, limits }
  const check = (over: Partial<UploadRequestState>) => uploadAllowed({ ...base, ...over })
  const reason = (over: Partial<UploadRequestState>) => {
    const r = check(over)
    return r.ok ? "ok" : r.reason
  }

  it("allows an ordinary upload", () => {
    expect(check({})).toEqual({ ok: true })
  })

  it("refuses an empty or nonsense size", () => {
    for (const size of [0, -1, 1.5, NaN]) expect(reason({ size }), String(size)).toBe("empty")
  })

  it("allows a file exactly at the per-file limit, not a byte over", () => {
    expect(reason({ size: 5 * GIB })).toBe("ok")
    expect(reason({ size: 5 * GIB + 1 })).toBe("fileTooLarge")
    const r = check({ size: 6 * GIB })
    expect(r.ok === false && r.error).toBe("That file is 6 GB. Files can be up to 5 GB each.")
  })

  it("allows the 50th file, not the 51st", () => {
    expect(reason({ fileCount: 49 })).toBe("ok")
    expect(reason({ fileCount: 50 })).toBe("tooManyFiles")
  })

  it("allows a request to land exactly on its total, counting unfinished files at their declared size", () => {
    expect(reason({ requestBytes: 19 * GIB, size: GIB })).toBe("ok")
    expect(reason({ requestBytes: 19 * GIB, size: GIB + 1 })).toBe("requestFull")
    const r = check({ requestBytes: 18 * GIB, size: 3 * GIB })
    expect(r.ok === false && r.error).toBe("A request can hold up to 20 GB of footage, and this one has 2 GB left")
  })

  it("keeps the free-space floor, counting other uploads' unfinished bytes as taken", () => {
    // 60 free − 0 reserved − 1 = 59 ≥ 10
    expect(reason({ freeBytes: 11 * GIB, size: GIB })).toBe("ok") // lands exactly on the floor
    expect(reason({ freeBytes: 11 * GIB, size: GIB + 1 })).toBe("diskFull")
    expect(reason({ freeBytes: 20 * GIB, reservedBytes: 9 * GIB, size: GIB })).toBe("ok")
    expect(reason({ freeBytes: 20 * GIB, reservedBytes: 9 * GIB + 1, size: GIB })).toBe("diskFull")
  })

  it("names the first limit hit", () => {
    expect(reason({ size: 6 * GIB, fileCount: 50, freeBytes: 0 })).toBe("fileTooLarge")
    expect(reason({ fileCount: 50, requestBytes: 20 * GIB })).toBe("tooManyFiles")
    expect(reason({ requestBytes: 20 * GIB, freeBytes: 0 })).toBe("requestFull")
  })
})

describe("ids and paths", () => {
  it("recognizes Prisma cuids only", () => {
    expect(isCuid(VISUAL)).toBe(true)
    for (const bad of ["", "..", "lost+found", VISUAL.toUpperCase(), VISUAL + "x", VISUAL.slice(0, -1), "x" + VISUAL.slice(1), `${VISUAL}.json`, 42, null]) {
      expect(isCuid(bad), String(bad)).toBe(false)
    }
  })

  it("builds paths from ids only, and refuses anything else", () => {
    expect(footageFolderPath("/srv/uploads/", VISUAL)).toBe(`/srv/uploads/${VISUAL}`)
    expect(footageFilePath("/srv/uploads", VISUAL, FILE)).toBe(`/srv/uploads/${VISUAL}/${FILE}`)
    expect(() => footageFolderPath("/srv/uploads", "../etc")).toThrow()
    expect(() => footageFilePath("/srv/uploads", VISUAL, "../../passwd")).toThrow()
    expect(() => footageFilePath("/srv/uploads", VISUAL, "clip.mp4")).toThrow()
  })

  it("round-trips the tus upload id through its URL form", () => {
    expect(tusUploadId(VISUAL, FILE)).toBe(`${VISUAL}/${FILE}`)
    const encoded = encodeUploadUrlId(VISUAL, FILE)
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeUploadUrlId(encoded)).toEqual({ visualId: VISUAL, fileId: FILE })
  })

  it("decodes nothing that isn't two cuids", () => {
    const enc = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    for (const bad of [enc(`${VISUAL}/../x`), enc(VISUAL), enc(`${VISUAL}/${FILE}/x`), enc(`../${FILE}`), "not base64!", "", "a".repeat(200)]) {
      expect(decodeUploadUrlId(bad), bad).toBeNull()
    }
  })
})

describe("sanitizeFilename", () => {
  it("keeps the last path segment, either slash", () => {
    expect(sanitizeFilename("C:\\Users\\me\\Desktop\\clip.MOV")).toBe("clip.MOV")
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd")
    expect(sanitizeFilename("folder/")).toBe("file")
  })

  it("drops control characters and trims", () => {
    expect(sanitizeFilename("  clip\u0000\n.mp4  ")).toBe("clip.mp4")
  })

  it("never returns blank, '.' or '..'", () => {
    for (const bad of ["", "   ", ".", "..", "...", null, undefined]) expect(sanitizeFilename(bad), String(bad)).toBe("file")
    expect(sanitizeFilename(".env")).toBe(".env")
  })

  it("keeps non-ASCII names, normalized to NFC", () => {
    expect(sanitizeFilename("cafe\u0301 été.mov")).toBe("café été.mov")
  })

  it("caps the length, keeping the extension", () => {
    const long = sanitizeFilename("a".repeat(400) + ".braw")
    expect(long).toHaveLength(FILENAME_MAX)
    expect(long.endsWith(".braw")).toBe(true)
  })
})

describe("contentDisposition", () => {
  it("is always an attachment, with an ASCII fallback and an RFC 5987 name", () => {
    expect(contentDisposition("clip.mp4")).toBe(`attachment; filename="clip.mp4"; filename*=UTF-8''clip.mp4`)
  })

  it("keeps quotes and backslashes out of the quoted fallback", () => {
    const h = contentDisposition('my "best" clip.mp4')
    expect(h).toContain(`filename="my _best_ clip.mp4"`)
    expect(h).toContain(`filename*=UTF-8''my%20%22best%22%20clip.mp4`)
  })

  it("encodes non-ASCII names, and the characters RFC 5987 reserves", () => {
    const h = contentDisposition("Café (final)'s*.mov")
    expect(h).toContain(`filename="Caf_ (final)'s*.mov"`)
    expect(h).toContain(`filename*=UTF-8''Caf%C3%A9%20%28final%29%27s%2A.mov`)
  })

  it("strips path separators and line breaks, so a name can't split the header", () => {
    const h = contentDisposition("..\\..\\evil\r\nSet-Cookie: x.html")
    expect(h).not.toMatch(/[\r\n]/)
    expect(h).toContain(`filename="evilSet-Cookie: x.html"`)
  })
})

describe("zipEntryNames", () => {
  const names = (...filenames: string[]) => zipEntryNames(filenames.map((filename) => ({ filename })))

  it("numbers duplicates like a desktop does", () => {
    expect(names("clip.mp4", "clip.mp4", "clip.mp4", "b-roll.mov")).toEqual(["clip.mp4", "clip (2).mp4", "clip (3).mp4", "b-roll.mov"])
  })

  it("treats names differing only in case as duplicates", () => {
    expect(names("Clip.MP4", "clip.mp4")).toEqual(["Clip.MP4", "clip (2).mp4"])
  })

  it("never collides with a real file that already has the numbered name", () => {
    expect(names("clip.mp4", "clip.mp4", "clip (2).mp4")).toEqual(["clip.mp4", "clip (3).mp4", "clip (2).mp4"])
  })

  it("strips paths, so nothing extracts outside the folder", () => {
    expect(names("../../evil.sh", "a/b/clip.mp4", "..")).toEqual(["evil.sh", "clip.mp4", "file"])
  })

  it("numbers names with no extension, or a leading dot, before the end", () => {
    expect(names("README", "README", ".env", ".env")).toEqual(["README", "README (2)", ".env", ".env (2)"])
  })

  it("handles an empty list", () => {
    expect(names()).toEqual([])
  })
})

describe("parseTusMetadata", () => {
  const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))
  const header = (pairs: Record<string, string | null>) =>
    Object.entries(pairs)
      .map(([k, v]) => (v === null ? k : `${k} ${b64(v)}`))
      .join(",")

  it("reads visualId, filename and filetype", () => {
    expect(parseTusMetadata(header({ visualId: VISUAL, filename: "clip.MOV", filetype: "video/QuickTime" }))).toEqual({
      ok: true,
      value: { visualId: VISUAL, filename: "clip.MOV", filetype: "video/quicktime" },
    })
  })

  it("decodes UTF-8 filenames, and sanitizes them", () => {
    const r = parseTusMetadata(header({ visualId: VISUAL, filename: "../Été/café.mp4" }))
    expect(r.ok && r.value.filename).toBe("café.mp4")
  })

  it("treats a missing or malformed filetype as unknown", () => {
    for (const filetype of [null, "", "not a type", "video/mp4; charset=x", "<script>"]) {
      const pairs: Record<string, string | null> = { visualId: VISUAL, filename: "a.mp4" }
      if (filetype !== null) pairs.filetype = filetype
      const r = parseTusMetadata(header(pairs))
      expect(r.ok && r.value.filetype, String(filetype)).toBeNull()
    }
  })

  it("ignores unknown keys and tolerates spaces around pairs", () => {
    const r = parseTusMetadata(` visualId ${b64(VISUAL)} , filename ${b64("a.mp4")}, extra ${b64("x")}, flag`)
    expect(r.ok).toBe(true)
  })

  it("requires a visualId that's a cuid, and a filename", () => {
    expect(parseTusMetadata(header({ filename: "a.mp4" })).ok).toBe(false)
    expect(parseTusMetadata(header({ visualId: "../x", filename: "a.mp4" })).ok).toBe(false)
    expect(parseTusMetadata(header({ visualId: VISUAL })).ok).toBe(false)
    expect(parseTusMetadata(header({ visualId: VISUAL, filename: "   " })).ok).toBe(false)
    expect(parseTusMetadata(header({ visualId: VISUAL, filename: null }))).toEqual({ ok: false, error: "Upload-Metadata needs a filename" })
  })

  it("refuses missing, oversized, malformed, repeated or badly encoded metadata", () => {
    expect(parseTusMetadata(null)).toEqual({ ok: false, error: "Upload-Metadata is missing" })
    expect(parseTusMetadata("   ").ok).toBe(false)
    expect(parseTusMetadata("filename " + "A".repeat(5000)).ok).toBe(false)
    expect(parseTusMetadata(`visualId ${b64(VISUAL)} extra`).ok).toBe(false)
    expect(parseTusMetadata(`${header({ visualId: VISUAL, filename: "a" })},filename ${b64("b")}`)).toEqual({
      ok: false,
      error: 'Upload-Metadata repeats "filename"',
    })
    expect(parseTusMetadata(`visualId ${b64(VISUAL)},filename !!!`).ok).toBe(false)
    // Valid base64 of bytes that aren't UTF-8.
    expect(parseTusMetadata(`visualId ${b64(VISUAL)},filename ${btoa("\xff\xfe")}`).ok).toBe(false)
  })
})

describe("retention dates", () => {
  const closedAt = new Date("2027-01-10T18:30:00Z")

  it("deletes 60 days after close", () => {
    expect(FOOTAGE_RETENTION_DAYS).toBe(60)
    expect(footageDeleteAfter(closedAt).toISOString()).toBe("2027-03-11T18:30:00.000Z")
  })

  it("sets the date only on the change into a finished status, with files", () => {
    for (const to of ["DELIVERED", "DECLINED", "CANCELED"]) {
      expect(footageDeleteAfterOnClose("IN_PROGRESS", to, true, closedAt)?.getTime(), to).toBe(closedAt.getTime() + 60 * DAY)
    }
    expect(footageDeleteAfterOnClose("REQUESTED", "CANCELED", true, closedAt)).toBeDefined()
    expect(footageDeleteAfterOnClose("IN_PROGRESS", "DELIVERED", false, closedAt)).toBeUndefined()
    expect(footageDeleteAfterOnClose("ASSIGNED", "IN_PROGRESS", true, closedAt)).toBeUndefined()
    expect(footageDeleteAfterOnClose("DELIVERED", "DELIVERED", true, closedAt)).toBeUndefined()
  })

  it("extends 30 days from the current date when it's still ahead", () => {
    const now = new Date("2027-03-05T12:00:00Z")
    const current = new Date("2027-03-11T18:30:00Z")
    expect(FOOTAGE_EXTENSION_DAYS).toBe(30)
    expect(extendedDeleteAfter(current, now).toISOString()).toBe("2027-04-10T18:30:00.000Z")
  })

  it("extends 30 days from now when the current date has passed (the cron hasn't purged yet)", () => {
    const now = new Date("2027-03-12T09:00:00Z")
    const current = new Date("2027-03-11T18:30:00Z")
    expect(extendedDeleteAfter(current, now).toISOString()).toBe("2027-04-11T09:00:00.000Z")
  })

  it("can extend again and again (decision 10)", () => {
    const now = new Date("2027-03-05T12:00:00Z")
    let d = new Date("2027-03-11T18:30:00Z")
    for (let i = 0; i < 3; i++) d = extendedDeleteAfter(d, now)
    expect(d.getTime()).toBe(new Date("2027-03-11T18:30:00Z").getTime() + 90 * DAY)
  })
})

describe("warning and purge selection", () => {
  const now = new Date("2027-03-04T10:00:00Z")
  const row = (over: Partial<FootageRetentionRow>): FootageRetentionRow => ({
    footageDeleteAfter: null,
    footageWarnedAt: null,
    footageDeletedAt: null,
    ...over,
  })
  const at = (days: number, ms = 0) => new Date(now.getTime() + days * DAY + ms)

  it("warns 7 days ahead, at the boundary inclusive", () => {
    expect(FOOTAGE_WARNING_DAYS).toBe(7)
    expect(footageWarningDue(row({ footageDeleteAfter: at(7) }), now)).toBe(true)
    expect(footageWarningDue(row({ footageDeleteAfter: at(7, 1) }), now)).toBe(false)
    expect(footageWarningDue(row({ footageDeleteAfter: at(1) }), now)).toBe(true)
  })

  it("warns once per date: an already warned, already deleted or undated row is skipped", () => {
    expect(footageWarningDue(row({ footageDeleteAfter: at(3), footageWarnedAt: at(-4) }), now)).toBe(false)
    expect(footageWarningDue(row({ footageDeleteAfter: at(3), footageDeletedAt: at(-1) }), now)).toBe(false)
    expect(footageWarningDue(row({}), now)).toBe(false)
  })

  it("purges once the date arrives, at the boundary inclusive", () => {
    expect(footagePurgeDue(row({ footageDeleteAfter: now }), now)).toBe(true)
    expect(footagePurgeDue(row({ footageDeleteAfter: at(0, 1) }), now)).toBe(false)
    expect(footagePurgeDue(row({ footageDeleteAfter: at(-10), footageWarnedAt: at(-17) }), now)).toBe(true)
  })

  it("never purges twice, or an undated row", () => {
    expect(footagePurgeDue(row({ footageDeleteAfter: at(-1), footageDeletedAt: at(-1) }), now)).toBe(false)
    expect(footagePurgeDue(row({}), now)).toBe(false)
  })

  it("an extension clears the warning, so the next warning is 7 days before the new date", () => {
    const extended = row({ footageDeleteAfter: extendedDeleteAfter(at(2), now), footageWarnedAt: null })
    expect(footageWarningDue(extended, now)).toBe(false)
    expect(footageWarningDue(extended, at(25))).toBe(true)
  })

  it("the Prisma wheres say the same thing as the predicates", () => {
    expect(footageWarningWhere(now)).toEqual({
      footageDeleteAfter: { not: null, lte: at(7) },
      footageWarnedAt: null,
      footageDeletedAt: null,
    })
    expect(footagePurgeWhere(now)).toEqual({ footageDeleteAfter: { not: null, lte: now }, footageDeletedAt: null })
  })
})

describe("staleUploadDue", () => {
  const now = new Date("2027-03-04T10:00:00Z")
  const ago = (days: number, ms = 0) => new Date(now.getTime() - days * DAY - ms)

  it("removes unfinished uploads with no progress for 7 days, at the boundary inclusive", () => {
    expect(STALE_UPLOAD_DAYS).toBe(7)
    expect(staleUploadDue({ status: "UPLOADING", createdAt: ago(30), lastProgressAt: ago(7) }, now)).toBe(true)
    expect(staleUploadDue({ status: "UPLOADING", createdAt: ago(30), lastProgressAt: ago(7, -1) }, now)).toBe(false)
  })

  it("goes by the last progress, not when it started", () => {
    expect(staleUploadDue({ status: "UPLOADING", createdAt: ago(30), lastProgressAt: ago(1) }, now)).toBe(false)
  })

  it("falls back to createdAt when no bytes ever arrived", () => {
    expect(staleUploadDue({ status: "UPLOADING", createdAt: ago(8), lastProgressAt: null }, now)).toBe(true)
    expect(staleUploadDue({ status: "UPLOADING", createdAt: ago(2), lastProgressAt: null }, now)).toBe(false)
  })

  it("never touches a finished file", () => {
    expect(staleUploadDue({ status: "COMPLETE", createdAt: ago(90), lastProgressAt: ago(90) }, now)).toBe(false)
  })
})

describe("orphanFolders", () => {
  it("picks cuid-named folders whose request is gone", () => {
    const other = "cmvu1hnto0004lflg1245zzzz"
    expect(orphanFolders([VISUAL, other], new Set([VISUAL]))).toEqual([other])
  })

  it("never picks anything that isn't a cuid", () => {
    const names = ["lost+found", ".tmp", "..", "README", `${VISUAL}.json`, VISUAL.toUpperCase(), "cabc"]
    expect(orphanFolders(names, new Set())).toEqual([])
  })

  it("keeps folders whose request exists", () => {
    expect(orphanFolders([VISUAL], new Set([VISUAL]))).toEqual([])
    expect(orphanFolders([], new Set([VISUAL]))).toEqual([])
  })
})

describe("parseRange", () => {
  const size = 1000

  it("sends the whole file with no Range", () => {
    expect(parseRange(null, size)).toEqual({ kind: "full" })
    expect(parseRange("", size)).toEqual({ kind: "full" })
  })

  it("reads a closed, an open and a suffix range", () => {
    expect(parseRange("bytes=0-499", size)).toEqual({ kind: "partial", start: 0, end: 499 })
    expect(parseRange("bytes=500-", size)).toEqual({ kind: "partial", start: 500, end: 999 })
    expect(parseRange("bytes=-200", size)).toEqual({ kind: "partial", start: 800, end: 999 })
  })

  it("clamps an end past the file, and a suffix longer than it", () => {
    expect(parseRange("bytes=900-5000", size)).toEqual({ kind: "partial", start: 900, end: 999 })
    expect(parseRange("bytes=-5000", size)).toEqual({ kind: "partial", start: 0, end: 999 })
  })

  it("refuses a start at or past the end, and an empty suffix", () => {
    expect(parseRange("bytes=1000-", size)).toEqual({ kind: "unsatisfiable" })
    expect(parseRange("bytes=-0", size)).toEqual({ kind: "unsatisfiable" })
  })

  it("ignores what it doesn't serve: several ranges, other units, junk, backwards ranges", () => {
    for (const h of ["bytes=0-1,5-6", "items=0-5", "bytes=abc", "bytes=-", "bytes=500-100", "0-100"]) {
      expect(parseRange(h, size), h).toEqual({ kind: "full" })
    }
  })

  it("handles files past 4 GB", () => {
    const big = 6 * GIB
    expect(parseRange(`bytes=${5 * GIB}-`, big)).toEqual({ kind: "partial", start: 5 * GIB, end: big - 1 })
  })

  it("honors If-Range only when it matches the file's ETag", () => {
    const etag = footageEtag(FILE, size)
    expect(etag).toBe(`"${FILE}-1000"`)
    expect(parseRange("bytes=0-9", size, { ifRange: etag, etag })).toEqual({ kind: "partial", start: 0, end: 9 })
    expect(parseRange("bytes=0-9", size, { ifRange: '"other"', etag })).toEqual({ kind: "full" })
    expect(parseRange("bytes=0-9", size, { ifRange: "Wed, 21 Oct 2015 07:28:00 GMT", etag })).toEqual({ kind: "full" })
  })
})

describe("footageSummary and footageLine", () => {
  const done = (size: number, extra = {}) => ({ status: "COMPLETE", size, deletedAt: null, ...extra })
  const uploading = (size: number) => ({ status: "UPLOADING", size, deletedAt: null })

  it("counts finished files and their size", () => {
    const s = footageSummary([done(5 * GIB), done(7.4 * GIB), uploading(GIB)])
    expect(s).toEqual({ files: 2, bytes: 12.4 * GIB, uploading: true })
    expect(footageLine(s)).toEqual({ label: "Uploaded footage", text: "2 files, 12.4 GB" })
  })

  it("says one file in the singular and reads BigInt sizes", () => {
    expect(footageLine(footageSummary([{ status: "COMPLETE", size: BigInt(3 * MIB), deletedAt: null }]))).toEqual({
      label: "Uploaded footage",
      text: "1 file, 3 MB",
    })
  })

  it("says the footage is on its way when queued at filing or still uploading, with none finished", () => {
    const line = { label: "Footage", text: "being uploaded to the request page" }
    expect(footageLine(footageSummary([], true))).toEqual(line)
    expect(footageLine(footageSummary([uploading(GIB)]))).toEqual(line)
  })

  it("says nothing with no files, none coming, or all deleted", () => {
    expect(footageSummary([])).toBeNull()
    expect(footageSummary([done(GIB, { deletedAt: "2027-02-21T08:00:00.000Z" })])).toBeNull()
    expect(footageLine(null)).toBeNull()
    expect(footageLine(undefined)).toBeNull()
  })
})

describe("checkPickedFiles", () => {
  const limits = { maxFileBytes: 5 * GIB, maxRequestBytes: 20 * GIB, maxFiles: 3 }
  const none = { count: 0, bytes: 0 }

  it("accepts files within the limits", () => {
    expect(checkPickedFiles([{ name: "a.mov", size: GIB }, { name: "b.mov", size: 5 * GIB }], none, limits)).toEqual([
      { ok: true },
      { ok: true },
    ])
  })

  it("refuses an empty or oversized file with the server's message, and keeps checking the rest", () => {
    const r = checkPickedFiles([{ name: "empty", size: 0 }, { name: "big.mov", size: 6 * GIB }, { name: "ok.mov", size: GIB }], none, limits)
    expect(r[0]).toEqual({ ok: false, error: "That file is empty" })
    expect(r[1]).toEqual({ ok: false, error: "That file is 6 GB. Files can be up to 5 GB each." })
    expect(r[2]).toEqual({ ok: true })
  })

  it("counts accepted files toward the file limit, and refused ones not", () => {
    const r = checkPickedFiles(
      [{ name: "a", size: 1 }, { name: "big", size: 6 * GIB }, { name: "b", size: 1 }, { name: "c", size: 1 }],
      { count: 1, bytes: 0 },
      limits,
    )
    expect(r.map((x) => x.ok)).toEqual([true, false, true, false])
    expect(r[3]).toEqual({ ok: false, error: "A request can have up to 3 files" })
  })

  it("counts the request's existing files and bytes toward its total", () => {
    const r = checkPickedFiles([{ name: "a", size: 4 * GIB }, { name: "b", size: GIB }], { count: 0, bytes: 16 * GIB }, limits)
    expect(r[0]).toEqual({ ok: true })
    expect(r[1].ok).toBe(false)
    if (!r[1].ok) expect(r[1].error).toMatch(/up to 20 GB of footage, and this one has 0 bytes left/)
  })
})

describe("uploadFingerprint", () => {
  const file = { name: "clip.mov", size: 123, type: "video/quicktime", lastModified: 1700000000000 }

  it("differs per request, so the same clip on another request starts fresh", () => {
    expect(uploadFingerprint(VISUAL, file)).not.toBe(uploadFingerprint("cmvu1hnto0003lflg1245lsmk", file))
  })

  it("is stable for the same file and request, and changes with the file", () => {
    expect(uploadFingerprint(VISUAL, { ...file })).toBe(uploadFingerprint(VISUAL, file))
    expect(uploadFingerprint(VISUAL, { ...file, size: 124 })).not.toBe(uploadFingerprint(VISUAL, file))
    expect(uploadFingerprint(VISUAL, { ...file, lastModified: 1 })).not.toBe(uploadFingerprint(VISUAL, file))
  })
})

describe("shouldRetryUpload", () => {
  const r = (status: number, method = "PATCH", body = "") => shouldRetryUpload({ status, method, body })

  it("retries a dropped connection, server errors, locks and rate limits", () => {
    expect(r(0)).toBe(true)
    expect(r(500)).toBe(true)
    expect(r(502, "POST")).toBe(true)
    expect(r(423)).toBe(true)
    expect(r(429, "POST")).toBe(true)
  })

  it("doesn't retry uploads switched off, a full drive, or a refusal", () => {
    expect(r(503)).toBe(false)
    expect(r(507, "POST")).toBe(false)
    for (const status of [400, 401, 403, 404, 413]) expect(r(status, "POST"), String(status)).toBe(false)
  })

  it("retries a PATCH offset conflict, but not a finished request or a POST conflict", () => {
    expect(r(409, "PATCH", "Upload-Offset conflict")).toBe(true)
    expect(r(409, "patch", `${UPLOAD_FINISHED_MESSAGE}\n`)).toBe(false)
    expect(r(409, "POST", "A request can have up to 50 files")).toBe(false)
  })
})

describe("uploadErrorMessage", () => {
  it("explains a dropped connection or lost sign-in", () => {
    expect(uploadErrorMessage(null)).toMatch(/connection dropped, or your sign-in expired/)
    expect(uploadErrorMessage({ status: 0, body: "" })).toMatch(/add the same file/)
    expect(uploadErrorMessage({ status: 401, body: "Unauthorized" })).toMatch(/signed out/)
  })

  it("shows the route's own sentence, but not an HTML page or an empty body", () => {
    expect(uploadErrorMessage({ status: 413, body: "That file is 6.0 GB. Files can be up to 5.0 GB each.\n" })).toBe(
      "That file is 6.0 GB. Files can be up to 5.0 GB each.",
    )
    expect(uploadErrorMessage({ status: 502, body: "<html>Bad gateway</html>" })).toBe("The upload failed (error 502). Add the same file to try again.")
    expect(uploadErrorMessage({ status: 500, body: "" })).toBe("The upload failed (error 500). Add the same file to try again.")
  })
})

describe("upload speed and time left", () => {
  it("starts at the first sample and moves toward new ones by how long they cover", () => {
    expect(nextSpeed(null, 10 * MIB, 1000)).toBe(10 * MIB)
    expect(nextSpeed(10 * MIB, 20 * MIB, 1000)).toBe(12 * MIB) // 1 s of a 5 s window
    expect(nextSpeed(10 * MIB, 100 * MIB, 5000)).toBe(20 * MIB) // a full window replaces it
    expect(nextSpeed(10 * MIB, 5, 0)).toBe(10 * MIB)
  })

  it("formats speed, and nothing before there is one", () => {
    expect(formatSpeed(12.4 * MIB)).toBe("12.4 MB/s")
    expect(formatSpeed(null)).toBeNull()
    expect(formatSpeed(0)).toBeNull()
  })

  it("formats time left in minutes and hours", () => {
    expect(formatTimeLeft(30 * MIB, MIB)).toBe("less than a minute left")
    expect(formatTimeLeft(180 * MIB, MIB)).toBe("about 3 min left")
    expect(formatTimeLeft(80 * 60 * MIB, MIB)).toBe("about 1 hr 20 min left")
    expect(formatTimeLeft(120 * 60 * MIB, MIB)).toBe("about 2 hr left")
    expect(formatTimeLeft(MIB, null)).toBeNull()
  })
})

describe("stalledOwnUploads", () => {
  const ME = "cmeeeeeeeeeeeeeeeeeeeeeee"
  const now = new Date("2027-01-05T12:00:00.000Z")
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  const file = (id: string, extra = {}) => ({
    id,
    status: "UPLOADING",
    deletedAt: null,
    uploadedById: ME,
    createdAt: ago(60 * 60_000),
    lastProgressAt: ago(UPLOAD_IDLE_MS),
    ...extra,
  })

  it("lists the viewer's unfinished uploads that have sat still, not running here", () => {
    const files = [
      file("a"),
      file("b", { lastProgressAt: ago(UPLOAD_IDLE_MS - 1) }), // still moving, maybe in another tab
      file("c", { uploadedById: "cother" }), // someone else's: they can't resume it
      file("d", { status: "COMPLETE" }),
      file("e", { deletedAt: ago(0) }),
      file("f"), // running in this tab
      file("g", { lastProgressAt: null }), // never got a byte: judged by when it started
    ]
    expect(stalledOwnUploads(files, ME, new Set(["f"]), now).map((f) => f.id)).toEqual(["a", "g"])
  })

  it("lists nothing for an account with no Person", () => {
    expect(stalledOwnUploads([file("a", { uploadedById: null })], null, new Set(), now)).toEqual([])
  })
})

describe("retention on the page", () => {
  it("labels dates in the newsroom's calendar, not UTC", () => {
    expect(footageDateLabel("2027-02-21T20:00:00.000Z")).toBe("Feb 21, 2027")
    // 9 PM Pacific on the 21st is already the 22nd in UTC.
    expect(footageDateLabel(new Date("2027-02-22T05:00:00.000Z"))).toBe("Feb 21, 2027")
  })

  it("counts whole days left, rounding up, never below zero", () => {
    const now = new Date("2027-02-14T12:00:00.000Z")
    expect(daysUntil(new Date("2027-02-21T12:00:00.000Z"), now)).toBe(7)
    expect(daysUntil(new Date("2027-02-21T11:00:00.000Z"), now)).toBe(7)
    expect(daysUntil(new Date("2027-02-14T13:00:00.000Z"), now)).toBe(1)
    expect(daysUntil(new Date("2027-02-13T12:00:00.000Z"), now)).toBe(0)
  })

  it("states the 60-day rule on an open request with footage, and nothing without", () => {
    const open = { status: "IN_PROGRESS", footageDeleteAfter: null, footageDeletedAt: null }
    expect(footageRetentionNotice({ ...open, hasFiles: true })).toEqual({ kind: "policy" })
    expect(footageRetentionNotice({ ...open, hasFiles: false })).toEqual({ kind: "none" })
  })

  it("gives the delete date once closed, and the deleted date after the purge", () => {
    const closed = { status: "DELIVERED", footageDeleteAfter: "2027-02-21T20:00:00.000Z", footageDeletedAt: null, hasFiles: true }
    expect(footageRetentionNotice(closed)).toEqual({ kind: "scheduled", date: "Feb 21, 2027" })
    expect(footageRetentionNotice({ ...closed, footageDeletedAt: "2027-02-22T03:00:00.000Z", hasFiles: false })).toEqual({
      kind: "deleted",
      date: "Feb 21, 2027",
    })
    // Closed with no footage: no date was ever set.
    expect(footageRetentionNotice({ ...closed, status: "CANCELED", footageDeleteAfter: null, hasFiles: false })).toEqual({ kind: "none" })
  })
})
