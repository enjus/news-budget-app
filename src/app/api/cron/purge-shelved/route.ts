import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { deleteStoriesWithVisuals } from "@/lib/story-delete"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { PURGE_ACTOR, notifyVisualAssigneesOfStoryDelete, type DeletedStoryNotice } from "@/lib/visual-notifications"
import { runFootageRetention, type FootageRetentionResult } from "@/lib/footage-retention-server"
import { uploadSettings } from "@/lib/visual-uploads-server"

export const dynamic = "force-dynamic"

/** Shelve pitches past their expiresAt, then purge stories/videos shelved more
 *  than 90 days ago. Triggered by Vercel Cron (vercel.json) — runs daily at
 *  3 AM UTC. Shelving (not deleting) an expired pitch keeps it recoverable via
 *  the existing unarchive flow; the 90-day purge below collects it eventually
 *  if nobody does. pitchedAt is deliberately not cleared, so an unarchived
 *  item returns to the pool rather than becoming an ownerless private draft
 *  (see the unshelve-while-still-expired handling in stories/[id]/route.ts).
 *  A pitch with an active claim (assignments.length > 0) is excluded — someone
 *  is actively working it, so it shouldn't vanish into Shelved mid-workflow;
 *  send-to-budget clears pitchedAt/expiresAt when the claim is finally sent,
 *  so a claimed pitch never lingers here past that.
 *  (issue #24 §7). Then, while footage uploads are on, the footage
 *  retention steps (docs/video-edit-requests.md §8). */
export async function GET(request: NextRequest) {
  // Fails closed when CRON_SECRET is unset/empty (see isAuthorizedCronRequest).
  if (!isAuthorizedCronRequest(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const now = new Date()
  const cutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000)

  const shelvedExpiredPitches = await prisma.story.updateMany({
    where: {
      onBudget: false,
      pitchedAt: { not: null },
      expiresAt: { lte: now },
      status: { not: "SHELVED" },
      assignments: { none: {} },
    },
    data: { status: "SHELVED", shelvedAt: now },
  })

  // Stories go through the visual-aware delete (Visual.storyId is SetNull, not cascade),
  // in small batches so a backlog can't exceed the transaction timeout. A batch
  // that throws ends the run (the rejection propagates and becomes a 500); the
  // next scheduled run picks the remaining stories up. It never retries the
  // same batch in a loop. `notices` is filled per committed batch, so the
  // assignees of stories that really were deleted are emailed even when a
  // later batch fails.
  const notices: DeletedStoryNotice[] = []
  let purged: { stories: number; videos: number } | null = null
  let failure: unknown = null
  try {
    const [stories, videos] = await Promise.all([
      deleteStoriesWithVisuals(prisma, { status: "SHELVED", shelvedAt: { lte: cutoff } }, { notices }),
      prisma.video.deleteMany({ where: { status: "SHELVED", shelvedAt: { lte: cutoff } } }),
    ])
    purged = { stories, videos: videos.count }
  } catch (error) {
    failure = error
  }

  // Awaited, unlike the API routes: nobody is waiting on this response, and a
  // dangling promise can be frozen with the function on a serverless host.
  // notifyVisualAssigneesOfStoryDelete never throws.
  const notified = await notifyVisualAssigneesOfStoryDelete(notices, PURGE_ACTOR)

  // Footage retention (docs/video-edit-requests.md §8): warn, purge, stale
  // uploads, orphan folders. Skipped entirely while uploads are off (`footage:
  // null`), so a missing volume is never "cleaned". Runs even when the story
  // purge failed: footage dates don't depend on it. Its own failures are
  // reported in `footage`, never a 500, since each step retries next night.
  let footage: FootageRetentionResult | { error: string } | null = null
  const uploads = await uploadSettings()
  if (uploads.enabled && uploads.dir) {
    try {
      footage = await runFootageRetention(uploads.dir, now)
    } catch (error) {
      console.error("purge-shelved footage retention failed:", error)
      footage = { error: error instanceof Error ? error.message : String(error) }
    }
  }

  if (failure) {
    console.error("purge-shelved failed:", failure)
    return NextResponse.json(
      { error: "Purge failed", shelvedExpiredPitches: shelvedExpiredPitches.count, notified, footage },
      { status: 500 }
    )
  }

  return NextResponse.json({
    shelvedExpiredPitches: shelvedExpiredPitches.count,
    purged,
    notified,
    cutoffDate: cutoff.toISOString(),
    footage,
  })
}
