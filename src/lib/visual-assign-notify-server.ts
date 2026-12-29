// Assignment emails for a visual request: the new assignee, the requester, the
// editor, the previous assignee on a reassign, and the "Notify on assignment"
// list from /admin/visual-requests. Loads what the pure builders in
// visual-notifications.ts need and sends; kept apart from that module so it
// stays free of the database client, like visual-requester-notify-server.ts.

import { sendEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { VIDEO_EDIT_SELECT } from "@/lib/visual-requests"
import { footageSummary } from "@/lib/visual-uploads"
import { loadDeskRouting } from "@/lib/visual-desk-routing-server"
import {
  assigneeNoticeEmail,
  assignmentListRecipients,
  assignNoticeRecipients,
  deskAssignedEmail,
  previousAssigneeEmail,
  requesterAssignedEmail,
  type EmailContent,
} from "@/lib/visual-notifications"

/** Statuses the row may be in when the emails go: assigned, or started in the same save. */
const ASSIGNED_STATUSES: readonly string[] = ["ASSIGNED", "IN_PROGRESS"]

const personSelect = { id: true, name: true, email: true, isActive: true, isStaff: true } as const

/**
 * Tell the people involved that a request has a new assignee. Called
 * fire-and-forget from PATCH /api/visuals/[id] after the assignment is saved,
 * with the assignee it set and the one it replaced (null on a first assign or
 * claim). Re-reads the row and does nothing if the assignee has since changed,
 * so a later save's emails aren't preceded by stale ones. Recipient rules are
 * assignNoticeRecipients(); `actor.email` is the session's login address, so a
 * list entry that belongs to them is skipped even if their Person has another.
 * A failed routing read (loadDeskRouting) logs and sends to nobody on the list.
 * Never throws past sendEmail(), which logs.
 */
export async function notifyVisualAssignment(
  visualId: string,
  assigneeId: string,
  previousAssigneeId: string | null,
  actor: { personId: string | null; name: string; email?: string | null },
): Promise<void> {
  const [visual, previous, routing, actorPerson] = await Promise.all([
    prisma.visual.findUnique({
      where: { id: visualId },
      select: {
        id: true,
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
        deskNote: true,
        ...VIDEO_EDIT_SELECT,
        // For the uploads line (docs/video-edit-requests.md §3).
        files: { where: { deletedAt: null }, select: { status: true, size: true, deletedAt: true } },
        personId: true,
        person: { select: personSelect },
        requestedBy: { select: personSelect },
        editor: { select: personSelect },
        story: { select: { id: true, slug: true, budgetLine: true } },
      },
    }),
    previousAssigneeId
      ? prisma.person.findUnique({ where: { id: previousAssigneeId }, select: personSelect })
      : Promise.resolve(null),
    loadDeskRouting(),
    actor.personId
      ? prisma.person.findUnique({ where: { id: actor.personId }, select: { email: true } })
      : Promise.resolve(null),
  ])
  if (!visual || !visual.person || visual.personId !== assigneeId) return
  if (!ASSIGNED_STATUSES.includes(visual.status)) return

  const to = assignNoticeRecipients(
    { requestedBy: visual.requestedBy, editor: visual.editor, assignee: visual.person, previousAssignee: previous },
    actor.personId,
    { list: assignmentListRecipients(routing), actorEmails: [actor.email, actorPerson?.email] },
  )
  const input = { ...visual, footage: footageSummary(visual.files), assignee: visual.person, actor }

  const sends: Array<[string[], EmailContent]> = []
  if (to.assignee) sends.push([[to.assignee], assigneeNoticeEmail(input)])
  if (to.previousAssignee) sends.push([[to.previousAssignee], previousAssigneeEmail(input)])
  if (to.requester) sends.push([[to.requester], requesterAssignedEmail(input)])
  if (to.editor) sends.push([[to.editor], requesterAssignedEmail(input, "editor")])
  // One email to the list, like the desk email on filing.
  if (to.desk.length > 0) sends.push([to.desk, deskAssignedEmail(input)])

  await Promise.allSettled(sends.map(([addresses, email]) => sendEmail({ to: addresses, ...email })))
}
