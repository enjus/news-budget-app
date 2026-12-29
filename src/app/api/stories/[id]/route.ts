import { notifyStoryTeam } from "@/lib/notifications";
import { addDays } from "date-fns";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { updateStorySchema } from "@/lib/validations";
import { breaksPubTimeRule, canCreateContent } from "@/lib/utils";
import { settleVisualsForStoryDelete } from "@/lib/story-delete";
import { notifyVisualAssigneesOfStoryDelete } from "@/lib/visual-notifications";
import { checkWriteLimit, prismaErrorCode, checkVersionConflict, pubTimeRequiredResponse } from "@/lib/api-helpers";
import { commentInclude, commentOrderBy } from "@/lib/comments";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

const storyInclude = {
  assignments: { include: { person: true } },
  visuals: { include: { person: true } },
  videos: true,
  tags: true,
  comments: { include: commentInclude, orderBy: commentOrderBy },
  // Filer's name — needed for the pitch detail banner's "Pitched by" line.
  createdByUser: { select: { id: true, name: true } },
} as const;

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const { id } = await params;

    const story = await prisma.story.findUnique({
      where: { id },
      include: storyInclude,
    });

    if (!story) {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }

    return NextResponse.json(story);
  } catch (error) {
    console.error("GET /api/stories/[id] error:", error);
    return NextResponse.json({ error: "Failed to fetch story" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }

    const limited = checkWriteLimit(session.user.id);
    if (limited) return limited;

    const { id } = await params;

    const body = await request.json();
    const result = updateStorySchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { error: "Validation failed", fieldErrors: result.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { onlinePubDate, printPubDate, version: clientVersion, ...rest } = result.data;

    // Email the team only when *this* request asked to ("Save & notify").
    // The stored notifyTeam column stays true after a notify-save, so keying
    // off it would re-email on every later PATCH — drag reorders, auto-saved
    // status toggles, etc.
    const notifyRequested = rest.notifyTeam === true;

    // The rules below depend on the saved story, so the row stays locked from
    // reading it to writing it: a concurrent PATCH can't slip in between (one
    // setting Scheduled while another removes the date, say).
    const rejected = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Story" WHERE "id" = ${id} FOR UPDATE`;
      const existing = await tx.story.findUnique({
        where: { id },
        select: {
          pitchedAt: true,
          expiresAt: true,
          status: true,
          slug: true,
          onlinePubDate: true,
          onlinePubDateTBD: true,
        },
      });
      if (!existing) return NextResponse.json({ error: "Story not found" }, { status: 404 });

      if (breaksPubTimeRule(existing, result.data)) return pubTimeRequiredResponse(existing.slug);

      // A pitch (pitchedAt set) has no real slug/budgetLine yet — only
      // send-to-budget rewrites those and clears pitchedAt/expiresAt. Letting a
      // plain PATCH flip onBudget:true here would publish it straight to the
      // real budget while it still looks like a pitch (see the publish route's
      // identical guard).
      if (existing.pitchedAt && rest.onBudget === true) {
        return NextResponse.json(
          { error: "Pitches must be sent to budget, not published directly" },
          { status: 400 }
        );
      }

      // Build the update data, only including date fields if they were provided
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data: any = { ...rest };

      // If TBD is false but no date provided, revert to TBD
      if (onlinePubDate !== undefined || rest.onlinePubDateTBD !== undefined) {
        const onlineTBD = rest.onlinePubDateTBD || !onlinePubDate;
        data.onlinePubDateTBD = onlineTBD;
        data.onlinePubDate = onlineTBD ? null : new Date(onlinePubDate!);
      }
      if (printPubDate !== undefined || rest.printPubDateTBD !== undefined) {
        const printTBD = rest.printPubDateTBD || !printPubDate;
        data.printPubDateTBD = printTBD;
        data.printPubDate = printTBD ? null : new Date(printPubDate!);
      }

      // Track when a story is shelved for the 90-day auto-deletion clock
      if (rest.status === "SHELVED") {
        if (existing.status !== "SHELVED") {
          data.shelvedAt = new Date();
        }
      } else if (rest.status !== undefined) {
        // Moving out of SHELVED — reset the clock
        data.shelvedAt = null;
        // A pitch that expired, got auto-shelved, and is now being unarchived is
        // still expired — without this it would just re-shelve on the next cron
        // run. Give it a fresh 7-day clock. Server-side so it can't be bypassed
        // by a client unaware of the pool. Only applies to an actual SHELVED→
        // unshelved transition — a routine re-save of an already-unshelved
        // status must not silently extend expiresAt. (issue #24 §7)
        if (
          existing.status === "SHELVED" &&
          existing.pitchedAt && existing.expiresAt && existing.expiresAt <= new Date()
        ) {
          data.expiresAt = addDays(new Date(), 7);
        }
      }

      // Always increment version on every update
      data.version = { increment: 1 };

      // If client sent a version, use optimistic locking to detect conflicts
      if (clientVersion !== undefined) {
        return checkVersionConflict(tx.story, id, clientVersion, data, "story");
      }

      // No version provided (e.g. DnD reorder) — update without conflict check
      await tx.story.update({ where: { id }, data, select: { id: true } });
      return null;
    });
    if (rejected) return rejected;

    const story = await prisma.story.findUnique({ where: { id }, include: storyInclude });
    if (!story) return NextResponse.json({ error: "Story not found" }, { status: 404 });

    if (notifyRequested) {
      notifyStoryTeam(story).catch((error) =>
        console.error("Story notification failed:", error)
      );
    }

    return NextResponse.json(story);
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }
    if (prismaErrorCode(error) === "P2002") {
      return NextResponse.json({ error: "A story with that slug already exists" }, { status: 409 });
    }
    console.error("PATCH /api/stories/[id] error:", error);
    return NextResponse.json({ error: "Failed to update story" }, { status: 500 });
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }

    const limited = checkWriteLimit(session.user.id);
    if (limited) return limited;

    const { id } = await params;

    const notices = await prisma.$transaction(async (tx) => {
      const n = await settleVisualsForStoryDelete(tx, [id]);
      await tx.story.delete({ where: { id } }); // P2025 (rolls everything back) if the story doesn't exist
      return n;
    });

    // Only after the commit, and fire-and-forget like notifyStoryTeam: the
    // story is gone whether or not its visual assignees hear about it.
    if (notices.length > 0) {
      notifyVisualAssigneesOfStoryDelete(notices, session.user.name ?? session.user.email ?? "a newsroom user").catch(
        (error) => console.error("Story-delete visual assignee emails failed:", error)
      );
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }
    console.error("DELETE /api/stories/[id] error:", error);
    return NextResponse.json({ error: "Failed to delete story" }, { status: 500 });
  }
}
