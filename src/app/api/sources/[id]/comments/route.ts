import { NextRequest, NextResponse } from "next/server";
import { createComment, listComments } from "@/lib/comments";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

// A source's contact log. Edits and deletes go through /api/comments/[id].
export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const { id: sourceId } = await params;
    return await listComments("source", sourceId);
  } catch (error) {
    console.error("GET /api/sources/[id]/comments error:", error);
    return NextResponse.json({ error: "Failed to fetch comments" }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const { id: sourceId } = await params;
    return await createComment("source", request, sourceId);
  } catch (error) {
    console.error("POST /api/sources/[id]/comments error:", error);
    return NextResponse.json({ error: "Failed to post comment" }, { status: 500 });
  }
}
