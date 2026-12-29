import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { updateVisualSchema } from "@/lib/validations";
import { canCreateContent } from "@/lib/utils";
import { notifyRequesterOfOutcome } from "@/lib/visual-requester-notify-server";
import { notifyVisualAssignment } from "@/lib/visual-assign-notify-server";
import { uploadProgress, uploadSettings } from "@/lib/visual-uploads-server";
import { footageDeleteAfter, footageDeleteAfterOnClose } from "@/lib/visual-uploads";
import { checkReadLimit, checkWriteLimit, requireJSON, prismaErrorCode } from "@/lib/api-helpers";
import {
  canActOnVisual,
  canBeAssigned,
  canBeRequestEditor,
  canTransition,
  visualPatchGuard,
  isTerminalStatus,
  linksFromInput,
  normalizeDeskNote,
  requestDetailsPatch,
  storyChange,
  VIDEO_EDIT_FIELDS,
  VIDEO_EDIT_SELECT as videoEditSelect,
  VISUAL_STATUS_LABELS,
  type VisualAction,
  type VisualStatus,
} from "@/lib/visual-requests";

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> };

// Fields that only mean something on a request, not on a PLANNED credit.
// editorId and the Video edit fields are among them, so they share the
// "update" permission and the finished-request lock with the other details.
const REQUEST_ONLY_FIELDS = [
  "priority", "eventDateTime", "location", "deadline", "notes", "links", "dataUrl", "editorId",
  ...VIDEO_EDIT_FIELDS,
] as const;


// The lifecycle action a status change needs (ASSIGNED is covered by "assign";
// REQUESTED can only be reached from ASSIGNED, which is a release).
const ACTION_FOR_STATUS: Partial<Record<string, VisualAction>> = {
  REQUESTED: "release",
  ASSIGNED: "assign",
  IN_PROGRESS: "advance",
  DELIVERED: "advance",
  DECLINED: "decline",
  CANCELED: "cancel",
};

// What a PATCH returns: the row as VisualSection expects it (person), plus the
// requester and story the request page shows.
const patchInclude = {
  person: true,
  requestedBy: { select: { id: true, name: true } },
  editor: { select: { id: true, name: true, isActive: true } },
  story: { select: { id: true, slug: true, budgetLine: true } },
} as const;

/**
 * One request, in full, for its page (/requests/[id]). Any signed-in user may
 * read it. Unlike the dashboard list, this includes notes and links. Both
 * `links` and the legacy `dataUrl` are returned; readers go through visualLinks().
 */
export async function GET(_request: NextRequest, { params }: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Not authorized" }, { status: 401 });
    }

    const limited = checkReadLimit(session.user.id);
    if (limited) return limited;

    const { id } = await params;
    const visual = await prisma.visual.findUnique({
      where: { id },
      select: {
        id: true,
        storyId: true,
        type: true,
        status: true,
        priority: true,
        description: true,
        eventDateTime: true,
        location: true,
        deadline: true,
        notes: true,
        links: true,
        dataUrl: true,
        declineReason: true,
        deskNote: true,
        deliveredUrl: true,
        ...videoEditSelect,
        personId: true,
        requestedById: true,
        editorId: true,
        footageDeleteAfter: true,
        footageDeletedAt: true,
        files: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            filename: true,
            size: true,
            status: true,
            uploadedById: true,
            uploadedBy: { select: { id: true, name: true } },
            createdAt: true,
            completedAt: true,
            deletedAt: true,
          },
        },
        createdAt: true,
        updatedAt: true,
        person: { select: { id: true, name: true, isActive: true } },
        requestedBy: { select: { id: true, name: true } },
        editor: { select: { id: true, name: true, isActive: true } },
        story: {
          select: { id: true, slug: true, budgetLine: true, onlinePubDate: true, onlinePubDateTBD: true, status: true },
        },
      },
    });
    if (!visual) {
      return NextResponse.json({ error: "Visual not found" }, { status: 404 });
    }
    // Sizes are BigInt (files pass 2 GB), which JSON can't carry: Number() is
    // exact far past 20 GB. An unfinished upload also reports how far it got.
    const { dir } = visual.files.some((f) => f.status === "UPLOADING" && !f.deletedAt)
      ? await uploadSettings()
      : { dir: null };
    const files = await Promise.all(
      visual.files.map(async (f) => {
        const progress = dir && f.status === "UPLOADING" && !f.deletedAt ? await uploadProgress(dir, visual.id, f.id) : null;
        return {
          ...f,
          size: Number(f.size),
          receivedBytes: f.status === "COMPLETE" ? Number(f.size) : (progress?.bytes ?? 0),
          lastProgressAt: progress?.at ?? null,
        };
      })
    );
    return NextResponse.json({ ...visual, files });
  } catch (error) {
    console.error("GET /api/visuals/[id] error:", error);
    return NextResponse.json({ error: "Failed to fetch visual" }, { status: 500 });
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

    const jsonError = requireJSON(request);
    if (jsonError) return jsonError;

    const { id } = await params;

    const existing = await prisma.visual.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        personId: true,
        requestedById: true,
        storyId: true,
        editorId: true,
        type: true,
        description: true,
        ...videoEditSelect,
        // Footage not yet deleted (finished or uploading): counts toward the
        // Video edit footage rule, and blocks a type change away from VIDEO.
        _count: { select: { files: { where: { deletedAt: null } } } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Visual not found" }, { status: 404 });
    }

    const body = await request.json();
    const result = updateVisualSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { error: "Validation failed", fieldErrors: result.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const input = result.data;
    const isPlanned = existing.status === "PLANNED";

    if (isPlanned) {
      // A PLANNED credit has no lifecycle and none of the request fields.
      const requestOnly = [...REQUEST_ONLY_FIELDS, "status", "declineReason", "storyId", "deskNote", "deliveredUrl"].filter(
        (f) => (input as Record<string, unknown>)[f] !== undefined
      );
      if (requestOnly.length > 0) {
        return NextResponse.json(
          { error: `${requestOnly.join(", ")} can't be set on a planned visual` },
          { status: 400 }
        );
      }
    }

    const assigning = input.personId !== undefined && input.personId !== existing.personId;

    // Assignment on a request: only REQUESTED/ASSIGNED can be (re)assigned, and the
    // assignee can't be cleared (a request has no "unassign" transition).
    if (!isPlanned && assigning) {
      if (existing.status !== "REQUESTED" && existing.status !== "ASSIGNED") {
        return NextResponse.json(
          { error: `The assignee can't be changed while the request is ${existing.status}` },
          { status: 409 }
        );
      }
      if (input.personId === null) {
        return NextResponse.json({ error: "A request's assignee can't be cleared; reassign or decline it" }, { status: 400 });
      }
    }

    // Moving a request out of REQUESTED needs an assignee, in this payload or already set.
    let nextStatus = input.status;
    if (!isPlanned && existing.status === "REQUESTED" && assigning && nextStatus === undefined) {
      nextStatus = "ASSIGNED"; // assigning a REQUESTED visual is the REQUESTED → ASSIGNED transition
    }
    if (nextStatus === "ASSIGNED" && existing.status === "REQUESTED" && !(input.personId ?? existing.personId)) {
      return NextResponse.json({ error: "personId is required to assign a request" }, { status: 400 });
    }

    const transitioning = nextStatus !== undefined && nextStatus !== existing.status;
    if (transitioning && !canTransition(existing.status, nextStatus!)) {
      return NextResponse.json(
        { error: `A ${existing.status} visual can't move to ${nextStatus}` },
        { status: 409 }
      );
    }

    // Release (ASSIGNED → REQUESTED) clears the assignee, so it can't also set one.
    const releasing = transitioning && nextStatus === "REQUESTED";
    if (releasing && input.personId !== undefined) {
      return NextResponse.json(
        { error: "Releasing a request clears its assignee; don't send personId with it" },
        { status: 400 }
      );
    }

    // A finished request's details are locked (canActOnVisual's "update" rule
    // says the same; this gives the clearer 409). Attaching isn't a detail edit:
    // a DELIVERED request can still be placed on a story.
    const editsDetails = (
      ["type", "description", ...REQUEST_ONLY_FIELDS] as const
    ).some((f) => (input as Record<string, unknown>)[f] !== undefined);
    if (!isPlanned && editsDetails && isTerminalStatus(existing.status)) {
      const label = VISUAL_STATUS_LABELS[existing.status as VisualStatus].toLowerCase();
      return NextResponse.json(
        { error: `A ${label} request's details can't be changed` },
        { status: 409 }
      );
    }

    // The desk note has its own permission (the desk or the assignee, not the
    // requester) but the same finished-request lock as the details.
    const settingDeskNote = input.deskNote !== undefined;
    if (!isPlanned && settingDeskNote && isTerminalStatus(existing.status)) {
      const label = VISUAL_STATUS_LABELS[existing.status as VisualStatus].toLowerCase();
      return NextResponse.json(
        { error: `A ${label} request's desk note can't be changed` },
        { status: 409 }
      );
    }

    // The details must still follow the request rules once merged with the row
    // (docs/video-edit-requests.md §2): a photo request can't lose its
    // description, and a Video edit change must leave a complete Video edit.
    // PLANNED credits keep their open rules (description optional, no video fields).
    const details = isPlanned ? null : requestDetailsPatch(existing, input, existing._count.files);
    if (details?.conflict) {
      return NextResponse.json({ error: details.conflict }, { status: 409 });
    }
    if (details && details.problems.length > 0) {
      const fieldErrors: Record<string, string[]> = {};
      for (const p of details.problems) (fieldErrors[p.field] ??= []).push(p.message);
      return NextResponse.json({ error: "Validation failed", fieldErrors }, { status: 400 });
    }

    // The finished-work link (docs/video-edit-requests.md §4): sent with Mark
    // delivered it's part of that transition ("advance"); on a request that's
    // already DELIVERED it's the "deliveredLink" action (the assignee or the
    // desk), exempt from the finished-request lock. Anywhere else it's refused.
    const settingDeliveredLink = input.deliveredUrl !== undefined;
    const deliveringNow = transitioning && nextStatus === "DELIVERED";
    if (!isPlanned && settingDeliveredLink && !deliveringNow && existing.status !== "DELIVERED") {
      return NextResponse.json(
        { error: "A finished-work link can only be added to a delivered request" },
        { status: 409 }
      );
    }

    // Attach to a story, move it to another, or unattach it (storyId: null).
    // Sending the story it's already on, or null when it has none, is a no-op.
    // All three are the "attach" action, with the same status rules.
    const change = storyChange(existing, input.storyId, transitioning ? nextStatus! : existing.status);
    if (change.kind === "refused") {
      return NextResponse.json({ error: change.error }, { status: 409 });
    }
    const attaching = change.kind !== "none";

    // Permissions: every action the payload implies must be allowed.
    const actor = { role: session.user.appRole, personId: session.user.personId ?? null };
    const actions = new Set<VisualAction>();
    if (editsDetails) actions.add("update");
    if (assigning) actions.add("assign");
    if (attaching) actions.add("attach");
    if (settingDeskNote) actions.add("deskNote");
    if (settingDeliveredLink && !deliveringNow) actions.add("deliveredLink");
    if (transitioning) {
      const action = ACTION_FOR_STATUS[nextStatus!];
      if (action) actions.add(action);
    }
    for (const action of actions) {
      // For "assign", the target matters: non-elevated users may only claim for themselves.
      if (!canActOnVisual(actor, existing, action, action === "assign" ? input.personId : undefined)) {
        return NextResponse.json({ error: "Not authorized to change this visual" }, { status: 403 });
      }
    }

    // Only a *new* assignee is checked: someone already on the row who has since been
    // deactivated stays put (their history is kept), they just can't be assigned again.
    if (assigning && input.personId) {
      const person = await prisma.person.findUnique({
        where: { id: input.personId },
        select: { isActive: true },
      });
      const assignable = canBeAssigned(person);
      if (!assignable.ok) {
        return NextResponse.json({ error: assignable.error }, { status: 400 });
      }
    }

    // Same rule for a new editor: an editor already on the row who has since
    // been deactivated stays put when other details are saved.
    if (input.editorId && input.editorId !== existing.editorId) {
      const editor = await prisma.person.findUnique({
        where: { id: input.editorId },
        select: { isActive: true },
      });
      const ok = canBeRequestEditor(editor);
      if (!ok.ok) {
        return NextResponse.json({ error: ok.error }, { status: 400 });
      }
    }

    // Only a target story is checked; unattaching from a shelved story is fine.
    if (change.kind === "attach" || change.kind === "move") {
      const story = await prisma.story.findUnique({
        where: { id: change.storyId },
        select: { status: true },
      });
      if (!story) {
        return NextResponse.json({ error: "Story not found" }, { status: 404 });
      }
      if (story.status === "SHELVED") {
        return NextResponse.json({ error: "A request can't be attached to a shelved story" }, { status: 400 });
      }
    }

    // Build update data, including explicit null where the payload clears a field.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = {};
    if (input.type !== undefined) data.type = input.type;
    if (input.description !== undefined) {
      // A request stores a trimmed description, blank as null; a PLANNED credit keeps it as sent.
      data.description = details ? details.description : input.description;
    }
    if (details?.videoColumns) Object.assign(data, details.videoColumns);
    if (settingDeliveredLink) data.deliveredUrl = input.deliveredUrl;
    if (assigning) data.personId = input.personId;
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.location !== undefined) data.location = input.location;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.editorId !== undefined) data.editorId = input.editorId;
    if (settingDeskNote) data.deskNote = normalizeDeskNote(input.deskNote);
    // `links` replaces the whole list. A legacy `dataUrl` is mapped into it. The
    // old column is nulled whenever links are written: otherwise clearing links
    // to [] would let visualLinks() fall back to it and the link would reappear.
    const links = linksFromInput(input);
    if (links !== undefined) {
      data.links = links;
      data.dataUrl = null;
    }
    if (input.eventDateTime !== undefined) data.eventDateTime = input.eventDateTime ? new Date(input.eventDateTime) : null;
    if (input.deadline !== undefined) data.deadline = input.deadline ? new Date(input.deadline) : null;
    // The race guard (visualPatchGuard) pins the story we validated against, so
    // an unattach racing a move loses with a 409, like two racing moves.
    if (change.kind === "attach" || change.kind === "move") data.storyId = change.storyId;
    if (change.kind === "unattach") data.storyId = null;
    if (releasing) data.personId = null;
    if (transitioning) data.status = nextStatus;
    if (nextStatus === "DECLINED") data.declineReason = input.declineReason!.trim();
    // Closing a request with footage starts its 60 days (§8), in the same guarded write.
    const closing = transitioning && !isTerminalStatus(existing.status) && isTerminalStatus(nextStatus!);
    if (closing) {
      const deleteAfter = footageDeleteAfterOnClose(existing.status, nextStatus!, existing._count.files > 0, new Date());
      if (deleteAfter) data.footageDeleteAfter = deleteAfter;
    }

    // Nothing to write (e.g. the story it's already on, or storyId: null on a
    // request with no story): return the row as is. An empty updateMany matches
    // no rows, which would read as a lost race and give a misleading 409.
    if (Object.keys(data).length === 0) {
      const unchanged = await prisma.visual.findUnique({ where: { id }, include: patchInclude });
      return NextResponse.json(unchanged);
    }

    // Guard on the status, assignee and story we validated against, so two racing
    // claims, transitions, reassignments or attaches can't both win (the loser gets 409).
    const updated = await prisma.visual.updateMany({
      where: visualPatchGuard(existing),
      data,
    });
    if (updated.count === 0) {
      return NextResponse.json({ error: "This visual was changed by someone else. Please reload." }, { status: 409 });
    }
    // An upload created between the read above and the write (it takes the row
    // lock and checks the status, so it can only have started before the close)
    // would otherwise leave footage with no delete date. Set one if so.
    if (closing && !data.footageDeleteAfter) {
      await prisma.visual.updateMany({
        where: { id, footageDeleteAfter: null, files: { some: { deletedAt: null } } },
        data: { footageDeleteAfter: footageDeleteAfter(new Date()) },
      });
    }

    // Decline and delivery tell the requester (slice 3, decision 2), after the
    // write commits. Fire-and-forget, like the other notifications: the change
    // stands whether or not the email goes.
    if (transitioning && (nextStatus === "DECLINED" || nextStatus === "DELIVERED")) {
      notifyRequesterOfOutcome(id, {
        personId: actor.personId,
        name: session.user.name ?? session.user.email ?? "a newsroom user",
      }).catch((error) => console.error("Visual request requester email failed:", error));
    }

    // A new assignee on a request (assign, claim or reassign) tells the assignee,
    // the requester, the editor, any previous assignee and the Notify on
    // assignment list, minus whoever made the change. The sender re-reads the
    // row, so a desk note saved in this same PATCH is in those emails; editing
    // the note on its own sends nothing. Same fire-and-forget rule. Release
    // clears the assignee, so it never lands here.
    if (!isPlanned && assigning && input.personId) {
      notifyVisualAssignment(id, input.personId, existing.personId, {
        personId: actor.personId,
        name: session.user.name ?? session.user.email ?? "a newsroom user",
        email: session.user.email ?? null,
      }).catch((error) => console.error("Visual request assignment email failed:", error));
    }

    const visual = await prisma.visual.findUnique({ where: { id }, include: patchInclude });
    return NextResponse.json(visual);
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Visual not found" }, { status: 404 });
    }
    console.error("PATCH /api/visuals/[id] error:", error);
    return NextResponse.json({ error: "Failed to update visual" }, { status: 500 });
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

    const existingVisual = await prisma.visual.findUnique({
      where: { id },
      select: { id: true, status: true, personId: true, requestedById: true },
    });
    if (!existingVisual) {
      return NextResponse.json({ error: "Visual not found" }, { status: 404 });
    }

    const actor = { role: session.user.appRole, personId: session.user.personId ?? null };
    if (!canActOnVisual(actor, existingVisual, "delete")) {
      return NextResponse.json(
        { error: "Only an admin can delete a request, and only once it is delivered, declined or canceled" },
        { status: 403 }
      );
    }

    await prisma.visual.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    if (prismaErrorCode(error) === "P2025") {
      return NextResponse.json({ error: "Visual not found" }, { status: 404 });
    }
    console.error("DELETE /api/visuals/[id] error:", error);
    return NextResponse.json({ error: "Failed to delete visual" }, { status: 500 });
  }
}
