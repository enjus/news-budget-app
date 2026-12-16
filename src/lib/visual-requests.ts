// Visual requests (issue #23, slice 1): permissions, assignment and the data-link
// check for Visual rows. Pure functions only — see docs/visual-requests-slice-1.md.
// The status sets and transition table are in ./visual-statuses (re-exported here).
import { canCreateContent, hasAdminAccess, hasElevatedAccess } from "./utils"
import { canTransition, isAttachableStatus, isTerminalStatus } from "./visual-statuses"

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
 */
export function canActOnVisual(
  actor: VisualActor,
  visual: VisualPermissionTarget,
  action: VisualAction,
  targetPersonId?: string | null,
): boolean {
  if (!canCreateContent(actor.role)) return false

  if (visual.status === "PLANNED") {
    return action === "update" || action === "assign" || action === "delete"
  }

  const isAssignee = actor.personId !== null && visual.personId === actor.personId
  const isRequester = actor.personId !== null && visual.requestedById === actor.personId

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
  | "attach"   // Attach to story, or Change story (move or unattach) when it has one
  | "delete"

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
  if (can("attach")) buttons.push("attach")
  if (can("delete")) buttons.push("delete")
  return buttons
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
  personId: string
  person?: { isActive: boolean } | null
}

/**
 * The editor a new request on a story starts with: the person on the story's
 * first EDITOR assignment (in the order given), skipping anyone inactive, who
 * couldn't be saved as editor. Null when there's none; the picker starts blank.
 */
export function defaultRequestEditorId(assignments: readonly EditorCandidate[] | null | undefined): string | null {
  const editor = (assignments ?? []).find((a) => a.role === "EDITOR" && a.person?.isActive !== false)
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

// ─── Filing a request ─────────────────────────────────────────────────────────

/** A parsed request body (requestVisualSchema's output). Spelled out so this module needn't import validations.ts. */
export interface VisualRequestInput {
  type: string
  description: string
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
    description: input.description,
    priority: input.priority,
    eventDateTime: input.eventDateTime ? new Date(input.eventDateTime) : null,
    location: input.location ?? null,
    deadline: input.deadline ? new Date(input.deadline) : null,
    notes: input.notes ?? null,
    // Writes go to `links` only; dataUrl is left at its default (null).
    links: linksFromInput(input) ?? [],
    editorId: input.editorId ?? null,
  }
}
