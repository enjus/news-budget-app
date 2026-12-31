// Visual requests (issue #23, slice 1): permissions, assignment and the data-link
// check for Visual rows. Pure functions only — see docs/visual-requests-slice-1.md.
// The status sets and transition table are in ./visual-statuses (re-exported here).
import { canCreateContent, hasAdminAccess, hasElevatedAccess } from "./utils"
import { OPEN_REQUEST_STATUSES, canTransition, isAttachableStatus, isTerminalStatus } from "./visual-statuses"
import { visualTypeLabel } from "./visual-types"

export * from "./visual-statuses"

// ─── Permissions ──────────────────────────────────────────────────────────────

export type VisualAction =
  | "update"   // edit details (type, description, notes, links, …)
  | "assign"   // set or change personId (pass the target: non-elevated users may only claim for themselves)
  | "advance"  // → IN_PROGRESS, → DELIVERED
  | "decline"
  | "cancel"
  | "delete"
  | "attach"   // set, change or clear storyId (attach a request to a story, move it, or unattach it)
  | "release"  // ASSIGNED → REQUESTED: the assignee hands it back to the queue
  | "deskNote" // set or edit the desk note (Ryan, Dec 2): the desk or the assignee, until finished
  | "deliveredLink" // add or fix the finished-work link on a DELIVERED request (Dec 22)
  // Footage on a Video edit request (docs/video-edit-requests.md §5). These read
  // the target's optional type, editorId and footage dates.
  | "upload"          // start an upload (the caller also checks uploads are enabled)
  | "downloadFootage" // one file (pass it) or Download all (don't)
  | "deleteFile"      // pass the file: its uploader may delete it too
  | "extendFootage"   // "Keep 30 more days" on a closed request

export interface VisualActor {
  role: string
  /** `session.user.personId` — null when the account isn't linked to a Person. */
  personId: string | null
}

/** The fields of a Visual the permission rules read. */
export interface VisualPermissionTarget {
  status: string
  personId: string | null
  requestedById: string | null
  /** Read by the footage actions only. Missing means "no": no type isn't a Video edit, no editorId isn't the editor. */
  type?: string
  editorId?: string | null
  footageDeleteAfter?: Date | string | null
  footageDeletedAt?: Date | string | null
}

/** One uploaded file, as "downloadFootage" (a single file) and "deleteFile" read it. */
export interface FootageFileTarget {
  uploadedById: string | null
  /** UPLOADING | COMPLETE */
  status: string
  deletedAt: Date | string | null
}

/**
 * Who may do what to a visual. PLANNED rows keep today's rules: any content
 * creator can edit or delete them (that is how "Add" and its remove button work).
 * REQUESTED and later follow the issue's permissions table, plus self-claim
 * (Ryan, Nov 17). Doesn't check whether the *transition* is legal — pair with
 * canTransition().
 *
 * `targetPersonId` is who an "assign" would assign, and is ignored otherwise.
 * Elevated roles may assign anyone. Anyone else may only *claim*: assign an
 * unassigned REQUESTED request to themselves. So a non-elevated assignee can't
 * hand a request to a colleague; they release it instead.
 *
 * "downloadFootage" and "deleteFile" take the file instead: downloading one
 * file needs it finished and not deleted, and its uploader may delete it.
 */
export function canActOnVisual(
  actor: VisualActor,
  visual: VisualPermissionTarget,
  action: "downloadFootage" | "deleteFile",
  file?: FootageFileTarget,
): boolean
export function canActOnVisual(
  actor: VisualActor,
  visual: VisualPermissionTarget,
  action: VisualAction,
  targetPersonId?: string | null,
): boolean
export function canActOnVisual(
  actor: VisualActor,
  visual: VisualPermissionTarget,
  action: VisualAction,
  extra?: string | null | FootageFileTarget,
): boolean {
  if (!canCreateContent(actor.role)) return false
  const targetPersonId = typeof extra === "string" || extra === null ? extra : undefined
  const file = typeof extra === "object" && extra !== null ? extra : undefined

  if (visual.status === "PLANNED") {
    return action === "update" || action === "assign" || action === "delete"
  }

  const isAssignee = actor.personId !== null && visual.personId === actor.personId
  const isRequester = actor.personId !== null && visual.requestedById === actor.personId
  const isEditor = actor.personId !== null && visual.editorId === actor.personId

  switch (action) {
    case "update":
      // A finished request's details are the record of what was asked: locked
      // once DELIVERED, DECLINED or CANCELED. Attaching is a separate action
      // and still works on a DELIVERED request.
      return !isTerminalStatus(visual.status) && (isRequester || hasElevatedAccess(actor.role))
    case "assign":
      if (hasElevatedAccess(actor.role)) return true
      return (
        actor.personId !== null &&
        targetPersonId === actor.personId &&
        visual.status === "REQUESTED" &&
        visual.personId === null
      )
    case "release":
      // The assignee only, and only before work starts. A desk editor who isn't
      // the assignee reassigns instead.
      return isAssignee && visual.status === "ASSIGNED"
    case "advance":
      return isAssignee || hasElevatedAccess(actor.role)
    case "decline":
      return hasElevatedAccess(actor.role)
    case "cancel":
      return isRequester || hasAdminAccess(actor.role)
    case "delete":
      return hasAdminAccess(actor.role) && isTerminalStatus(visual.status)
    case "attach":
      // The assignee is included: the photographer often knows where the work ended up.
      return isAttachableStatus(visual.status) && (isRequester || isAssignee || hasElevatedAccess(actor.role))
    case "deskNote":
      // The desk's note for the photographer and reporter. Elevated roles (who
      // assign) and the current assignee may edit it; the requester may not,
      // since it's the desk's word, not theirs. Locked once the request is
      // finished, like the other details.
      return !isTerminalStatus(visual.status) && (isAssignee || hasElevatedAccess(actor.role))
    case "deliveredLink":
      // The link to the finished work, added or fixed after delivery
      // (docs/video-edit-requests.md §4): whoever delivered it, or the desk.
      // Exempt from the finished-request lock, like attach. Setting it while
      // marking delivered is part of "advance", not this.
      return visual.status === "DELIVERED" && (isAssignee || hasElevatedAccess(actor.role))
    case "upload":
      // Video edit only (decision 3), until the request is finished (decision 14).
      return (
        visual.type === "VIDEO" &&
        (OPEN_REQUEST_STATUSES as readonly string[]).includes(visual.status) &&
        (isRequester || isEditor || isAssignee || hasElevatedAccess(actor.role))
      )
    case "downloadFootage":
      // Narrower than the request, which anyone signed in can read (decision 5):
      // the people on it and the desk. Any status, until the purge.
      if (visual.footageDeletedAt) return false
      if (file && (file.deletedAt || file.status !== "COMPLETE")) return false
      return isRequester || isEditor || isAssignee || hasElevatedAccess(actor.role)
    case "deleteFile": {
      // Decision 14. Locked once finished: the retention purge takes it from there.
      if (isTerminalStatus(visual.status) || file?.deletedAt) return false
      const isUploader = actor.personId !== null && file?.uploadedById === actor.personId
      return isUploader || isAssignee || hasElevatedAccess(actor.role)
    }
    case "extendFootage":
      // "Keep 30 more days" (§8): closed, a delete date set, not yet deleted.
      return (
        isTerminalStatus(visual.status) &&
        !!visual.footageDeleteAfter &&
        !visual.footageDeletedAt &&
        (isAssignee || hasElevatedAccess(actor.role))
      )
  }
}

/** Whether the actor can assign this request to themselves: unassigned, REQUESTED, and a linked Person. */
export function canClaimVisual(actor: VisualActor, visual: VisualPermissionTarget): boolean {
  return (
    actor.personId !== null &&
    visual.status === "REQUESTED" &&
    visual.personId === null &&
    canActOnVisual(actor, visual, "assign", actor.personId)
  )
}

/**
 * The `where` for the PATCH route's guarded write: the row must still have the
 * status, assignee and story the route validated against. Two people claiming
 * the same request both validate against (REQUESTED, no assignee); the first
 * write changes both, so the second matches nothing and gets a 409. Same for
 * racing transitions, reassignments and attaches.
 */
export function visualPatchGuard(existing: { id: string; status: string; personId: string | null; storyId: string | null }) {
  return { id: existing.id, status: existing.status, personId: existing.personId, storyId: existing.storyId }
}

/** What a PATCH's `storyId` does to a request: nothing, attach, move, unattach, or a refusal. */
export type StoryChange =
  | { kind: "none" }
  | { kind: "attach" | "move"; storyId: string }
  | { kind: "unattach" }
  | { kind: "refused"; error: string }

/**
 * Reads a PATCH's `storyId` against the row: undefined or the story it's
 * already on is "none"; a story id is "attach" (from standalone) or "move";
 * null on an attached request is "unattach" (Dec 16, reversing slice 3
 * decision 4: a request put on the wrong story had nowhere to go when the
 * right story didn't exist yet). All three need the "attach" permission and
 * an attachable status before and after the same PATCH, so declined and
 * canceled requests can neither go on a story nor come off one. The caller
 * still checks canActOnVisual(…, "attach") and, for attach/move, that the
 * target story exists and isn't shelved.
 */
export function storyChange(
  existing: { status: string; storyId: string | null },
  storyId: string | null | undefined,
  statusAfter: string = existing.status,
): StoryChange {
  if (storyId === undefined || storyId === existing.storyId) return { kind: "none" }
  const kind = storyId === null ? "unattach" : existing.storyId ? "move" : "attach"
  if (!isAttachableStatus(existing.status) || !isAttachableStatus(statusAfter)) {
    return {
      kind: "refused",
      error:
        kind === "unattach"
          ? "A declined or canceled request can't be unattached from its story"
          : "A declined or canceled request can't be attached to a story",
    }
  }
  return storyId === null ? { kind: "unattach" } : { kind: kind as "attach" | "move", storyId }
}

/** The action buttons a request's page can show, in display order. */
export type VisualButton =
  | "assign"   // Assign (REQUESTED) or Reassign (ASSIGNED): the person picker, elevated only
  | "claim"    // assign an unassigned REQUESTED request to yourself
  | "start"    // ASSIGNED → IN_PROGRESS
  | "deliver"  // IN_PROGRESS → DELIVERED
  | "release"  // ASSIGNED → REQUESTED, by the assignee
  | "decline"
  | "cancel"
  | "edit"
  | "deskNote" // Add / Edit desk note
  | "deliveredLink" // Add / Edit finished link, on a DELIVERED request
  | "attach"   // Attach to story, or Change story (move or unattach) when it has one
  | "delete"
  // In the Footage section, not the action row (docs/video-edit-requests.md §5–§6):
  | "upload"       // the uploader; the page also needs uploads switched on
  | "downloadAll"  // Download all, and the per-file links (each file still checked by footageFileActions)
  | "extendFootage" // Keep 30 more days, on a closed request whose footage has a delete date

/**
 * Which buttons to show this actor on a request: each is canActOnVisual() and,
 * for a status change, canTransition(), so the UI offers exactly what the
 * PATCH/DELETE routes would accept. PLANNED rows are credits with no request
 * page, so they get nothing here. The server still checks every action itself.
 */
export function availableVisualActions(actor: VisualActor, visual: VisualPermissionTarget): VisualButton[] {
  if (visual.status === "PLANNED") return []
  const can = (action: VisualAction) => canActOnVisual(actor, visual, action)
  const buttons: VisualButton[] = []
  // With no target, "assign" is only true for elevated roles: the picker can name anyone.
  if (can("assign") && (visual.status === "REQUESTED" || visual.status === "ASSIGNED")) buttons.push("assign")
  if (canClaimVisual(actor, visual)) buttons.push("claim")
  if (can("advance") && canTransition(visual.status, "IN_PROGRESS")) buttons.push("start")
  if (can("advance") && canTransition(visual.status, "DELIVERED")) buttons.push("deliver")
  if (can("release") && canTransition(visual.status, "REQUESTED")) buttons.push("release")
  if (can("decline") && canTransition(visual.status, "DECLINED")) buttons.push("decline")
  if (can("cancel") && canTransition(visual.status, "CANCELED")) buttons.push("cancel")
  if (can("update")) buttons.push("edit")
  if (can("deskNote")) buttons.push("deskNote")
  if (can("deliveredLink")) buttons.push("deliveredLink")
  if (can("attach")) buttons.push("attach")
  if (can("delete")) buttons.push("delete")
  // Footage lives only on Video edit requests (decision 3; a type change away is refused while files exist).
  if (visual.type === "VIDEO") {
    if (can("upload")) buttons.push("upload")
    if (can("downloadFootage")) buttons.push("downloadAll")
    if (can("extendFootage")) buttons.push("extendFootage")
  }
  return buttons
}

/** What the viewer can do with one footage file on a request's page. */
export interface FootageFileActions {
  download: boolean
  delete: boolean
}

/**
 * The per-file links in the Footage section: Download for a finished file the
 * viewer may download, Delete for a finished file they may delete. An
 * unfinished upload has neither here: its uploader cancels it from the
 * upload's own row, and the nightly cron clears abandoned ones.
 */
export function footageFileActions(
  actor: VisualActor,
  visual: VisualPermissionTarget,
  file: FootageFileTarget,
): FootageFileActions {
  const finished = file.status === "COMPLETE" && !file.deletedAt
  return {
    download: finished && canActOnVisual(actor, visual, "downloadFootage", file),
    delete: finished && canActOnVisual(actor, visual, "deleteFile", file),
  }
}

// ─── Assignment ───────────────────────────────────────────────────────────────

export type Assignable = { ok: true } | { ok: false; error: string }

/**
 * Whether a looked-up Person may be assigned a visual. Takes the result of the
 * lookup (null when the id matched nobody) so the route can show a clear 400.
 * Inactive people are hidden from pickers for new assignments, so the API
 * refuses them too.
 */
export function canBeAssigned(person: { isActive: boolean } | null | undefined): Assignable {
  if (!person) return { ok: false, error: "That person doesn't exist, so they can't be assigned" }
  if (!person.isActive) return { ok: false, error: "That person is inactive, so they can't be assigned new work" }
  return { ok: true }
}

/**
 * Whether a person can be set as a request's editor (Ryan, Dec 2): the same
 * checks as canBeAssigned (exists, active), worded for the editor. Only a
 * *new* editor is checked, so an editor who has since been deactivated stays on
 * the request when other details are edited.
 */
export function canBeRequestEditor(person: { isActive: boolean } | null | undefined): Assignable {
  if (!person) return { ok: false, error: "That editor doesn't exist" }
  if (!person.isActive) return { ok: false, error: "That person is inactive, so they can't be the editor on a request" }
  return { ok: true }
}

/** A story assignment, as far as picking a request's default editor cares. */
export interface EditorCandidate {
  role: string
  /** Null for a one-time guest, who can't be a request's editor. */
  personId: string | null
  person?: { isActive: boolean } | null
}

/**
 * The editor a new request on a story starts with: the person on the story's
 * first EDITOR assignment (in the order given), skipping anyone inactive, who
 * couldn't be saved as editor, and any guest. Null when there's none; the picker starts blank.
 */
export function defaultRequestEditorId(assignments: readonly EditorCandidate[] | null | undefined): string | null {
  const editor = (assignments ?? []).find((a) => a.role === "EDITOR" && a.personId && a.person?.isActive !== false)
  return editor?.personId ?? null
}

// ─── Desk note ────────────────────────────────────────────────────────────────

/** Longest desk note, in characters after trimming. */
export const DESK_NOTE_MAX = 1000

/** What to store for a desk note from a parsed body: trimmed, and blank becomes null (no note). */
export function normalizeDeskNote(input: string | null | undefined): string | null {
  const trimmed = (input ?? "").trim()
  return trimmed === "" ? null : trimmed
}

// ─── Data link ────────────────────────────────────────────────────────────────

export const DATA_URL_MAX_LENGTH = 2048

export type ParsedDataUrl = { ok: true; value: string | null } | { ok: false; error: string }

/**
 * Validates one of a request's links (parseVisualLinks runs it on each). A security check, not cosmetics:
 * "is it a URL" accepts `javascript:` links, which are unsafe as a clickable
 * href. Accepts only https with no embedded credentials; empty input becomes
 * `null`. `value` is the normalized href. Run it again before rendering.
 */
export function parseDataUrl(input: string | null | undefined): ParsedDataUrl {
  const trimmed = (input ?? "").trim()
  if (trimmed === "") return { ok: true, value: null }
  if (trimmed.length > DATA_URL_MAX_LENGTH) {
    return { ok: false, error: `Link must be ${DATA_URL_MAX_LENGTH} characters or fewer` }
  }
  // The scheme check is on the raw text: the URL parser forgives `https:host`
  // and `https:\\host`, which a person didn't mean as a link.
  if (!/^https:\/\//i.test(trimmed)) return { ok: false, error: "Link must start with https://" }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { ok: false, error: "Link is not a valid URL" }
  }
  if (url.protocol !== "https:") return { ok: false, error: "Link must start with https://" }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, error: "Link must not contain a username or password" }
  }
  return { ok: true, value: url.href }
}

// ─── Links ────────────────────────────────────────────────────────────────────

/** Most links one request can carry. */
export const VISUAL_LINKS_MAX = 5

export type ParsedVisualLinks =
  | { ok: true; value: string[] }
  /** `index` is the entry's position in the input (0-based), or null for a whole-list error. */
  | { ok: false; errors: { index: number | null; message: string }[] }

/**
 * Validates a request's "Links" list: blank entries are dropped, each of the
 * rest must pass parseDataUrl() (https only), and at most VISUAL_LINKS_MAX may
 * remain. A bad entry's message names its position as the person typed it
 * ("Link 2: …"), counting blanks, so it matches the form's rows. Returns the
 * normalized hrefs in order. Shared by the form and the API.
 */
export function parseVisualLinks(inputs: readonly (string | null | undefined)[]): ParsedVisualLinks {
  const value: string[] = []
  const errors: { index: number | null; message: string }[] = []
  inputs.forEach((input, index) => {
    const parsed = parseDataUrl(input)
    if (!parsed.ok) errors.push({ index, message: `Link ${index + 1}: ${parsed.error}` })
    else if (parsed.value !== null) value.push(parsed.value)
  })
  const filled = inputs.filter((i) => (i ?? "").trim() !== "").length
  if (filled > VISUAL_LINKS_MAX) {
    errors.unshift({ index: null, message: `A request can have up to ${VISUAL_LINKS_MAX} links` })
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value }
}

/**
 * The links to show for a visual: `links` when it has any, otherwise the
 * legacy single `dataUrl` (rows filed before multiple links existed), otherwise
 * none. Values are as stored: pass each through linkHref() before rendering
 * it as an href. Every place a request's links are shown reads them here.
 */
export function visualLinks(visual: { links?: readonly string[] | null; dataUrl?: string | null }): string[] {
  if (visual.links && visual.links.length > 0) return [...visual.links]
  const legacy = (visual.dataUrl ?? "").trim()
  return legacy ? [legacy] : []
}

/** The href to render for a stored link, or null to show it as plain text (it fails parseDataUrl()). */
export function linkHref(link: string): string | null {
  const parsed = parseDataUrl(link)
  return parsed.ok ? parsed.value : null
}

/**
 * The `links` a create or PATCH should write, from a parsed body: `links` when
 * sent; otherwise a legacy `dataUrl` (an older client mid-deploy) mapped into a
 * list, a cleared one to []; undefined when neither was sent (leave it alone).
 */
export function linksFromInput(input: { links?: string[]; dataUrl?: string | null }): string[] | undefined {
  if (input.links !== undefined) return input.links
  if (input.dataUrl !== undefined) return input.dataUrl ? [input.dataUrl] : []
  return undefined
}

// ─── Video edit requests ──────────────────────────────────────────────────────
// A VIDEO request is a "Video edit": the footage exists and the video team
// edits it (docs/video-edit-requests.md §2). Its extra fields are columns on
// Visual, null on every other type.

/** YouTube's title limit. */
export const VIDEO_HEADLINE_MAX = 100
/** YouTube's description limit. */
export const VIDEO_DESCRIPTION_MAX = 5000
export const VIDEO_CREDIT_MAX = 200

/** The Video edit columns, as a body or a row carries them. */
export interface VideoEditFields {
  videoHeadline?: string | null
  videoDescription?: string | null
  videoShotByRequester?: boolean | null
  videoCredit?: string | null
  videoSourceUrl?: string | null
  videoPermission?: boolean | null
  videoWithStory?: boolean | null
  videoEvergreen?: boolean | null
  footageUrl?: string | null
}

/** What the request rules read: the type, the description and the video fields, plus footage not in a column. */
export interface VideoEditInput extends VideoEditFields {
  type: string
  description?: string | null
  /** Uploaded files on the request (completed or still uploading). Zero until uploads exist. */
  fileCount?: number
  /** Filing only: the form will upload files right after the POST. */
  filesQueued?: boolean
}

/** A field a problem belongs to. `footage` is the "at least one source" rule, which spans several fields. */
export type VideoEditField = "description" | keyof VideoEditFields | "footage"

export interface VideoEditProblem {
  field: VideoEditField
  message: string
}

const isBlank = (s: string | null | undefined) => (s ?? "").trim() === ""
const trimOrNull = (s: string | null | undefined) => (isBlank(s) ? null : s!.trim())

/**
 * Every rule a request's details must meet, as per-field problems (empty when
 * it's fine). Used by requestVisualSchema on filing, by the PATCH against the
 * merged row, and by the form for inline errors.
 *
 * - "What do you need?" is required for every type except Video edit, where
 *   the suggested headline stands in for it (decision 2, Dec 22).
 * - Video edit: headline, description and the three yes/no answers are
 *   required. If the requester didn't shoot it: who to credit and the
 *   written-permission checkbox are required, and the online link is optional.
 * - Footage: a folder link, uploaded or queued files, or (not shot by the
 *   requester) the online link. At least one.
 *
 * Other types ignore every video field: videoEditColumns() stores them as null.
 */
export function videoEditProblems(v: VideoEditInput): VideoEditProblem[] {
  const problems: VideoEditProblem[] = []
  const add = (field: VideoEditField, message: string) => problems.push({ field, message })

  if (v.type !== "VIDEO") {
    if (isBlank(v.description)) add("description", "Describe what you need")
    return problems
  }

  const headline = (v.videoHeadline ?? "").trim()
  if (headline === "") add("videoHeadline", "Add a suggested headline")
  else if (headline.length > VIDEO_HEADLINE_MAX) {
    add("videoHeadline", `The suggested headline must be ${VIDEO_HEADLINE_MAX} characters or fewer`)
  }

  const description = (v.videoDescription ?? "").trim()
  if (description === "") add("videoDescription", "Add a suggested description")
  else if (description.length > VIDEO_DESCRIPTION_MAX) {
    add("videoDescription", `The suggested description must be ${VIDEO_DESCRIPTION_MAX.toLocaleString("en-US")} characters or fewer`)
  }

  let sourceLink: string | null = null
  if (v.videoShotByRequester === null || v.videoShotByRequester === undefined) {
    add("videoShotByRequester", "Say whether you shot the video")
  } else if (v.videoShotByRequester === false) {
    const credit = (v.videoCredit ?? "").trim()
    if (credit === "") add("videoCredit", "Say who to credit for the video")
    else if (credit.length > VIDEO_CREDIT_MAX) add("videoCredit", `The credit must be ${VIDEO_CREDIT_MAX} characters or fewer`)
    const source = parseDataUrl(v.videoSourceUrl)
    if (!source.ok) add("videoSourceUrl", source.error)
    else sourceLink = source.value
    if (v.videoPermission !== true) add("videoPermission", "Confirm that you have written permission to use this video")
  }

  if (v.videoWithStory === null || v.videoWithStory === undefined) add("videoWithStory", "Say whether it publishes with the story")
  if (v.videoEvergreen === null || v.videoEvergreen === undefined) add("videoEvergreen", "Say whether it's evergreen")

  const folder = parseDataUrl(v.footageUrl)
  if (!folder.ok) add("footageUrl", folder.error)

  const hasFootage =
    (folder.ok && folder.value !== null) || (v.fileCount ?? 0) > 0 || v.filesQueued === true || sourceLink !== null
  if (!hasFootage) {
    add("footage", "Add footage: a footage folder link or files, or a link to where the video is online if you didn't shoot it")
  }
  return problems
}

/** The Video edit columns to write, all present. */
export type VideoEditColumns = { [K in keyof VideoEditFields]-?: Exclude<VideoEditFields[K], undefined> }

/**
 * The Video edit columns to store for a request whose details passed
 * videoEditProblems(): all null for any other type (so changing a request away
 * from Video edit clears them), and the "not shot by the requester" columns
 * null when the requester did shoot it, so stale answers can't linger. Text is
 * trimmed, blanks become null, and links are normalized.
 */
export function videoEditColumns(v: VideoEditInput): VideoEditColumns {
  const link = (s: string | null | undefined) => {
    const parsed = parseDataUrl(s)
    return parsed.ok ? parsed.value : null
  }
  if (v.type !== "VIDEO") {
    return {
      videoHeadline: null,
      videoDescription: null,
      videoShotByRequester: null,
      videoCredit: null,
      videoSourceUrl: null,
      videoPermission: null,
      videoWithStory: null,
      videoEvergreen: null,
      footageUrl: null,
    }
  }
  const notShot = v.videoShotByRequester === false
  return {
    videoHeadline: trimOrNull(v.videoHeadline),
    videoDescription: trimOrNull(v.videoDescription),
    videoShotByRequester: v.videoShotByRequester ?? null,
    videoCredit: notShot ? trimOrNull(v.videoCredit) : null,
    videoSourceUrl: notShot ? link(v.videoSourceUrl) : null,
    videoPermission: notShot ? (v.videoPermission ?? null) : null,
    videoWithStory: v.videoWithStory ?? null,
    videoEvergreen: v.videoEvergreen ?? null,
    footageUrl: link(v.footageUrl),
  }
}

/**
 * What to call a request wherever it's named (a standalone request's email
 * subject, a dashboard row, the "What's needed" email row, the request page's
 * title): its description, or for a Video edit with no description, the
 * suggested headline; otherwise "<Type> request".
 */
export function requestDisplayName(v: { type: string; description?: string | null; videoHeadline?: string | null }): string {
  const description = trimOrNull(v.description)
  if (description) return description
  if (v.type === "VIDEO") {
    const headline = trimOrNull(v.videoHeadline)
    if (headline) return headline
  }
  return `${visualTypeLabel(v.type)} request`
}

/** The Video edit columns, in display order. A PATCH sending any of them is a Video edit change. */
export const VIDEO_EDIT_FIELDS = [
  "videoHeadline",
  "videoDescription",
  "videoShotByRequester",
  "videoCredit",
  "videoSourceUrl",
  "videoPermission",
  "videoWithStory",
  "videoEvergreen",
  "footageUrl",
] as const satisfies readonly (keyof VideoEditFields)[]

/** A Prisma `select` for the Video edit columns, for every reader that shows them (request page, emails). */
export const VIDEO_EDIT_SELECT = Object.fromEntries(VIDEO_EDIT_FIELDS.map((f) => [f, true])) as Record<
  (typeof VIDEO_EDIT_FIELDS)[number],
  true
>

/** What a PATCH to a request's details does: problems (400 if any), and the columns to write. */
export interface RequestDetailsPatch {
  problems: VideoEditProblem[]
  /** The description to store (trimmed, blank as null), or undefined to leave it alone. */
  description: string | null | undefined
  /** All nine Video edit columns to write, or null to leave them alone. */
  videoColumns: VideoEditColumns | null
  /** A 409 to return instead of writing: the type can't change away from Video edit while it has files. */
  conflict: string | null
}

/**
 * Checks a PATCH's details against the row they'd land on, for a request (not
 * a PLANNED credit), and says what to write. The body's fields win over the
 * row's; the merged result must pass videoEditProblems(), but only for what
 * the PATCH touches:
 *
 * - The description rule applies when the body sends `description` or changes
 *   `type`. So a photo request's description can't be blanked, and changing a
 *   description-less Video edit to Photo asks for one.
 * - The Video edit rules apply when the body sends any video field or changes
 *   `type` to VIDEO. A VIDEO request filed before Dec 22 (no video fields) can
 *   still be assigned, started, delivered or have its notes edited; saving the
 *   whole "Edit details" form, which sends every field, asks for them.
 *
 * When the video rules apply, or the type changes, all nine columns are
 * rewritten from the merged state through videoEditColumns(): a type change
 * away from VIDEO clears them, and a Yes answer clears the No-branch answers.
 * `fileCount` is the request's files not deleted (finished or uploading). While
 * there are any, changing the type away from VIDEO is a `conflict` (409): the
 * footage would be stranded on a type that can't show it.
 */
export function requestDetailsPatch(
  existing: { type: string; description: string | null } & VideoEditFields,
  input: { type?: string; description?: string | null } & VideoEditFields,
  fileCount = 0,
): RequestDetailsPatch {
  const typeChanged = input.type !== undefined && input.type !== existing.type
  const sentVideoField = VIDEO_EDIT_FIELDS.some((f) => input[f] !== undefined)
  const videoFields: VideoEditFields = {}
  for (const f of VIDEO_EDIT_FIELDS) {
    Object.assign(videoFields, { [f]: input[f] !== undefined ? input[f] : existing[f] })
  }
  const merged: VideoEditInput = {
    ...videoFields,
    type: input.type ?? existing.type,
    description: input.description !== undefined ? input.description : existing.description,
    fileCount,
  }

  const checkDescription = input.description !== undefined || typeChanged
  const checkVideo = merged.type === "VIDEO" && (sentVideoField || typeChanged)
  const problems = videoEditProblems(merged).filter((p) =>
    p.field === "description" ? checkDescription : checkVideo,
  )

  return {
    problems,
    description: input.description === undefined ? undefined : trimOrNull(input.description),
    videoColumns: checkVideo || typeChanged ? videoEditColumns(merged) : null,
    conflict:
      typeChanged && existing.type === "VIDEO" && fileCount > 0 ? "Remove the uploaded footage first" : null,
  }
}

// ─── Delivery link ────────────────────────────────────────────────────────────

/** The field label for the finished-work link in the Mark delivered dialog. */
export function deliveredLinkLabel(type: string): string {
  return type === "VIDEO" ? "YouTube or published video link" : "Link to the finished work"
}

/** The label where a delivered request shows its link: the request page and the delivered email. */
export function deliveredLinkRowLabel(type: string): string {
  return type === "VIDEO" ? "Published video" : "Finished work"
}

// ─── Filing a request ─────────────────────────────────────────────────────────

/** A parsed request body (requestVisualSchema's output). Spelled out so this module needn't import validations.ts. */
export interface VisualRequestInput extends VideoEditFields {
  type: string
  /** Optional for a Video edit (blank becomes null); required otherwise (videoEditProblems). */
  description?: string | null
  priority: string
  eventDateTime?: string | null
  location?: string | null
  deadline?: string | null
  notes?: string | null
  links?: string[]
  /** Legacy single link from an older client; mapped into `links`. */
  dataUrl?: string | null
  /** The request's editor; the route checks canBeRequestEditor() first. */
  editorId?: string | null
  /** Accepted by the schema, never stored: says files will be uploaded after filing. */
  filesQueued?: boolean
}

/**
 * The `data` for creating a REQUESTED visual, shared by the story route and the
 * standalone POST /api/visuals so the two can't drift. `storyId` is null for a
 * standalone request. No assignee: one is chosen later. `requestedById` comes
 * from the session, never the body. eventDateTime/deadline are newsroom time
 * encoded as UTC and pass through `new Date()` unchanged.
 */
export function visualRequestCreateData(input: VisualRequestInput, requestedById: string, storyId: string | null) {
  return {
    storyId,
    status: "REQUESTED" as const,
    requestedById,
    type: input.type,
    description: trimOrNull(input.description),
    priority: input.priority,
    eventDateTime: input.eventDateTime ? new Date(input.eventDateTime) : null,
    location: input.location ?? null,
    deadline: input.deadline ? new Date(input.deadline) : null,
    notes: input.notes ?? null,
    // Writes go to `links` only; dataUrl is left at its default (null).
    links: linksFromInput(input) ?? [],
    editorId: input.editorId ?? null,
    ...videoEditColumns(input),
  }
}
