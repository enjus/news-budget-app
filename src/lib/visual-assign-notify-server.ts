// Assignment emails for a visual request: the new assignee, the requester and,
// on a reassign, the previous assignee. Loads what the pure builders in
// visual-notifications.ts need and sends; kept apart from that module so it
// stays free of the database client, like visual-requester-notify-server.ts.

import { sendEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import {
  assigneeNoticeEmail,
  assignNoticeRecipients,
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
 * assignNoticeRecipients(). Never throws past sendEmail(), which logs.
 */
export async function notifyVisualAssignment(
  visualId: string,
  assigneeId: string,
  previousAssigneeId: string | null,
  actor: { personId: string | null; name: string },
): Promise<void> {
  const [visual, previous] = await Promise.all([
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
        personId: true,
        person: { select: personSelect },
        requestedBy: { select: personSelect },
        story: { select: { id: true, slug: true, budgetLine: true } },
      },
    }),
    previousAssigneeId
      ? prisma.person.findUnique({ where: { id: previousAssigneeId }, select: personSelect })
      : Promise.resolve(null),
  ])
  if (!visual || !visual.person || visual.personId !== assigneeId) return
  if (!ASSIGNED_STATUSES.includes(visual.status)) return

  const to = assignNoticeRecipients(
    { requestedBy: visual.requestedBy, assignee: visual.person, previousAssignee: previous },
    actor.personId,
  )
  const input = { ...visual, assignee: visual.person, actor }

  const sends: Array<[string, EmailContent]> = []
  if (to.assignee) sends.push([to.assignee, assigneeNoticeEmail(input)])
  if (to.requester) sends.push([to.requester, requesterAssignedEmail(input)])
  if (to.previousAssignee) sends.push([to.previousAssignee, previousAssigneeEmail(input)])

  await Promise.allSettled(sends.map(([address, email]) => sendEmail({ to: [address], ...email })))
}
