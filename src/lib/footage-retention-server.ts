// The nightly cron's footage steps (docs/video-edit-requests.md §8): warn,
// purge, stale uploads, orphan folders. Run from /api/cron/purge-shelved after
// its own steps, and only while uploads are on. The rules (which rows are due,
// the dates, the email) are pure, in ./visual-uploads and ./visual-notifications.
import fs from "node:fs/promises"
import { prisma } from "./prisma"
import { sendEmail } from "./email"
import { loadDeskRouting } from "./visual-desk-routing-server"
import { deskRecipients, footageWarningEmail, footageWarningRecipients } from "./visual-notifications"
import {
  STALE_UPLOAD_DAYS,
  footageFolderPath,
  footagePurgeDue,
  footagePurgeWhere,
  footageWarningWhere,
  isCuid,
  orphanFolders,
  staleUploadDue,
} from "./visual-uploads"
import { removeFootageFile, uploadProgress } from "./visual-uploads-server"

/** One request a step couldn't finish, with why. Listed in the cron's response and logged. */
export interface FootageFailure {
  id: string
  error: string
}

export interface FootageRetentionResult {
  /** Warnings sent (footageWarnedAt set). */
  warned: number
  /** Warnings not sent: the send failed or there was nobody to send to. Retried the next night. */
  warnFailed: FootageFailure[]
  /** Requests whose footage was deleted. */
  purged: number
  /** Purges that failed (the disk removal, usually); nothing was marked, so the next night retries. */
  purgeFailed: FootageFailure[]
  /** Unfinished uploads removed after 7 days without progress. */
  staleUploads: number
  /** Folders removed because their request no longer exists. */
  orphans: number
}

// The purge holds the request's row lock while it removes the folder; give it room for a 20 GB folder.
const PURGE_TX_TIMEOUT_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs the four steps in order. Each catches its own failures, so one bad request doesn't stop the rest. */
export async function runFootageRetention(dir: string, now: Date): Promise<FootageRetentionResult> {
  const result: FootageRetentionResult = {
    warned: 0,
    warnFailed: [],
    purged: 0,
    purgeFailed: [],
    staleUploads: 0,
    orphans: 0,
  }
  await warn(now, result)
  await purge(dir, now, result)
  await removeStaleUploads(dir, now, result)
  await removeOrphanFolders(dir, result)
  for (const f of result.warnFailed) console.error(`[footage] warning not sent for request ${f.id}: ${f.error}`)
  for (const f of result.purgeFailed) console.error(`[footage] purge failed for request ${f.id}: ${f.error}`)
  return result
}

/**
 * Step 1: email the assignee (or the Video desk list) 7 days before a closed
 * request's footage is deleted. footageWarnedAt is set only after the send
 * succeeds, and only if the date hasn't moved since it was read (a Keep in
 * between clears the flag for the new date). The purge doesn't wait for a
 * warning: if email keeps failing, footage still goes on its date (stage 5
 * review), and every failure is in the response and the log.
 */
async function warn(now: Date, result: FootageRetentionResult) {
  const due = await prisma.visual.findMany({
    where: footageWarningWhere(now),
    select: {
      id: true,
      type: true,
      description: true,
      videoHeadline: true,
      footageDeleteAfter: true,
      person: { select: { email: true, isActive: true, isStaff: true } },
      story: { select: { id: true, slug: true, budgetLine: true } },
      files: { where: { deletedAt: null, status: "COMPLETE" }, select: { size: true } },
    },
  })
  if (due.length === 0) return
  const desk = deskRecipients("VIDEO", process.env, await loadDeskRouting())

  for (const v of due) {
    try {
      const deleteAfter = v.footageDeleteAfter!
      const { to } = footageWarningRecipients(v.person, desk)
      if (to.length === 0) {
        result.warnFailed.push({ id: v.id, error: "No one to send it to: no notifiable assignee and no Video desk list" })
        continue
      }
      const email = footageWarningEmail(
        {
          ...v,
          footageDeleteAfter: deleteAfter,
          files: v.files.length,
          bytes: v.files.reduce((sum, f) => sum + Number(f.size), 0),
        },
        now,
      )
      if (!(await sendEmail({ to, ...email }))) {
        result.warnFailed.push({ id: v.id, error: "The email didn't send (see the sendEmail error above)" })
        continue
      }
      await prisma.visual.updateMany({
        where: { id: v.id, footageDeleteAfter: deleteAfter, footageWarnedAt: null },
        data: { footageWarnedAt: now },
      })
      result.warned++
    } catch (error) {
      result.warnFailed.push({ id: v.id, error: message(error) })
    }
  }
}

/**
 * Step 2: delete footage whose date has come. Per request, under its row lock
 * (as Keep 30 more days takes it), the date is checked again, the folder is
 * removed, and only then are the file rows and the request marked deleted. If
 * the removal fails, the transaction rolls back with nothing marked, and the
 * next night tries again. The rows stay as the record ("12 files, deleted …").
 */
async function purge(dir: string, now: Date, result: FootageRetentionResult) {
  const due = await prisma.visual.findMany({ where: footagePurgeWhere(now), select: { id: true } })
  for (const { id } of due) {
    try {
      const done = await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Visual" WHERE id = ${id} FOR UPDATE`
          const row = await tx.visual.findUnique({
            where: { id },
            select: { footageDeleteAfter: true, footageWarnedAt: true, footageDeletedAt: true },
          })
          // Extended (or already purged) since the list was read.
          if (!row || !footagePurgeDue(row, now)) return false
          await fs.rm(footageFolderPath(dir, id), { recursive: true, force: true })
          await tx.visualFile.updateMany({ where: { visualId: id, deletedAt: null }, data: { deletedAt: now } })
          await tx.visual.update({ where: { id }, data: { footageDeletedAt: now } })
          return true
        },
        { timeout: PURGE_TX_TIMEOUT_MS },
      )
      if (done) result.purged++
    } catch (error) {
      result.purgeFailed.push({ id, error: message(error) })
    }
  }
}

/**
 * Step 3: unfinished uploads with no new bytes for 7 days: the partial file
 * and its row go. "No new bytes" is the partial file's modification time (the
 * store writes with every chunk), or when it started if nothing arrived.
 */
async function removeStaleUploads(dir: string, now: Date, result: FootageRetentionResult) {
  const candidates = await prisma.visualFile.findMany({
    // Started 7+ days ago: anything newer can't have gone 7 days without progress.
    where: { status: "UPLOADING", deletedAt: null, createdAt: { lte: new Date(now.getTime() - STALE_UPLOAD_DAYS * DAY_MS) } },
    select: { id: true, visualId: true, status: true, createdAt: true },
  })
  for (const f of candidates) {
    try {
      const progress = await uploadProgress(dir, f.visualId, f.id)
      if (!staleUploadDue({ ...f, lastProgressAt: progress?.at ?? null }, now)) continue
      await removeFootageFile(dir, f.visualId, f.id)
      const gone = await prisma.visualFile.deleteMany({ where: { id: f.id, status: "UPLOADING" } })
      result.staleUploads += gone.count
    } catch (error) {
      console.error(`[footage] couldn't remove stale upload ${f.id}:`, error)
    }
  }
}

/**
 * Step 4: folders whose request is gone. An admin deleting a finished request
 * removes its rows (VisualFile cascades) but not its folder; a story delete
 * keeps any request with footage, so it shouldn't leave any. Only folder
 * names that are cuids, directly under the upload folder, are touched.
 */
async function removeOrphanFolders(dir: string, result: FootageRetentionResult) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const names = entries.filter((e) => e.isDirectory() && isCuid(e.name)).map((e) => e.name)
  if (names.length === 0) return
  const existing = await prisma.visual.findMany({ where: { id: { in: names } }, select: { id: true } })
  for (const name of orphanFolders(names, new Set(existing.map((v) => v.id)))) {
    try {
      await fs.rm(footageFolderPath(dir, name), { recursive: true, force: true })
      result.orphans++
    } catch (error) {
      console.error(`[footage] couldn't remove orphan folder ${name}:`, error)
    }
  }
}
