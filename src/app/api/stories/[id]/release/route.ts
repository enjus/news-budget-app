import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { addDays } from "date-fns";
import { canCreateContent } from "@/lib/utils";
import { checkWriteLimit } from "@/lib/api-helpers";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

/** Release — "Return to Pitches" (issue #24 §4). Sends an on-budget, unassigned
 *  DRAFT back to the pool — the remedy for the existing red "Unassigned" chip.
 *  Only reachable from a DRAFT with zero assignments, same guard the chip uses. */
export async function POST(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }

    const limited = checkWriteLimit(session.user.id);
    if (limited) return limited;

    const { id: storyId } = await params;

    // Locked from the check to the write, as when adding a guest
    // (/assignments): a pitch must never end up with a guest claimant.
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Story" WHERE "id" = ${storyId} FOR UPDATE`;
      const story = await tx.story.findUnique({
        where: { id: storyId },
        select: { onBudget: true, status: true, pitchText: true, budgetLine: true, _count: { select: { assignments: true } } },
      });
      if (!story) {
        return { status: 404, error: "Story not found" };
      }
      if (!story.onBudget || story.status !== "DRAFT" || story._count.assignments > 0) {
        return { status: 400, error: "Only an unassigned, on-budget draft can be returned to Pitches" };
      }

      const now = new Date();
      const updated = await tx.story.update({
        where: { id: storyId },
        data: {
          onBudget: false,
          pitchedAt: now,
          expiresAt: addDays(now, 7),
          onlinePubDate: null,
          onlinePubDateTBD: true,
          // A story created outside the pitch flow never has pitchText set, but
          // the pool UI (PitchRow, PitchDetail) renders pitchText as the item's
          // title with no fallback — fall back to budgetLine so a released
          // story doesn't show up blank.
          pitchText: story.pitchText ?? story.budgetLine,
          version: { increment: 1 },
        },
        select: { id: true },
      });
      return { updated };
    });

    return outcome.updated
      ? NextResponse.json(outcome.updated)
      : NextResponse.json({ error: outcome.error }, { status: outcome.status });
  } catch (error) {
    console.error("POST /api/stories/[id]/release error:", error);
    return NextResponse.json({ error: "Failed to return story to Pitches" }, { status: 500 });
  }
}
