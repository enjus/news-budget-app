import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createAssignmentSchema } from "@/lib/validations";
import { canCreateContent } from "@/lib/utils";
import { assigneeName, sameGuestName } from "@/lib/guests";
import { checkWriteLimit, prismaErrorCode } from "@/lib/api-helpers";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const { id: storyId } = await params;

    const story = await prisma.story.findUnique({
      where: { id: storyId },
      select: { id: true },
    });
    if (!story) {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }

    const assignments = await prisma.storyAssignment.findMany({
      where: { storyId },
      include: { person: true },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json(assignments);
  } catch (error) {
    console.error("GET /api/stories/[id]/assignments error:", error);
    return NextResponse.json({ error: "Failed to fetch assignments" }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }

    const limited = checkWriteLimit(session.user.id);
    if (limited) return limited;

    const { id: storyId } = await params;
    const body = await request.json();
    const result = createAssignmentSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { error: "Validation failed", fieldErrors: result.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { personId, guestName, role } = result.data;

    const story = await prisma.story.findUnique({
      where: { id: storyId },
      select: {
        pitchedAt: true,
        // Only used for the single-claimant 409 message below, on a pitch.
        assignments: { select: { guestName: true, person: { select: { name: true } } } },
      },
    });
    if (!story) {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }

    // A pitch is single-claimant, same rule /claim enforces — this route is
    // the generic "add an assignment" path and must not let a second
    // claimant slip in behind the UI's back (PitchDetail/PitchRow only ever
    // read assignments[0] as "the" claimant).
    if (story.pitchedAt && story.assignments.length > 0) {
      return NextResponse.json(
        { error: `Already claimed by ${assigneeName(story.assignments[0])}` },
        { status: 409 }
      );
    }

    if (guestName !== undefined) {
      // Locked so the story can't be returned to Pitches (or gain the same guest)
      // between the checks and the write.
      const outcome = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; pitchedAt: Date | null }[]>`SELECT "id", "pitchedAt" FROM "Story" WHERE "id" = ${storyId} FOR UPDATE`;
        if (locked.length === 0) return { status: 404, error: "Story not found" };
        if (locked[0].pitchedAt) return { status: 400, error: "A guest can't claim a pitch" };
        const guests = await tx.storyAssignment.findMany({
          where: { storyId, role, personId: null },
          select: { guestName: true },
        });
        if (guests.some((g) => sameGuestName(g.guestName, guestName))) {
          return { status: 409, error: "This guest already has that role assigned to this story" };
        }
        return {
          assignment: await tx.storyAssignment.create({
            data: { storyId, guestName, role },
            include: { person: true },
          }),
        };
      });
      return outcome.assignment
        ? NextResponse.json(outcome.assignment, { status: 201 })
        : NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }

    const person = await prisma.person.findUnique({ where: { id: personId } });
    if (!person) {
      return NextResponse.json({ error: "Person not found" }, { status: 404 });
    }

    const assignment = await prisma.storyAssignment.create({
      data: { storyId, personId, role },
      include: { person: true },
    });

    return NextResponse.json(assignment, { status: 201 });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2002") {
      return NextResponse.json(
        { error: "This person already has that role assigned to this story" },
        { status: 409 }
      );
    }
    console.error("POST /api/stories/[id]/assignments error:", error);
    return NextResponse.json({ error: "Failed to create assignment" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || !canCreateContent(session.user.appRole)) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }

    const limited = checkWriteLimit(session.user.id);
    if (limited) return limited;

    const { id: storyId } = await params;
    const { searchParams } = new URL(request.url);
    const personId = searchParams.get("personId");
    const role = searchParams.get("role");
    // A guest has no personId, so it's removed by its assignment id.
    const assignmentId = searchParams.get("assignmentId");

    if (!assignmentId && (!personId || !role)) {
      return NextResponse.json(
        { error: "Query params personId and role, or assignmentId, are required" },
        { status: 400 }
      );
    }

    const story = await prisma.story.findUnique({
      where: { id: storyId },
      select: { id: true },
    });
    if (!story) {
      return NextResponse.json({ error: "Story not found" }, { status: 404 });
    }

    await prisma.storyAssignment.delete({
      where: assignmentId
        ? { id: assignmentId, storyId }
        : { storyId_personId_role: { storyId, personId: personId!, role: role! } },
    });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
    }
    console.error("DELETE /api/stories/[id]/assignments error:", error);
    return NextResponse.json({ error: "Failed to delete assignment" }, { status: 500 });
  }
}
