// Visual request emails (issue #23, slices 2–3): the desk email sent when a
// request is filed, and the assignee notice sent when a story with assigned
// visuals is deleted. Recipient selection (including the /admin/visual-requests
// routing table, passed in as rows) and subject/body building are pure and
// unit-tested. The one sender here, for story-delete notices, calls sendEmail();
// the desk sender reads the table and lives in visual-desk-routing-server.ts.
// Specs: docs/visual-requests-slice-2.md, docs/visual-requests-slice-3.md.
import { sendEmail } from "@/lib/email"
import { APP_URL, escapeHtml, notifiableEmail, truncateAtWord, type NotifiablePerson } from "@/lib/notifications"
import { formatPubDate } from "@/lib/utils"
import {
  deliveredLinkRowLabel,
  linkHref,
  requestDisplayName,
  visualLinks,
  type VideoEditFields,
} from "@/lib/visual-requests"
import { visualTypeLabel } from "@/lib/visual-types"
import { daysUntil, footageDateLabel, footageLine, formatBytes, type FootageSummary } from "@/lib/visual-uploads"

// Desk routing (recipient resolution and list validation) has no mail
// dependency, so the admin page can use it in the browser. Re-exported here so
// existing imports keep working.
export * from "@/lib/visual-desk-routing"

export interface EmailContent {
  subject: string
  text: string
  html: string
}

// ─── Desk email ───────────────────────────────────────────────────────────────

/** Longest description prefix used as a standalone request's subject (same cut as pitch subjects). */
const STANDALONE_SUBJECT_MAX = 55

/**
 * What the desk email needs: the request plus its story (null when standalone)
 * and requester. A Video edit also carries its video fields (VideoEditFields),
 * shown as rows by videoEditRows().
 */
export interface VisualRequestEmailInput extends VideoEditFields {
  id: string
  type: string
  priority: string
  description: string | null
  /** Newsroom time encoded as UTC, like pub dates. */
  eventDateTime: Date | string | null
  location: string | null
  /** Newsroom time encoded as UTC, like pub dates. */
  deadline: Date | string | null
  notes: string | null
  /** Read through visualLinks(), with the legacy dataUrl as fallback. */
  links?: readonly string[] | null
  dataUrl?: string | null
  story: { id: string; slug: string; budgetLine: string } | null
  requestedBy: { name: string } | null
  /** The request's editor, shown as a row when set. */
  editor?: { name: string } | null
  /** Uploaded footage (footageSummary()), shown as a row on a Video edit. At filing, only whether files are queued. */
  footage?: FootageSummary | null
}

/** The request label: every email here is about a request, so VIDEO is "Video edit" (docs/video-edit-requests.md §1). */
function typeLabel(type: string): string {
  return visualTypeLabel(type)
}

/** Label/value rows for the body, in display order; null values are left out. */
type Row = { label: string; text: string; html: string }

function row(label: string, value: string | null | undefined): Row | null {
  if (!value) return null
  return { label, text: value, html: escapeHtml(value).replace(/\n/g, "<br>") }
}

/** A row in the plain-text body: "Label: value", or "Label:" then the value's own lines when it starts with one. */
function rowText(r: Row): string {
  return r.text.startsWith("\n") ? `${r.label}:${r.text}` : `${r.label}: ${r.text}`
}

/**
 * The "Link" / "Links" row: one link inline, several one per line. Links were
 * validated on write; each is re-checked (linkHref) before it becomes an href,
 * and one that somehow fails is shown as text. Null when there are none.
 */
function linksRow(visual: { links?: readonly string[] | null; dataUrl?: string | null }): Row | null {
  const links = visualLinks(visual)
  if (links.length === 0) return null
  const html = links.map((link) => {
    const href = linkHref(link)
    return href ? `<a href="${escapeHtml(href)}">${escapeHtml(href)}</a>` : escapeHtml(link)
  })
  if (links.length === 1) return { label: "Link", text: links[0], html: html[0] }
  return {
    label: "Links",
    text: links.map((l) => `\n- ${l}`).join(""),
    html: html.join("<br>"),
  }
}

/**
 * The subject's name for a request: its story's slug, or when standalone the
 * start of requestDisplayName() (the description, or a Video edit's suggested
 * headline when it has none).
 */
function requestName(v: {
  type: string
  description: string | null
  videoHeadline?: string | null
  story: { slug: string } | null
}): string {
  return v.story ? v.story.slug : truncateAtWord(requestDisplayName(v), STANDALONE_SUBJECT_MAX)
}

/**
 * "What's needed" in the previous assignee's "reassigned" email: the
 * description, or for a Video edit with none, its suggested headline. That
 * email has no Video edit rows, so without the fallback it wouldn't say what
 * the request is. Every other email uses the description alone and leaves the
 * row out when it's blank: their "Suggested headline" row already shows the
 * headline (Dec 22).
 */
function whatsNeeded(v: { type: string; description: string | null; videoHeadline?: string | null }): string | null {
  return v.description?.trim() || (v.type === "VIDEO" ? v.videoHeadline?.trim() || null : null)
}

/** A row holding one https link, re-checked (linkHref) before it becomes an href; shown as text if it fails. */
function linkRow(label: string, link: string | null | undefined): Row | null {
  if (!link) return null
  const href = linkHref(link)
  return { label, text: link, html: href ? `<a href="${escapeHtml(href)}">${escapeHtml(href)}</a>` : escapeHtml(link) }
}

const yesNo = (v: boolean | null | undefined) => (v === null || v === undefined ? null : v ? "Yes" : "No")

/**
 * A Video edit's fields as rows (docs/video-edit-requests.md §3), in the
 * request page's order. Empty for other types and for a VIDEO request filed
 * before the fields existed. Used by the desk, assignee, Notify on assignment,
 * requester and editor emails; never the previous assignee's.
 */
export function videoEditRows(v: { type: string; footage?: FootageSummary | null } & VideoEditFields): Row[] {
  if (v.type !== "VIDEO") return []
  const notShot = v.videoShotByRequester === false
  const shotBy =
    v.videoShotByRequester === null || v.videoShotByRequester === undefined
      ? null
      : notShot
        ? `Not the requester${v.videoCredit ? `. Credit: ${v.videoCredit}` : ""}`
        : "The requester"
  return [
    row("Suggested headline", v.videoHeadline),
    row("Suggested description", v.videoDescription),
    row("Shot by", shotBy),
    notShot && v.videoPermission ? row("Permission", "Written permission confirmed") : null,
    notShot ? linkRow("Video link", v.videoSourceUrl) : null,
    row("Publish with story", yesNo(v.videoWithStory)),
    row("Evergreen", yesNo(v.videoEvergreen)),
    linkRow("Footage folder", v.footageUrl),
    footageRow(v.footage),
  ].filter((r): r is Row => r !== null)
}

/** "Uploaded footage: 3 files, 12.4 GB" or "Footage: being uploaded to the request page" (footageLine()). */
function footageRow(summary: FootageSummary | null | undefined): Row | null {
  const line = footageLine(summary)
  return line ? row(line.label, line.text) : null
}

type RequestDetails = Pick<
  VisualRequestEmailInput,
  "type" | "priority" | "description" | "eventDateTime" | "location" | "deadline" | "notes" | "links" | "dataUrl" | "footage"
> &
  VideoEditFields

/**
 * The request's details as rows, shared by the desk and assignee emails. The
 * desk email shows Priority only when urgent; the assignee's always shows it.
 */
function requestDetailRows(v: RequestDetails, opts: { alwaysPriority: boolean }): Row[] {
  const urgent = v.priority === "URGENT"
  return [
    row("Type", typeLabel(v.type)),
    urgent || opts.alwaysPriority ? row("Priority", urgent ? "Urgent" : "Normal") : null,
    row("What's needed", v.description),
    ...videoEditRows(v),
    row("Event", v.eventDateTime ? formatPubDate(v.eventDateTime, false) : null),
    row("Location", v.location),
    row("Needed by", v.deadline ? formatPubDate(v.deadline, false) : null),
    linksRow(v),
    row("Notes", v.notes),
  ].filter((r): r is Row => r !== null)
}

/** Story line (if any), rows, an optional closing line, then the request and story links: text and HTML. */
function noticeBody(
  lead: string,
  story: { id: string; slug: string; budgetLine: string } | null,
  rows: Row[],
  closing: string | null,
  requestId: string,
): { text: string; html: string } {
  const requestLink = `${APP_URL}/requests/${requestId}`
  const storyLink = story ? `${APP_URL}/stories/${story.id}` : null
  const text =
    `${lead}\n\n` +
    (story ? `${story.slug}: ${story.budgetLine}\n\n` : "") +
    rows.map(rowText).join("\n") +
    (closing ? `${rows.length ? "\n\n" : ""}${closing}` : "") +
    `\n\nView the request: ${requestLink}` +
    (storyLink ? `\nView the story: ${storyLink}` : "")
  const html =
    `<p>${escapeHtml(lead)}</p>` +
    (story ? `<p><strong>${escapeHtml(story.slug)}:</strong> ${escapeHtml(story.budgetLine)}</p>` : "") +
    rows.map((r) => `<p><strong>${escapeHtml(r.label)}:</strong> ${r.html}</p>`).join("") +
    (closing ? `<p>${escapeHtml(closing)}</p>` : "") +
    `<p><a href="${requestLink}">View the request in the News Budget</a>` +
    (storyLink ? ` · <a href="${storyLink}">View the story</a>` : "") +
    `</p>`
  return { text, html }
}

/**
 * The desk email for a newly filed request. Same shape as the story-update
 * email in notifications.ts: a one-line lead, the slug and budget line, the
 * details as label/value rows, and links. Every desk email links to the
 * request page, where the desk works it; a story request also links to the
 * story. A standalone request (no story) takes its subject from the
 * description, since there's no slug.
 */
export function visualRequestEmail(v: VisualRequestEmailInput): EmailContent {
  const label = typeLabel(v.type)
  const urgent = v.priority === "URGENT"
  const story = v.story
  const name = requestName(v)
  const subject = urgent
    ? `Visuals Request URGENT (${label}): ${name}`
    : `Visuals Request (${label}): ${name}`

  const noun = label.toLowerCase()
  const lead = story
    ? v.requestedBy
      ? `${v.requestedBy.name} requested a ${noun} for a story in the News Budget.`
      : `A ${noun} was requested for a story in the News Budget.`
    : v.requestedBy
      ? `${v.requestedBy.name} requested a ${noun} in the News Budget. It isn't attached to a story yet.`
      : `A ${noun} was requested in the News Budget. It isn't attached to a story yet.`

  const requestLink = `${APP_URL}/requests/${v.id}`
  const storyLink = story ? `${APP_URL}/stories/${story.id}` : null

  const rows = [...requestDetailRows(v, { alwaysPriority: false }), row("Editor", v.editor?.name)].filter(
    (r): r is Row => r !== null
  )

  const text =
    `${lead}\n\n` +
    (story ? `${story.slug}: ${story.budgetLine}\n\n` : "") +
    rows.map(rowText).join("\n") +
    `\n\nView the request: ${requestLink}` +
    (storyLink ? `\nView the story: ${storyLink}` : "")

  const html =
    `<p>${escapeHtml(lead)}</p>` +
    (story ? `<p><strong>${escapeHtml(story.slug)}:</strong> ${escapeHtml(story.budgetLine)}</p>` : "") +
    rows.map((r) => `<p><strong>${escapeHtml(r.label)}:</strong> ${r.html}</p>`).join("") +
    `<p><a href="${requestLink}">View the request in the News Budget</a>` +
    (storyLink ? ` · <a href="${storyLink}">View the story</a>` : "") +
    `</p>`

  return { subject, text, html }
}

// ─── Story-delete assignee notice ─────────────────────────────────────────────

/** A visual whose assignee should hear that its story was deleted: ASSIGNED or IN_PROGRESS only. */
export interface DeletedStoryNotice {
  /** The visual's id: an IN_PROGRESS one survives as unplaced, and its notice links to its request page. */
  id: string
  type: string
  status: string
  person: (NotifiablePerson & { name: string }) | null
  story: { id: string; slug: string; budgetLine: string }
  /**
   * Kept (unplaced) rather than deleted with the story. IN_PROGRESS always is;
   * an ASSIGNED request is when it has uploaded footage (decision 8).
   */
  kept?: boolean
}

/** Statuses whose assignee gets a notice. REQUESTED has no assignee; the rest are credits or over. */
export const STORY_DELETE_NOTICE_STATUSES: readonly string[] = ["ASSIGNED", "IN_PROGRESS"]

/** One visual's line in a notice; `href` is set when there's somewhere to go (the request page). */
export interface NoticeLine {
  text: string
  href?: string
}

/** One recipient's notice: every line is one of their visuals on the deleted story. */
export interface StoryDeletedGroup {
  email: string
  name: string
  story: { id: string; slug: string; budgetLine: string }
  lines: NoticeLine[]
}

/** How a deleted story's sender is described in the notice. */
export const PURGE_ACTOR = "the nightly purge of stories shelved more than 90 days"

function noticeLine(n: DeletedStoryNotice): NoticeLine | null {
  const label = typeLabel(n.type)
  switch (n.status) {
    case "ASSIGNED":
      // A request with uploaded footage is kept, unplaced, so the footage isn't lost with the story.
      if (n.kept) {
        return {
          text: `${label} (assigned): the request was kept, with its uploaded footage, and is now unplaced. Attach it to another story from its request page:`,
          href: `${APP_URL}/requests/${n.id}`,
        }
      }
      return { text: `${label} (assigned): this assignment was removed with the story.` }
    case "IN_PROGRESS":
      // The visual survives unplaced (storyId = null); its request page is
      // where it gets attached to another story.
      return {
        text: `${label} (in progress): your visual was kept and is now unplaced. Attach it to another story from its request page:`,
        href: `${APP_URL}/requests/${n.id}`,
      }
    default:
      return null
  }
}

/**
 * Group the notices by recipient: one email per active staffer (notifiableEmail
 * rule), even if they hold several visuals on the story, keyed by lower-cased
 * email. Rows with no assignee, a non-notifiable assignee, or a status outside
 * STORY_DELETE_NOTICE_STATUSES are dropped. Rows from several stories (the
 * purge cron) make one group per person *per story*.
 */
export function storyDeletedNotices(notices: DeletedStoryNotice[]): StoryDeletedGroup[] {
  const groups = new Map<string, StoryDeletedGroup>()
  for (const n of notices) {
    const line = noticeLine(n)
    const email = notifiableEmail(n.person)
    if (!line || !email || !n.person) continue
    const key = `${email.toLowerCase()}|${n.story.id}`
    let group = groups.get(key)
    if (!group) {
      group = { email, name: n.person.name, story: n.story, lines: [] }
      groups.set(key, group)
    }
    group.lines.push(line)
  }
  return Array.from(groups.values())
}

/**
 * The notice for one recipient. `deletedBy` is the session user's name for a
 * manual delete, or PURGE_ACTOR for the cron. No link to the story (it's
 * gone); an in-progress visual's line links to its request page.
 */
export function storyDeletedEmail(group: StoryDeletedGroup, deletedBy: string): EmailContent {
  const subject = `Visuals Request: story deleted: ${group.story.slug}`
  const lead = "A story you have a visual assignment on was deleted from the News Budget."

  const text =
    `${lead}\n\n` +
    `${group.story.slug}: ${group.story.budgetLine}\n\n` +
    `Your visuals on it:\n` +
    group.lines.map((l) => `- ${l.text}${l.href ? ` ${l.href}` : ""}`).join("\n") +
    `\n\nDeleted by: ${deletedBy}`

  const html =
    `<p>${escapeHtml(lead)}</p>` +
    `<p><strong>${escapeHtml(group.story.slug)}:</strong> ${escapeHtml(group.story.budgetLine)}</p>` +
    `<p><strong>Your visuals on it:</strong></p>` +
    `<ul>${group.lines
      .map((l) => `<li>${escapeHtml(l.text)}${l.href ? ` <a href="${escapeHtml(l.href)}">${escapeHtml(l.href)}</a>` : ""}</li>`)
      .join("")}</ul>` +
    `<p><strong>Deleted by:</strong> ${escapeHtml(deletedBy)}</p>`

  return { subject, text, html }
}

// ─── Footage deletion warning (docs/video-edit-requests.md §8) ────────────────

/** What the warning email needs: the request, its delete date and its footage. */
export interface FootageWarningInput {
  id: string
  type: string
  description: string | null
  videoHeadline?: string | null
  story: { id: string; slug: string; budgetLine: string } | null
  footageDeleteAfter: Date
  /** Finished files not deleted, and their total size. */
  files: number
  bytes: number
}

/**
 * Who gets the warning: the assignee, when they can be emailed (active staff,
 * notifiableEmail()); otherwise the Video desk list, so an unassigned request,
 * or one whose assignee has left, still reaches someone. Empty when neither
 * has an address: the cron reports that as a failed warning.
 */
export function footageWarningRecipients(
  assignee: NotifiablePerson | null,
  deskList: readonly string[],
): { to: string[]; via: "assignee" | "desk" | null } {
  const email = notifiableEmail(assignee)
  if (email) return { to: [email], via: "assignee" }
  if (deskList.length > 0) return { to: [...deskList], via: "desk" }
  return { to: [], via: null }
}

/**
 * The warning sent before a closed request's footage is deleted. Its link
 * opens the request page with ?keep=1, which points at the Keep 30 more days
 * button. The link itself never extends anything: mail scanners (Safe Links)
 * open every link in an email.
 */
export function footageWarningEmail(v: FootageWarningInput, now: Date): EmailContent {
  const label = typeLabel(v.type)
  const days = daysUntil(v.footageDeleteAfter, now)
  const when = days === 0 ? "today" : days === 1 ? "in 1 day" : `in ${days} days`
  const subject = `Visuals Request footage deleted ${when} (${label}): ${requestName(v)}`
  const date = footageDateLabel(v.footageDeleteAfter)
  const size = `${v.files} ${v.files === 1 ? "file" : "files"}, ${formatBytes(v.bytes)}`
  const lead = `The footage uploaded to a ${label.toLowerCase()} request will be deleted from the News Budget on ${date}.`
  const keepLink = `${APP_URL}/requests/${v.id}?keep=1`
  const keep =
    "Download anything you still need before then. To keep it longer, open the request and choose Keep 30 more days."
  const rows = [row("Footage", size), row("Deleted on", date)].filter((r): r is Row => r !== null)

  const text =
    `${lead}\n\n` +
    (v.story ? `${v.story.slug}: ${v.story.budgetLine}\n\n` : `${requestDisplayName(v)}\n\n`) +
    rows.map(rowText).join("\n") +
    `\n\n${keep}\n\nOpen the request: ${keepLink}`
  const html =
    `<p>${escapeHtml(lead)}</p>` +
    (v.story
      ? `<p><strong>${escapeHtml(v.story.slug)}:</strong> ${escapeHtml(v.story.budgetLine)}</p>`
      : `<p>${escapeHtml(requestDisplayName(v))}</p>`) +
    rows.map((r) => `<p><strong>${escapeHtml(r.label)}:</strong> ${r.html}</p>`).join("") +
    `<p>${escapeHtml(keep)}</p>` +
    `<p><a href="${keepLink}">Open the request in the News Budget</a></p>`
  return { subject, text, html }
}

// ─── Requester notice (decline / delivery) ────────────────────────────────────

/** The outcomes the requester hears about (slice 3, decision 2). Assignment and progress send nothing. */
export const REQUESTER_NOTICE_STATUSES: readonly string[] = ["DECLINED", "DELIVERED"]

/** A person as the recipient rules see them: their Person id plus the notifiableEmail() fields. */
export interface NoticePerson extends NotifiablePerson {
  id: string
}

/** Who hears that a request was declined or delivered; null means that email isn't sent. */
export interface OutcomeNoticeRecipients {
  requester: string | null
  /** The request's editor (Ryan, Dec 2), with the requester's rules. */
  editor: string | null
}

/** Lower-cased, for comparing addresses. */
const emailKey = (email: string) => email.trim().toLowerCase()

/**
 * Who to tell that a request was declined or delivered: the requester and the
 * editor, each through notifiableEmail() (active staff with an email), unless
 * they made the change themselves. An editor who is also the requester, or
 * shares their address, gets the requester's email only. `actorPersonId` is
 * the session's personId (null for an unlinked account, which never matches).
 */
export function outcomeNoticeRecipients(
  v: { requestedBy: NoticePerson | null; editor: NoticePerson | null },
  actorPersonId: string | null,
): OutcomeNoticeRecipients {
  const isActor = (p: { id: string }) => actorPersonId !== null && p.id === actorPersonId
  const requester = v.requestedBy && !isActor(v.requestedBy) ? notifiableEmail(v.requestedBy) : null
  let editor =
    v.editor && !isActor(v.editor) && v.editor.id !== v.requestedBy?.id ? notifiableEmail(v.editor) : null
  if (editor && requester && emailKey(editor) === emailKey(requester)) editor = null
  return { requester, editor }
}

/** Who a requester-side email is written to: the requester ("your request") or the editor. */
export type RequesterSideAudience = "requester" | "editor"

/** What the requester's decline/delivery email needs. */
export interface RequesterNoticeInput extends VideoEditFields {
  id: string
  type: string
  status: string
  description: string | null
  declineReason: string | null
  /** "Link to the finished work", in the delivered email when set. */
  deliveredUrl?: string | null
  /** The requester's own links, read through visualLinks() (legacy dataUrl as fallback). */
  links?: readonly string[] | null
  dataUrl?: string | null
  story: { id: string; slug: string; budgetLine: string } | null
  /** The assignee: on delivery, who delivered it (the credit). */
  person: { name: string } | null
  /** Who made the change, for "declined by". */
  actorName: string
  /** Named in the editor's email, which isn't about their own request. */
  requestedBy?: { name: string } | null
  /** Uploaded footage (footageSummary()), a row on a Video edit. */
  footage?: FootageSummary | null
}

/**
 * The requester's email when their request is declined (with the reason) or
 * delivered, or the editor's copy (`audience: "editor"`), worded as a request
 * they're the editor on and naming who filed it. Same shape as the desk email:
 * subject names the story slug, or the description for a standalone request;
 * links to the request page and, for a story request, the story. Returns null
 * for any other status.
 */
export function requesterNoticeEmail(
  v: RequesterNoticeInput,
  audience: RequesterSideAudience = "requester",
): EmailContent | null {
  if (!REQUESTER_NOTICE_STATUSES.includes(v.status)) return null
  const label = typeLabel(v.type)
  const noun = label.toLowerCase()
  const delivered = v.status === "DELIVERED"
  const name = requestName(v)
  const subject = delivered
    ? `Visuals Request delivered (${label}): ${name}`
    : `Visuals Request declined (${label}): ${name}`

  const editor = audience === "editor"
  const yourRequest = editor ? `A ${noun} request you're the editor on` : `Your ${noun} request`
  const lead = delivered
    ? v.person
      ? `${yourRequest} was delivered by ${v.person.name}.`
      : `${yourRequest} was marked delivered.`
    : `${yourRequest} was declined by ${v.actorName}.`

  const requestLink = `${APP_URL}/requests/${v.id}`
  const storyLink = v.story ? `${APP_URL}/stories/${v.story.id}` : null

  const rows: Row[] = [
    delivered ? linkRow(deliveredLinkRowLabel(v.type), v.deliveredUrl) : null,
    row(editor ? "What's needed" : "You asked for", v.description),
    editor ? row("Requested by", v.requestedBy?.name) : null,
    linksRow(v),
    ...videoEditRows(v),
    delivered ? null : row("Reason", v.declineReason),
  ].filter((r): r is Row => r !== null)

  const closing = delivered
    ? v.story
      ? null
      : "It isn't attached to a story yet. Attach it to one from its request page."
    : "If you still need it, talk to the visuals desk or file a new request."

  const text =
    `${lead}\n\n` +
    (v.story ? `${v.story.slug}: ${v.story.budgetLine}\n\n` : "") +
    rows.map(rowText).join("\n") +
    (closing ? `\n\n${closing}` : "") +
    `\n\nView the request: ${requestLink}` +
    (storyLink ? `\nView the story: ${storyLink}` : "")

  const html =
    `<p>${escapeHtml(lead)}</p>` +
    (v.story ? `<p><strong>${escapeHtml(v.story.slug)}:</strong> ${escapeHtml(v.story.budgetLine)}</p>` : "") +
    rows.map((r) => `<p><strong>${escapeHtml(r.label)}:</strong> ${r.html}</p>`).join("") +
    (closing ? `<p>${escapeHtml(closing)}</p>` : "") +
    `<p><a href="${requestLink}">View the request in the News Budget</a>` +
    (storyLink ? ` · <a href="${storyLink}">View the story</a>` : "") +
    `</p>`

  return { subject, text, html }
}

// ─── Assignment notices (assign / claim / reassign) ───────────────────────────
//
// Added after slice 3 at the desk's request (Ryan, Dec 1): assigning a request
// emails the new assignee, the requester and, on a reassign, the previous
// assignee. Nothing on start or release. Calendar invites stay in slice 4.

/** A person as the assignment rule sees them. Same as NoticePerson; the old name is kept for callers. */
export type AssignNoticePerson = NoticePerson

/** Who gets which assignment email; null (or empty) means that email isn't sent. */
export interface AssignNoticeRecipients {
  /** "assigned to you": the new assignee, unless they assigned themselves (a claim). */
  assignee: string | null
  /** "assigned": the requester, unless they made the change, are the new assignee, or are the previous one. */
  requester: string | null
  /** "assigned", editor's copy: the requester's rules, and skipped when they're also the requester. */
  editor: string | null
  /** "reassigned": the previous assignee on a reassign, unless they made the change. */
  previousAssignee: string | null
  /** "assigned", the Notify on assignment list: one email to whoever is left on it. */
  desk: string[]
}

/** The Notify on assignment list, and every address of the person who made the change. */
export interface AssignDeskInput {
  /** assignmentListRecipients() of the routing rows. */
  list: readonly string[]
  /** The actor's Person email and login email: any address that belongs to them. */
  actorEmails: readonly (string | null | undefined)[]
}

/**
 * Who to email when a request gets a new assignee (REQUESTED → ASSIGNED, a
 * claim, or a reassign). Every person goes through notifiableEmail(), and
 * nobody is emailed about a change they made: `actorPersonId` is the session's
 * personId (null for an unlinked account, which never matches).
 *
 * The requester is also skipped when they're the previous assignee: their
 * "reassigned" email already says who has it now, so one email covers both.
 * The editor (Ryan, Dec 2) follows the requester's rules and is skipped when
 * they're the requester. Then, so no one gets two emails about one change,
 * each address is kept only the first time it appears, in this order:
 * assignee, previous assignee, requester, editor, then the Notify on
 * assignment list, which also drops every address of the actor.
 */
export function assignNoticeRecipients(
  v: {
    requestedBy: NoticePerson | null
    editor?: NoticePerson | null
    assignee: NoticePerson
    previousAssignee: NoticePerson | null
  },
  actorPersonId: string | null,
  desk: AssignDeskInput = { list: [], actorEmails: [] },
): AssignNoticeRecipients {
  const isActor = (p: { id: string }) => actorPersonId !== null && p.id === actorPersonId
  const { requestedBy, assignee } = v
  const editorPerson = v.editor ?? null
  // A "previous" assignee who is the new one isn't a reassign.
  const previous = v.previousAssignee && v.previousAssignee.id !== assignee.id ? v.previousAssignee : null
  // The requester's rules, shared with the editor.
  const requesterSide = (p: NoticePerson | null) =>
    !p || isActor(p) || p.id === assignee.id || p.id === previous?.id ? null : notifiableEmail(p)

  const used = new Set<string>()
  const once = (email: string | null) => {
    if (!email || used.has(emailKey(email))) return null
    used.add(emailKey(email))
    return email
  }

  const out = {
    assignee: once(isActor(assignee) ? null : notifiableEmail(assignee)),
    previousAssignee: once(!previous || isActor(previous) ? null : notifiableEmail(previous)),
    requester: once(requesterSide(requestedBy)),
    editor: once(editorPerson && editorPerson.id !== requestedBy?.id ? requesterSide(editorPerson) : null),
  }

  const actorAddresses = new Set(desk.actorEmails.filter((e): e is string => !!e).map(emailKey))
  const deskList = desk.list.filter((e) => !actorAddresses.has(emailKey(e))).map(once).filter((e): e is string => e !== null)

  return { ...out, desk: deskList }
}

/** What the assignment emails need: the request, its story, the people's names and who made the change. */
export interface AssignNoticeInput extends RequestDetails {
  id: string
  story: { id: string; slug: string; budgetLine: string } | null
  requestedBy: { name: string } | null
  /** Shown in the assignee's and the desk's email when the request has one. */
  editor?: { name: string } | null
  /**
   * The desk's note for the photographer and reporter (Ryan, Dec 2), as saved
   * with this assignment. A "Desk note" row in the assignee, requester, editor
   * and Notify on assignment emails; left out when blank, and never in the
   * previous assignee's.
   */
  deskNote?: string | null
  assignee: { id: string; name: string }
  /** Who made the change, and their Person id (null when unlinked): a claim is actor = assignee. */
  actor: { personId: string | null; name: string }
}

/** The "Desk note" row: escaped, newlines as <br> (row() does both); null when there's no note. */
function deskNoteRow(v: { deskNote?: string | null }): Row | null {
  return row("Desk note", v.deskNote?.trim() || null)
}

function isClaim(v: AssignNoticeInput): boolean {
  return v.actor.personId !== null && v.actor.personId === v.assignee.id
}

/**
 * The new assignee's email: who assigned it and the full request, as the desk
 * saw it when it was filed (with Priority always shown and the requester named).
 */
export function assigneeNoticeEmail(v: AssignNoticeInput): EmailContent {
  const label = typeLabel(v.type)
  const noun = label.toLowerCase()
  // Urgent goes right after the prefix, as in the desk email, so inbox rules still match.
  const urgent = v.priority === "URGENT" ? " URGENT" : ""
  const subject = `Visuals Request${urgent} assigned to you (${label}): ${requestName(v)}`
  const lead =
    `${v.actor.name} assigned you a ${noun} request in the News Budget.` +
    (v.story ? "" : " It isn't attached to a story yet.")
  const rows = [
    deskNoteRow(v),
    ...requestDetailRows(v, { alwaysPriority: true }),
    row("Requested by", v.requestedBy?.name),
    row("Editor", v.editor?.name),
  ].filter((r): r is Row => r !== null)
  return { subject, ...noticeBody(lead, v.story, rows, null, v.id) }
}

/**
 * The requester's email: who has their request now, and who assigned it unless
 * it was claimed. The editor's copy (`audience: "editor"`) says it's a request
 * they're the editor on and names who filed it. Same subject either way.
 */
export function requesterAssignedEmail(v: AssignNoticeInput, audience: RequesterSideAudience = "requester"): EmailContent {
  const label = typeLabel(v.type)
  const noun = label.toLowerCase()
  const subject = `Visuals Request assigned (${label}): ${requestName(v)}`
  const editor = audience === "editor"
  const theRequest = editor ? `a ${noun} request you're the editor on` : `your ${noun} request`
  const lead = isClaim(v)
    ? `${v.assignee.name} picked up ${theRequest}.`
    : `${v.actor.name} assigned ${theRequest} to ${v.assignee.name}.`
  const rows = [
    deskNoteRow(v),
    row(editor ? "What's needed" : "You asked for", v.description),
    editor ? row("Requested by", v.requestedBy?.name) : null,
    linksRow(v),
    ...videoEditRows(v),
  ].filter((r): r is Row => r !== null)
  return { subject, ...noticeBody(lead, v.story, rows, null, v.id) }
}

/**
 * The Notify on assignment list's email (Ryan, Dec 2): who has the request and
 * who assigned or claimed it, with what's needed and who's on it. Same subject
 * as the requester's, so the desk's inbox rules file both.
 */
export function deskAssignedEmail(v: AssignNoticeInput): EmailContent {
  const label = typeLabel(v.type)
  const noun = label.toLowerCase()
  const subject = `Visuals Request assigned (${label}): ${requestName(v)}`
  const lead =
    (isClaim(v)
      ? `${v.assignee.name} claimed a ${noun} request.`
      : `${v.actor.name} assigned a ${noun} request to ${v.assignee.name}.`) +
    (v.story ? "" : " It isn't attached to a story yet.")
  const rows = [
    deskNoteRow(v),
    row("What's needed", v.description),
    ...videoEditRows(v),
    row("Requested by", v.requestedBy?.name),
    row("Editor", v.editor?.name),
  ].filter((r): r is Row => r !== null)
  return { subject, ...noticeBody(lead, v.story, rows, null, v.id) }
}

/** The previous assignee's email on a reassign: it's someone else's now; nothing for them to do. */
export function previousAssigneeEmail(v: AssignNoticeInput): EmailContent {
  const label = typeLabel(v.type)
  const noun = label.toLowerCase()
  const subject = `Visuals Request reassigned (${label}): ${requestName(v)}`
  const lead = isClaim(v)
    ? `A ${noun} request assigned to you was taken over by ${v.assignee.name}.`
    : `${v.actor.name} reassigned a ${noun} request you had to ${v.assignee.name}.`
  const rows = [row("What's needed", whatsNeeded(v))].filter((r): r is Row => r !== null)
  return { subject, ...noticeBody(lead, v.story, rows, "No action is needed from you.", v.id) }
}

// ─── Senders ──────────────────────────────────────────────────────────────────

/**
 * Tell each assignee of an ASSIGNED / IN_PROGRESS visual that its story was
 * deleted: one email per person per story. `deletedBy` is the session user's
 * name, or PURGE_ACTOR from the cron. Never throws — every send goes through
 * sendEmail() (which logs and returns false) under allSettled — so the API
 * route can fire-and-forget it and the cron can await it safely. Returns the
 * number of emails that were sent.
 */
export async function notifyVisualAssigneesOfStoryDelete(
  notices: DeletedStoryNotice[],
  deletedBy: string,
): Promise<number> {
  const groups = storyDeletedNotices(notices)
  if (groups.length === 0) return 0
  const results = await Promise.allSettled(
    groups.map((group) => sendEmail({ to: [group.email], ...storyDeletedEmail(group, deletedBy) }))
  )
  return results.filter((r) => r.status === "fulfilled" && r.value).length
}
