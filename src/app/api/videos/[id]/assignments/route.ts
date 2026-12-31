import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createVideoAssignmentSchema } from "@/lib/validations";
import { canCreateContent } from "@/lib/utils";
import { sameGuestName } from "@/lib/guests";
import { checkWriteLimit, prismaErrorCode } from "@/lib/api-helpers";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const { id: videoId } = await params;

    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: { id: true },
    });
    if (!video) {
      return NextResponse.json({ error: "Video not found" }, { status: 404 });
    }

    const assignments = await prisma.videoAssignment.findMany({
      where: { videoId },
      include: { person: true },
      orderBy: { createdAt: "asc" },
    });

    return NextResponse.json(assignments);
  } catch (error) {
    console.error("GET /api/videos/[id]/assignments error:", error);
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

    const { id: videoId } = await params;
    const body = await request.json();
    const result = createVideoAssignmentSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { error: "Validation failed", fieldErrors: result.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { personId, guestName, role } = result.data;

    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: { id: true },
    });
    if (!video) {
      return NextResponse.json({ error: "Video not found" }, { status: 404 });
    }

    if (guestName !== undefined) {
      // Locked so two requests can't both add the same guest.
      const outcome = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Video" WHERE "id" = ${videoId} FOR UPDATE`;
        if (locked.length === 0) return { status: 404, error: "Video not found" };
        const guests = await tx.videoAssignment.findMany({
          where: { videoId, role, personId: null },
          select: { guestName: true },
        });
        if (guests.some((g) => sameGuestName(g.guestName, guestName))) {
          return { status: 409, error: "This guest already has that role assigned to this video" };
        }
        return {
          assignment: await tx.videoAssignment.create({
            data: { videoId, guestName, role },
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

    const assignment = await prisma.videoAssignment.create({
      data: { videoId, personId, role },
      include: { person: true },
    });

    return NextResponse.json(assignment, { status: 201 });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2002") {
      return NextResponse.json(
        { error: "This person already has that role assigned to this video" },
        { status: 409 }
      );
    }
    console.error("POST /api/videos/[id]/assignments error:", error);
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

    const { id: videoId } = await params;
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

    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: { id: true },
    });
    if (!video) {
      return NextResponse.json({ error: "Video not found" }, { status: 404 });
    }

    await prisma.videoAssignment.delete({
      where: assignmentId
        ? { id: assignmentId, videoId }
        : { videoId_personId_role: { videoId, personId: personId!, role: role! } },
    });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
    }
    console.error("DELETE /api/videos/[id]/assignments error:", error);
    return NextResponse.json({ error: "Failed to delete assignment" }, { status: 500 });
  }
}
