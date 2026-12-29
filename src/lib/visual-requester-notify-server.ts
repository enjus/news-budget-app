// The requester-side decline/delivery emails (issue #23, slice 3, decision 2;
// the editor's copy added Dec 2): loads what the pure builders need and sends.
// Kept apart from visual-notifications.ts so that module stays free of the
// database client.

import { sendEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { VIDEO_EDIT_SELECT } from "@/lib/visual-requests"
import { footageSummary } from "@/lib/visual-uploads"
import {
  REQUESTER_NOTICE_STATUSES,
  outcomeNoticeRecipients,
  requesterNoticeEmail,
  type EmailContent,
} from "@/lib/visual-notifications"

const personSelect = { id: true, name: true, email: true, isActive: true, isStaff: true } as const

/**
 * Tell the requester and the editor that the request was declined or
 * delivered. Called fire-and-forget from PATCH /api/visuals/[id] after the
 * transition is saved. Re-reads the row (so it reports what was committed) and
 * does nothing unless it's still DECLINED/DELIVERED. Recipient rules are
 * outcomeNoticeRecipients(): notifiableEmail(), never the person who made the
 * change, one email for an editor who is also the requester. Never throws past
 * sendEmail(), which logs.
 */
export async function notifyRequesterOfOutcome(
  visualId: string,
  actor: { personId: string | null; name: string },
): Promise<void> {
  const visual = await prisma.visual.findUnique({
    where: { id: visualId },
    select: {
      id: true,
      type: true,
      status: true,
      description: true,
      declineReason: true,
      deliveredUrl: true,
      ...VIDEO_EDIT_SELECT,
      // For the uploads line (docs/video-edit-requests.md §3).
      files: { where: { deletedAt: null }, select: { status: true, size: true, deletedAt: true } },
      links: true,
      dataUrl: true,
      requestedBy: { select: personSelect },
      editor: { select: personSelect },
      person: { select: { name: true } },
      story: { select: { id: true, slug: true, budgetLine: true } },
    },
  })
  if (!visual || !REQUESTER_NOTICE_STATUSES.includes(visual.status)) return

  const to = outcomeNoticeRecipients(visual, actor.personId)
  const input = { ...visual, footage: footageSummary(visual.files), actorName: actor.name }

  const sends: Array<[string, EmailContent | null]> = []
  if (to.requester) sends.push([to.requester, requesterNoticeEmail(input)])
  if (to.editor) sends.push([to.editor, requesterNoticeEmail(input, "editor")])

  await Promise.allSettled(
    sends.flatMap(([address, email]) => (email ? [sendEmail({ to: [address], ...email })] : [])),
  )
}
