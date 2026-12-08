import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createCommentSchema } from "@/lib/validations";
import { canCreateContent, displayName } from "@/lib/utils";
import { checkWriteLimit } from "@/lib/api-helpers";
import {
  collectEmails,
  notifiableEmail,
  notifyCommentMention,
  notifyCommentTeam,
  type CommentKind,
  type CommentedItem,
} from "@/lib/notifications";
import { SHARED_SOURCE_WHERE } from "@/lib/sources";

/** Relations every comment response carries. */
export const commentInclude = {
  author: { select: { id: true, name: true, email: true } },
  mentions: { include: { person: { select: { id: true, name: true } } } },
} as const;

/** Comments oldest-first, the way a conversation reads. */
export const commentOrderBy = { createdAt: "asc" } as const;

type Kind = CommentKind;

const NOT_FOUND: Record<Kind, string> = {
  story: "Story not found",
  video: "Video not found",
  source: "Source not found",
};

/** The one parent column a comment of this kind sets (exactly one is ever set). */
function parentColumn(kind: Kind, parentId: string) {
  return kind === "story"
    ? { storyId: parentId }
    : kind === "video"
      ? { videoId: parentId }
      : { sourceId: parentId };
}

async function parentExists(kind: Kind, parentId: string): Promise<boolean> {
  const select = { id: true } as const;
  const found =
    kind === "story"
      ? await prisma.story.findUnique({ where: { id: parentId }, select })
      : kind === "video"
        ? await prisma.video.findUnique({ where: { id: parentId }, select })
        : await prisma.source.findFirst({ where: { ...SHARED_SOURCE_WHERE, id: parentId }, select });
  return !!found;
}

/**
 * GET handler shared by the story, video and source comment collections.
 * Any request that got past the auth middleware can read — off-budget drafts
 * are no longer gated (see CLAUDE.md's "Off-budget draft visibility" design
 * decision), same as the parent detail route.
 */
export async function listComments(kind: Kind, parentId: string) {
  if (!(await parentExists(kind, parentId))) {
    return NextResponse.json({ error: NOT_FOUND[kind] }, { status: 404 });
  }

  const comments = await prisma.comment.findMany({
    where: parentColumn(kind, parentId),
    include: commentInclude,
    orderBy: commentOrderBy,
  });

  return NextResponse.json(comments);
}

/**
 * POST handler shared by the comment collections. Creates the comment, then
 * fires notification emails without blocking the response. On a source (its
 * contact log) the comment also becomes the source's "last contact", in the
 * same transaction, and there's no team, so notifyAll is ignored:
 *
 *  - mentioned People are always emailed (plain "Post" included);
 *  - the item's team is emailed only when notifyAll is true, minus anyone
 *    already emailed as a mention and minus the author, so nobody is
 *    double-notified. "Team" means assignees plus, on stories, anyone credited
 *    on a visual element — matching who notifyStoryTeam() reaches.
 */
export async function createComment(
  kind: Kind,
  request: NextRequest,
  parentId: string
) {
  const session = await getServerSession(authOptions);
  if (!session?.user || !canCreateContent(session.user.appRole)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  const limited = checkWriteLimit(session.user.id);
  if (limited) return limited;

  const raw = await request.json();
  const result = createCommentSchema.safeParse(raw);

  if (!result.success) {
    return NextResponse.json(
      { error: "Validation failed", fieldErrors: result.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { body, notifyAll } = result.data;
  const mentionIds = [...new Set(result.data.mentionIds ?? [])];

  const parentSelect = {
    id: true,
    slug: true,
    budgetLine: true,
    assignments: { select: { personId: true, role: true, person: { select: { name: true, email: true, isActive: true, isStaff: true } } } },
  } as const;

  // Fetched into separate consts rather than one union-typed `parent` so the
  // story-only `visuals` relation stays visible to TypeScript below.
  const storyParent =
    kind === "story"
      ? await prisma.story.findUnique({
          where: { id: parentId },
          select: {
            ...parentSelect,
            visuals: { select: { status: true, person: { select: { name: true, email: true, isActive: true, isStaff: true } } } },
            onBudget: true,
            status: true,
            pitchedAt: true,
            pitchText: true,
            expiresAt: true,
          },
        })
      : null;
  const videoParent =
    kind === "video"
      ? await prisma.video.findUnique({ where: { id: parentId }, select: parentSelect })
      : null;
  const sourceParent =
    kind === "source"
      ? await prisma.source.findFirst({
          where: { ...SHARED_SOURCE_WHERE, id: parentId },
          select: { id: true, name: true, title: true },
        })
      : null;
  const parent = storyParent ?? videoParent;

  if (!parent && !sourceParent) {
    return NextResponse.json({ error: NOT_FOUND[kind] }, { status: 404 });
  }

  const mentioned = mentionIds.length
    ? await prisma.person.findMany({
        where: { id: { in: mentionIds } },
        select: { id: true, name: true, email: true, isActive: true, isStaff: true },
      })
    : [];

  if (mentioned.length !== mentionIds.length) {
    return NextResponse.json(
      { error: "Validation failed", fieldErrors: { mentionIds: ["One or more tagged people no longer exist"] } },
      { status: 400 }
    );
  }

  const authorName = session.user.name || session.user.email || "Unknown user";

  const comment = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: {
        body,
        authorId: session.user.id,
        authorName,
        ...parentColumn(kind, parentId),
        mentions: { create: mentioned.map((p) => ({ personId: p.id })) },
      },
      include: commentInclude,
    });
    if (sourceParent) {
      await tx.source.update({
        where: { id: sourceParent.id },
        data: { lastContactAt: created.createdAt, lastContactByName: authorName },
      });
    }
    return created;
  });

  // A source has no slug or budget line; its emails use `source` instead.
  const item: CommentedItem = parent
    ? {
        id: parent.id,
        slug: parent.slug,
        budgetLine: parent.budgetLine,
        // A pitch's slug/budgetLine are placeholders derived from the tip, so its
        // emails show the tip and claim status instead (see commentEmail()).
        // Claims are single-claimant, so assignments[0] is the claimant.
        ...(storyParent && !storyParent.onBudget && storyParent.pitchedAt
          ? {
              pitch: {
                text: storyParent.pitchText?.trim() || storyParent.budgetLine,
                claimantName: storyParent.assignments[0]
                  ? displayName(storyParent.assignments[0].person.name)
                  : null,
                expiresAt: storyParent.expiresAt,
                shelved: storyParent.status === "SHELVED",
              },
            }
          : {}),
      }
    : {
        id: sourceParent!.id,
        slug: sourceParent!.name,
        budgetLine: sourceParent!.title ?? "",
        source: { name: sourceParent!.name, title: sourceParent!.title },
      };
  const notification = { item, kind, authorName, body };

  // @-mentioning someone is always recorded (CommentMention above), but only
  // active staff are emailed — notifiableEmail() is the same check
  // collectEmails() applies to the team-notify path below, so the two
  // recipient sets stay consistent. A mention of a contributor or an inactive
  // person is kept rather than rejected: editing an old comment re-sends its
  // mentionIds, and rejecting them would make that comment uneditable.
  const mentionRecipients = [
    ...new Set(
      mentioned.map(notifiableEmail).filter((e): e is string => Boolean(e))
    ),
  ];

  if (mentionRecipients.length > 0) {
    notifyCommentMention({ ...notification, recipients: mentionRecipients }).catch((err) =>
      console.error("notifyCommentMention failed:", err)
    );
  }

  // A source has no team ("Post and Notify All" isn't offered there).
  if (notifyAll && parent) {
    // Compared case-insensitively: User.email and Person.email are independent
    // columns, so the same human can be stored with different casing in each and
    // would otherwise receive both the mention and the team email.
    const alreadyEmailed = new Set(mentionRecipients.map((e) => e.toLowerCase()));
    if (session.user.email) alreadyEmailed.add(session.user.email.toLowerCase());
    const teamRecipients = collectEmails(
      parent.assignments,
      storyParent?.visuals ?? []
    ).filter((email) => !alreadyEmailed.has(email.toLowerCase()));
    if (teamRecipients.length > 0) {
      notifyCommentTeam({ ...notification, recipients: teamRecipients }).catch((err) =>
        console.error("notifyCommentTeam failed:", err)
      );
    }
  }

  return NextResponse.json(comment, { status: 201 });
}
