import { describe, it, expect } from "vitest"
import {
  VISUAL_STATUSES,
  ACTIVE_STATUSES,
  CREDITED_STATUSES,
  NOTIFIABLE_STATUSES,
  TERMINAL_STATUSES,
  ATTACHABLE_STATUSES,
  OPEN_REQUEST_STATUSES,
  REQUEST_STATUSES,
  isVisualStatus,
  isAttachableStatus,
  isActiveStatus,
  isCreditedStatus,
  isNotifiableStatus,
  canTransition,
  canActOnVisual,
  canClaimVisual,
  availableVisualActions,
  visualPatchGuard,
  canBeAssigned,
  canBeRequestEditor,
  defaultRequestEditorId,
  storyChange,
  normalizeDeskNote,
  DESK_NOTE_MAX,
  visualRequestCreateData,
  partitionVisualsForStoryDelete,
  parseDataUrl,
  parseVisualLinks,
  visualLinks,
  linkHref,
  linksFromInput,
  DATA_URL_MAX_LENGTH,
  VISUAL_LINKS_MAX,
  type VisualAction,
  type VisualActor,
  type VisualButton,
  type VisualPermissionTarget,
  type FootageFileTarget,
  footageFileActions,
  videoEditProblems,
  videoEditColumns,
  requestDisplayName,
  deliveredLinkLabel,
  deliveredLinkRowLabel,
  VIDEO_HEADLINE_MAX,
  VIDEO_DESCRIPTION_MAX,
  VIDEO_CREDIT_MAX,
  type VideoEditInput,
  requestDetailsPatch,
  VIDEO_EDIT_FIELDS,
} from "./visual-requests"
import { REQUEST_TYPE_LABELS, VISUAL_TYPE_LABELS, visualTypeLabel } from "./visual-types"

describe("status sets", () => {
  it("lists every status exactly once", () => {
    expect(new Set(VISUAL_STATUSES).size).toBe(VISUAL_STATUSES.length)
    expect(VISUAL_STATUSES).toHaveLength(7)
  })

  it("ACTIVE is everything except DECLINED and CANCELED", () => {
    expect([...ACTIVE_STATUSES].sort()).toEqual(
      VISUAL_STATUSES.filter((s) => s !== "DECLINED" && s !== "CANCELED").sort(),
    )
  })

  it("CREDITED is PLANNED and DELIVERED only", () => {
    expect([...CREDITED_STATUSES].sort()).toEqual(["DELIVERED", "PLANNED"])
  })

  it("NOTIFIABLE is ACTIVE minus REQUESTED", () => {
    expect([...NOTIFIABLE_STATUSES].sort()).toEqual(ACTIVE_STATUSES.filter((s) => s !== "REQUESTED").sort())
  })

  it("every set is a subset of the known statuses", () => {
    for (const set of [ACTIVE_STATUSES, CREDITED_STATUSES, NOTIFIABLE_STATUSES, TERMINAL_STATUSES]) {
      for (const s of set) expect(isVisualStatus(s)).toBe(true)
    }
  })

  it("membership helpers agree with the sets and treat unknown statuses as inert", () => {
    expect(isActiveStatus("REQUESTED")).toBe(true)
    expect(isActiveStatus("DECLINED")).toBe(false)
    expect(isCreditedStatus("DELIVERED")).toBe(true)
    expect(isCreditedStatus("ASSIGNED")).toBe(false)
    expect(isNotifiableStatus("ASSIGNED")).toBe(true)
    expect(isNotifiableStatus("REQUESTED")).toBe(false)
    for (const fn of [isActiveStatus, isCreditedStatus, isNotifiableStatus]) expect(fn("BOGUS")).toBe(false)
  })
})

describe("canTransition", () => {
  const legal: [string, string][] = [
    ["REQUESTED", "ASSIGNED"],
    ["REQUESTED", "DECLINED"],
    ["REQUESTED", "CANCELED"],
    ["ASSIGNED", "REQUESTED"], // release
    ["ASSIGNED", "IN_PROGRESS"],
    ["ASSIGNED", "DECLINED"],
    ["ASSIGNED", "CANCELED"],
    ["IN_PROGRESS", "DELIVERED"],
    ["IN_PROGRESS", "CANCELED"],
  ]

  it("allows exactly the legal transitions and no others", () => {
    for (const from of VISUAL_STATUSES) {
      for (const to of VISUAL_STATUSES) {
        const expected = legal.some(([f, t]) => f === from && t === to)
        expect(canTransition(from, to), `${from} → ${to}`).toBe(expected)
      }
    }
  })

  it("treats DELIVERED, DECLINED and CANCELED as terminal", () => {
    for (const from of ["DELIVERED", "DECLINED", "CANCELED"]) {
      for (const to of VISUAL_STATUSES) expect(canTransition(from, to)).toBe(false)
    }
  })

  it("gives PLANNED no transitions", () => {
    for (const to of VISUAL_STATUSES) expect(canTransition("PLANNED", to)).toBe(false)
  })

  it("rejects unknown statuses", () => {
    expect(canTransition("BOGUS", "ASSIGNED")).toBe(false)
    expect(canTransition("REQUESTED", "BOGUS")).toBe(false)
  })
})

describe("canActOnVisual", () => {
  const ME = "person-me"
  const OTHER = "person-other"
  const actor = (role: string, personId: string | null = ME): VisualActor => ({ role, personId })
  const visual = (status: string, over: Partial<VisualPermissionTarget> = {}): VisualPermissionTarget => ({
    status,
    personId: null,
    requestedById: OTHER,
    ...over,
  })

  describe("PLANNED keeps today's rules", () => {
    it("lets any content creator update, assign and delete", () => {
      for (const role of ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR", "PRODUCER"]) {
        for (const action of ["update", "assign", "delete"] as VisualAction[]) {
          expect(canActOnVisual(actor(role), visual("PLANNED"), action), `${role} ${action}`).toBe(true)
        }
      }
    })

    it("has no lifecycle actions", () => {
      for (const action of ["advance", "decline", "cancel"] as VisualAction[]) {
        expect(canActOnVisual(actor("ADMIN"), visual("PLANNED"), action)).toBe(false)
      }
    })
  })

  it("denies VIEWER everything, on every status", () => {
    for (const status of VISUAL_STATUSES) {
      for (const action of ["update", "assign", "advance", "decline", "cancel", "delete", "attach"] as VisualAction[]) {
        expect(canActOnVisual(actor("VIEWER"), visual(status, { personId: ME, requestedById: ME }), action)).toBe(false)
      }
    }
  })

  describe("assign, claim and release (self-claim, Ryan Nov 17)", () => {
    const THIRD = "person-third"

    it("elevated assign is unchanged: anyone, on a requested or assigned request", () => {
      for (const role of ["SUPERVISOR", "MANAGING_PRODUCER", "LEADERSHIP", "ADMIN"]) {
        expect(canActOnVisual(actor(role), visual("REQUESTED"), "assign", OTHER), role).toBe(true)
        expect(canActOnVisual(actor(role), visual("REQUESTED"), "assign", ME), role).toBe(true)
        expect(canActOnVisual(actor(role), visual("ASSIGNED", { personId: OTHER }), "assign", THIRD), role).toBe(true)
        expect(canActOnVisual(actor(role), visual("REQUESTED"), "assign"), `${role} picker`).toBe(true)
      }
    })

    it("claim: a producer may assign an unassigned requested request to themselves", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("REQUESTED"), "assign", ME)).toBe(true)
      expect(canClaimVisual(actor("PRODUCER"), visual("REQUESTED"))).toBe(true)
    })

    it("claim for someone else is denied", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("REQUESTED"), "assign", OTHER)).toBe(false)
      expect(canActOnVisual(actor("PRODUCER"), visual("REQUESTED"), "assign")).toBe(false)
    })

    it("claiming an already-assigned request is denied", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("ASSIGNED", { personId: OTHER }), "assign", ME)).toBe(false)
      expect(canClaimVisual(actor("PRODUCER"), visual("ASSIGNED", { personId: OTHER }))).toBe(false)
      // A row that's somehow REQUESTED with an assignee is not "unassigned" either.
      expect(canActOnVisual(actor("PRODUCER"), visual("REQUESTED", { personId: OTHER }), "assign", ME)).toBe(false)
      expect(canClaimVisual(actor("ADMIN"), visual("ASSIGNED", { personId: OTHER }))).toBe(false)
    })

    it("a non-elevated assignee can no longer hand the request to someone else", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("ASSIGNED", { personId: ME }), "assign", OTHER)).toBe(false)
    })

    it("an unlinked account can't claim", () => {
      expect(canActOnVisual(actor("PRODUCER", null), visual("REQUESTED"), "assign", null)).toBe(false)
      expect(canClaimVisual(actor("PRODUCER", null), visual("REQUESTED"))).toBe(false)
    })

    it("claim only applies to requests; other statuses are denied", () => {
      for (const status of ["IN_PROGRESS", "DELIVERED", "DECLINED", "CANCELED"]) {
        expect(canActOnVisual(actor("PRODUCER"), visual(status), "assign", ME), status).toBe(false)
      }
    })

    it("release: the assignee of an ASSIGNED request", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("ASSIGNED", { personId: ME }), "release")).toBe(true)
      expect(canTransition("ASSIGNED", "REQUESTED")).toBe(true)
    })

    it("releasing someone else's request is denied, even for a desk editor", () => {
      const theirs = visual("ASSIGNED", { personId: OTHER })
      expect(canActOnVisual(actor("PRODUCER"), theirs, "release")).toBe(false)
      expect(canActOnVisual(actor("SUPERVISOR"), theirs, "release")).toBe(false)
      expect(canActOnVisual(actor("ADMIN"), theirs, "release")).toBe(false)
    })

    it("release is denied once work has started, or on any other status", () => {
      for (const status of ["REQUESTED", "IN_PROGRESS", "DELIVERED", "DECLINED", "CANCELED", "PLANNED"]) {
        expect(canActOnVisual(actor("PRODUCER"), visual(status, { personId: ME }), "release"), status).toBe(false)
      }
      expect(canTransition("IN_PROGRESS", "REQUESTED")).toBe(false)
    })

    it("PLANNED credits keep their open assign rule", () => {
      expect(canActOnVisual(actor("PRODUCER"), visual("PLANNED"), "assign", OTHER)).toBe(true)
    })
  })

  describe("visualPatchGuard", () => {
    it("pins the status, assignee and story the route validated against", () => {
      expect(visualPatchGuard({ id: "v1", status: "REQUESTED", personId: null, storyId: null })).toEqual({
        id: "v1", status: "REQUESTED", personId: null, storyId: null,
      })
    })

    it("so a second simultaneous claim matches no row", () => {
      // Both claimants read (REQUESTED, no assignee) and build the same guard.
      const guard = visualPatchGuard({ id: "v1", status: "REQUESTED", personId: null, storyId: "s1" })
      // After the first claim commits, the row no longer matches it.
      const rowAfterFirstClaim = { id: "v1", status: "ASSIGNED", personId: "person-first", storyId: "s1" }
      const matches = (Object.keys(guard) as (keyof typeof guard)[]).every((k) => guard[k] === rowAfterFirstClaim[k])
      expect(matches).toBe(false)
    })
  })

  it("advance: the assignee or elevated roles", () => {
    const v = visual("ASSIGNED", { personId: ME })
    expect(canActOnVisual(actor("PRODUCER"), v, "advance")).toBe(true)
    expect(canActOnVisual(actor("PRODUCER", OTHER), v, "advance")).toBe(false)
    expect(canActOnVisual(actor("MANAGING_PRODUCER", OTHER), v, "advance")).toBe(true)
  })

  it("decline: elevated roles only, even for the assignee or requester", () => {
    const v = visual("REQUESTED", { personId: ME, requestedById: ME })
    expect(canActOnVisual(actor("PRODUCER"), v, "decline")).toBe(false)
    expect(canActOnVisual(actor("SUPERVISOR"), v, "decline")).toBe(true)
  })

  it("cancel: the requester or admin access", () => {
    const v = visual("REQUESTED", { requestedById: ME })
    expect(canActOnVisual(actor("PRODUCER"), v, "cancel")).toBe(true)
    expect(canActOnVisual(actor("PRODUCER", OTHER), v, "cancel")).toBe(false)
    expect(canActOnVisual(actor("SUPERVISOR", OTHER), v, "cancel")).toBe(false) // elevated, not admin
    expect(canActOnVisual(actor("LEADERSHIP", OTHER), v, "cancel")).toBe(true)
  })

  it("delete: admin access, terminal statuses only", () => {
    for (const status of VISUAL_STATUSES.filter((s) => s !== "PLANNED")) {
      const terminal = (TERMINAL_STATUSES as readonly string[]).includes(status)
      expect(canActOnVisual(actor("ADMIN"), visual(status), "delete"), status).toBe(terminal)
      expect(canActOnVisual(actor("SUPERVISOR"), visual(status), "delete"), status).toBe(false)
    }
  })

  it("update: the requester or elevated roles", () => {
    const v = visual("REQUESTED", { requestedById: ME })
    expect(canActOnVisual(actor("PRODUCER"), v, "update")).toBe(true)
    expect(canActOnVisual(actor("PRODUCER", OTHER), v, "update")).toBe(false)
    expect(canActOnVisual(actor("SUPERVISOR", OTHER), v, "update")).toBe(true)
  })

  it("update: locked once a request is delivered, declined or canceled, even for an admin", () => {
    for (const status of VISUAL_STATUSES.filter((s) => s !== "PLANNED")) {
      const terminal = (TERMINAL_STATUSES as readonly string[]).includes(status)
      const v = visual(status, { requestedById: ME })
      expect(canActOnVisual(actor("PRODUCER"), v, "update"), `requester ${status}`).toBe(!terminal)
      expect(canActOnVisual(actor("ADMIN", OTHER), v, "update"), `admin ${status}`).toBe(!terminal)
    }
  })

  it("the update lock doesn't cover attach: a DELIVERED request can still go on a story", () => {
    const v = visual("DELIVERED", { requestedById: ME, personId: OTHER })
    expect(canActOnVisual(actor("PRODUCER"), v, "update")).toBe(false)
    expect(canActOnVisual(actor("PRODUCER"), v, "attach")).toBe(true)
    expect(canActOnVisual(actor("PRODUCER", OTHER), v, "attach")).toBe(true) // the assignee
    expect(canActOnVisual(actor("SUPERVISOR", "person-desk"), v, "attach")).toBe(true)
  })

  it("PLANNED credits stay editable (no lifecycle, so no lock)", () => {
    expect(canActOnVisual(actor("PRODUCER"), visual("PLANNED"), "update")).toBe(true)
  })

  it("never matches a null personId against a null assignee or requester", () => {
    const v = visual("ASSIGNED", { personId: null, requestedById: null })
    const unlinked = actor("PRODUCER", null)
    expect(canActOnVisual(unlinked, v, "advance")).toBe(false)
    expect(canActOnVisual(unlinked, v, "cancel")).toBe(false)
    expect(canActOnVisual(unlinked, v, "update")).toBe(false)
    expect(canActOnVisual(unlinked, v, "attach")).toBe(false)
  })

  describe("attach", () => {
    const attachable = (status: string) => (ATTACHABLE_STATUSES as readonly string[]).includes(status)

    it("lets the requester, the assignee, or an elevated role attach a live request", () => {
      for (const status of VISUAL_STATUSES) {
        const v = visual(status, { personId: OTHER, requestedById: OTHER })
        expect(canActOnVisual(actor("PRODUCER"), visual(status, { requestedById: ME }), "attach"), `requester ${status}`).toBe(attachable(status))
        expect(canActOnVisual(actor("PRODUCER"), visual(status, { personId: ME }), "attach"), `assignee ${status}`).toBe(attachable(status))
        expect(canActOnVisual(actor("SUPERVISOR"), v, "attach"), `elevated ${status}`).toBe(attachable(status))
        expect(canActOnVisual(actor("ADMIN"), v, "attach"), `admin ${status}`).toBe(attachable(status))
      }
    })

    it("denies an uninvolved producer", () => {
      for (const status of ATTACHABLE_STATUSES) {
        expect(canActOnVisual(actor("PRODUCER"), visual(status, { personId: OTHER }), "attach"), status).toBe(false)
      }
    })

    it("never attaches PLANNED credits or declined/canceled requests, even for an admin", () => {
      for (const status of ["PLANNED", "DECLINED", "CANCELED"]) {
        expect(canActOnVisual(actor("ADMIN"), visual(status, { requestedById: ME, personId: ME }), "attach"), status).toBe(false)
      }
    })
  })
})

describe("storyChange (attach, move, unattach)", () => {
  const LIVE = ["REQUESTED", "ASSIGNED", "IN_PROGRESS", "DELIVERED"]

  it("is a no-op when storyId is absent, the same story, or null on a request with no story", () => {
    expect(storyChange({ status: "ASSIGNED", storyId: "s1" }, undefined)).toEqual({ kind: "none" })
    expect(storyChange({ status: "ASSIGNED", storyId: "s1" }, "s1")).toEqual({ kind: "none" })
    expect(storyChange({ status: "ASSIGNED", storyId: null }, null)).toEqual({ kind: "none" })
    // A no-op isn't refused even on a dead request.
    expect(storyChange({ status: "CANCELED", storyId: "s1" }, "s1")).toEqual({ kind: "none" })
    expect(storyChange({ status: "CANCELED", storyId: null }, null)).toEqual({ kind: "none" })
  })

  it("attaches a standalone request, moves an attached one, and unattaches with null on every live status", () => {
    for (const status of LIVE) {
      expect(storyChange({ status, storyId: null }, "s2"), status).toEqual({ kind: "attach", storyId: "s2" })
      expect(storyChange({ status, storyId: "s1" }, "s2"), status).toEqual({ kind: "move", storyId: "s2" })
      expect(storyChange({ status, storyId: "s1" }, null), status).toEqual({ kind: "unattach" })
    }
  })

  it("refuses all three on a declined or canceled request, with an unattach-specific message", () => {
    for (const status of ["DECLINED", "CANCELED"]) {
      expect(storyChange({ status, storyId: "s1" }, null)).toEqual({
        kind: "refused",
        error: "A declined or canceled request can't be unattached from its story",
      })
      expect(storyChange({ status, storyId: "s1" }, "s2")).toMatchObject({ kind: "refused" })
      expect(storyChange({ status, storyId: null }, "s2")).toEqual({
        kind: "refused",
        error: "A declined or canceled request can't be attached to a story",
      })
    }
  })

  it("checks the status after the same PATCH too: declining while unattaching is refused", () => {
    expect(storyChange({ status: "ASSIGNED", storyId: "s1" }, null, "DECLINED")).toMatchObject({ kind: "refused" })
    expect(storyChange({ status: "IN_PROGRESS", storyId: "s1" }, null, "DELIVERED")).toEqual({ kind: "unattach" })
  })

  // The route requires canActOnVisual(…, "attach") for any change storyChange()
  // doesn't call "none", so unattach is allowed exactly where attach is.
  it("is allowed for the attach-permitted (requester, assignee, elevated) and refused for everyone else", () => {
    const REQ = "person-req"
    const SHOOT = "person-shoot"
    const row = (status: string) => ({ status, personId: SHOOT, requestedById: REQ, storyId: "s1" })
    const actors: Array<[string, VisualActor, boolean]> = [
      ["requester", { role: "PRODUCER", personId: REQ }, true],
      ["assignee", { role: "PRODUCER", personId: SHOOT }, true],
      ["desk", { role: "SUPERVISOR", personId: "person-desk" }, true],
      ["admin", { role: "ADMIN", personId: null }, true],
      ["stranger", { role: "PRODUCER", personId: "person-x" }, false],
      ["unlinked producer", { role: "PRODUCER", personId: null }, false],
      ["viewer requester", { role: "VIEWER", personId: REQ }, false],
    ]
    for (const status of [...LIVE, "DECLINED", "CANCELED"]) {
      const change = storyChange(row(status), null)
      for (const [who, actor, permitted] of actors) {
        const allowed = change.kind === "unattach" && canActOnVisual(actor, row(status), "attach")
        expect(allowed, `${who} ${status}`).toBe(permitted && LIVE.includes(status))
      }
    }
  })
})

describe("desk note permissions (Ryan, Dec 2)", () => {
  const DESK = "person-desk"
  const SHOOTER = "person-shooter"
  const REPORTER = "person-reporter"
  const req = (status: string, personId: string | null = SHOOTER): VisualPermissionTarget => ({
    status,
    personId,
    requestedById: REPORTER,
  })
  const can = (actor: VisualActor, target: VisualPermissionTarget) => canActOnVisual(actor, target, "deskNote")

  it("lets elevated roles edit it on any open request, assigned or not", () => {
    for (const role of ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR"]) {
      const desk = { role, personId: DESK }
      expect(can(desk, req("REQUESTED", null)), role).toBe(true)
      expect(can(desk, req("ASSIGNED")), role).toBe(true)
      expect(can(desk, req("IN_PROGRESS")), role).toBe(true)
    }
  })

  it("lets the current assignee edit it while assigned or in progress", () => {
    const shooter = { role: "PRODUCER", personId: SHOOTER }
    expect(can(shooter, req("ASSIGNED"))).toBe(true)
    expect(can(shooter, req("IN_PROGRESS"))).toBe(true)
  })

  it("doesn't let the requester, a former assignee or an uninvolved producer edit it", () => {
    expect(can({ role: "PRODUCER", personId: REPORTER }, req("ASSIGNED"))).toBe(false)
    // Reassigned away from SHOOTER: they're no longer the assignee.
    expect(can({ role: "PRODUCER", personId: SHOOTER }, req("ASSIGNED", "person-new"))).toBe(false)
    expect(can({ role: "PRODUCER", personId: "person-stranger" }, req("REQUESTED", null))).toBe(false)
    expect(can({ role: "PRODUCER", personId: null }, req("ASSIGNED"))).toBe(false)
    expect(can({ role: "VIEWER", personId: SHOOTER }, req("ASSIGNED"))).toBe(false)
  })

  it("is locked for everyone once the request is finished", () => {
    for (const status of ["DELIVERED", "DECLINED", "CANCELED"]) {
      expect(can({ role: "ADMIN", personId: DESK }, req(status)), `admin ${status}`).toBe(false)
      expect(can({ role: "PRODUCER", personId: SHOOTER }, req(status)), `assignee ${status}`).toBe(false)
    }
  })

  it("doesn't apply to a PLANNED credit", () => {
    expect(can({ role: "ADMIN", personId: DESK }, req("PLANNED"))).toBe(false)
  })
})

describe("normalizeDeskNote", () => {
  it("trims, and stores blank as no note", () => {
    expect(normalizeDeskNote("  Call Vickie first.\n")).toBe("Call Vickie first.")
    expect(normalizeDeskNote("   ")).toBeNull()
    expect(normalizeDeskNote("")).toBeNull()
    expect(normalizeDeskNote(null)).toBeNull()
    expect(normalizeDeskNote(undefined)).toBeNull()
  })

  it("keeps inner newlines", () => {
    expect(normalizeDeskNote("Line one\nLine two")).toBe("Line one\nLine two")
  })

  it("caps at 1,000 characters", () => {
    expect(DESK_NOTE_MAX).toBe(1000)
  })
})

describe("availableVisualActions", () => {
  const DESK = "person-desk"
  const SHOOTER = "person-shooter"
  const REPORTER = "person-reporter"
  const STRANGER = "person-stranger"
  const desk: VisualActor = { role: "SUPERVISOR", personId: DESK }
  const admin: VisualActor = { role: "ADMIN", personId: "person-admin" }
  const shooter: VisualActor = { role: "PRODUCER", personId: SHOOTER }
  const reporter: VisualActor = { role: "PRODUCER", personId: REPORTER }
  const stranger: VisualActor = { role: "PRODUCER", personId: STRANGER }
  const viewer: VisualActor = { role: "VIEWER", personId: REPORTER }
  const v = (status: string, assigned = status !== "REQUESTED") => ({
    status,
    personId: assigned ? SHOOTER : null,
    requestedById: REPORTER,
  })
  const show = (actor: VisualActor, status: string): VisualButton[] => availableVisualActions(actor, v(status))

  it("gives the desk (elevated, not admin) the whole workflow but not cancel or delete", () => {
    expect(show(desk, "REQUESTED")).toEqual(["assign", "claim", "decline", "edit", "deskNote", "attach"])
    expect(show(desk, "ASSIGNED")).toEqual(["assign", "start", "decline", "edit", "deskNote", "attach"])
    expect(show(desk, "IN_PROGRESS")).toEqual(["deliver", "edit", "deskNote", "attach"])
    expect(show(desk, "DELIVERED")).toEqual(["deliveredLink", "attach"])
    expect(show(desk, "DECLINED")).toEqual([])
    expect(show(desk, "CANCELED")).toEqual([])
  })

  it("gives an admin cancel and delete on top", () => {
    expect(show(admin, "REQUESTED")).toEqual(["assign", "claim", "decline", "cancel", "edit", "deskNote", "attach"])
    expect(show(admin, "IN_PROGRESS")).toEqual(["deliver", "cancel", "edit", "deskNote", "attach"])
    expect(show(admin, "DELIVERED")).toEqual(["deliveredLink", "attach", "delete"])
    expect(show(admin, "DECLINED")).toEqual(["delete"])
    expect(show(admin, "CANCELED")).toEqual(["delete"])
  })

  it("lets the assignee start, release, edit the desk note and attach, but not reassign, decline, cancel or edit", () => {
    expect(show(shooter, "ASSIGNED")).toEqual(["start", "release", "deskNote", "attach"])
    expect(show(shooter, "IN_PROGRESS")).toEqual(["deliver", "deskNote", "attach"])
    expect(show(shooter, "DELIVERED")).toEqual(["deliveredLink", "attach"])
  })

  it("lets the requester cancel, edit and attach while the request is live", () => {
    expect(show(reporter, "REQUESTED")).toEqual(["claim", "cancel", "edit", "attach"])
    expect(show(reporter, "ASSIGNED")).toEqual(["cancel", "edit", "attach"])
    expect(show(reporter, "IN_PROGRESS")).toEqual(["cancel", "edit", "attach"])
    expect(show(reporter, "DELIVERED")).toEqual(["attach"])
    expect(show(reporter, "DECLINED")).toEqual([])
  })

  it("shows an uninvolved producer only Claim, and only on an unassigned request", () => {
    for (const status of REQUEST_STATUSES) {
      expect(show(stranger, status), status).toEqual(status === "REQUESTED" ? ["claim"] : [])
    }
  })

  it("shows a viewer nothing", () => {
    for (const status of REQUEST_STATUSES) expect(show(viewer, status), status).toEqual([])
  })

  it("offers Claim to nobody without a linked Person", () => {
    expect(availableVisualActions({ role: "PRODUCER", personId: null }, v("REQUESTED"))).toEqual([])
    expect(availableVisualActions({ role: "SUPERVISOR", personId: null }, v("REQUESTED"))).toEqual(["assign", "decline", "edit", "deskNote", "attach"])
  })

  it("shows nothing on a PLANNED credit, which has no request page", () => {
    expect(availableVisualActions(admin, { status: "PLANNED", personId: null, requestedById: null })).toEqual([])
  })

  it("only offers buttons the permission and transition rules both allow", () => {
    const actions: Record<VisualButton, VisualAction> = {
      assign: "assign", claim: "assign", start: "advance", deliver: "advance", release: "release",
      decline: "decline", cancel: "cancel", edit: "update", deskNote: "deskNote", deliveredLink: "deliveredLink",
      attach: "attach", delete: "delete", upload: "upload", downloadAll: "downloadFootage", extendFootage: "extendFootage",
    }
    const video = (status: string) => ({ ...v(status), type: "VIDEO" })
    for (const actor of [desk, admin, shooter, reporter, stranger]) {
      for (const status of REQUEST_STATUSES) {
        for (const button of availableVisualActions(actor, video(status))) {
          // Claim is an assign to yourself; the server checks it with that target.
          const target = button === "claim" ? actor.personId : undefined
          expect(canActOnVisual(actor, video(status), actions[button], target), `${actor.personId} ${status} ${button}`).toBe(true)
        }
      }
    }
  })
})

describe("footage buttons", () => {
  const REQUESTER = "creqqqqqqqqqqqqqqqqqqqqqq"
  const EDITOR = "cediiiiiiiiiiiiiiiiiiiiii"
  const ASSIGNEE = "casssssssssssssssssssssss"
  const OTHER = "cothhhhhhhhhhhhhhhhhhhhhh"
  const video = (status: string, extra: Partial<VisualPermissionTarget> = {}): VisualPermissionTarget => ({
    status,
    type: "VIDEO",
    personId: status === "REQUESTED" ? null : ASSIGNEE,
    requestedById: REQUESTER,
    editorId: EDITOR,
    ...extra,
  })
  const footage = (actor: VisualActor, visual: VisualPermissionTarget) =>
    availableVisualActions(actor, visual).filter((b) => b === "upload" || b === "downloadAll")
  const producer = (personId: string | null): VisualActor => ({ role: "PRODUCER", personId })

  it("offers Upload and Download all to the requester, editor, assignee and the desk while the request is open", () => {
    for (const status of ["REQUESTED", "ASSIGNED", "IN_PROGRESS"]) {
      for (const actor of [producer(REQUESTER), producer(EDITOR), { role: "SUPERVISOR", personId: OTHER }]) {
        expect(footage(actor, video(status)), `${actor.personId} ${status}`).toEqual(["upload", "downloadAll"])
      }
    }
    expect(footage(producer(ASSIGNEE), video("IN_PROGRESS"))).toEqual(["upload", "downloadAll"])
  })

  it("keeps Download all but drops Upload once the request is finished", () => {
    for (const status of ["DELIVERED", "DECLINED", "CANCELED"]) {
      expect(footage(producer(REQUESTER), video(status)), status).toEqual(["downloadAll"])
    }
  })

  it("offers Keep 30 more days to the assignee and the desk on a closed request with a delete date", () => {
    const closed = video("DELIVERED", { footageDeleteAfter: "2027-02-21T20:00:00.000Z" })
    const keep = (actor: VisualActor, v: VisualPermissionTarget) => availableVisualActions(actor, v).includes("extendFootage")
    expect(keep(producer(ASSIGNEE), closed)).toBe(true)
    expect(keep({ role: "SUPERVISOR", personId: OTHER }, closed)).toBe(true)
    expect(keep(producer(REQUESTER), closed)).toBe(false)
    expect(keep(producer(ASSIGNEE), video("DELIVERED"))).toBe(false) // no date: no footage when it closed
    expect(keep(producer(ASSIGNEE), video("IN_PROGRESS", { footageDeleteAfter: "2027-02-21T20:00:00.000Z" }))).toBe(false)
    expect(keep(producer(ASSIGNEE), { ...closed, footageDeletedAt: "2027-02-22T03:00:00.000Z" })).toBe(false)
  })

  it("offers neither after the purge, to anyone else, or on other types", () => {
    expect(footage(producer(ASSIGNEE), video("DELIVERED", { footageDeletedAt: "2027-02-21T08:00:00.000Z" }))).toEqual([])
    expect(footage(producer(OTHER), video("ASSIGNED"))).toEqual([])
    expect(footage({ role: "VIEWER", personId: REQUESTER }, video("ASSIGNED"))).toEqual([])
    expect(footage({ role: "ADMIN", personId: null }, video("ASSIGNED", { type: "PHOTO" }))).toEqual([])
  })

  describe("footageFileActions", () => {
    const complete = (uploadedById: string | null, extra: Partial<FootageFileTarget> = {}): FootageFileTarget => ({
      uploadedById,
      status: "COMPLETE",
      deletedAt: null,
      ...extra,
    })

    it("lets the uploader delete their own file, and the people on the request download it", () => {
      expect(footageFileActions(producer(REQUESTER), video("ASSIGNED"), complete(REQUESTER))).toEqual({ download: true, delete: true })
      // The editor can download but didn't upload this one, and isn't the assignee.
      expect(footageFileActions(producer(EDITOR), video("ASSIGNED"), complete(REQUESTER))).toEqual({ download: true, delete: false })
      expect(footageFileActions(producer(ASSIGNEE), video("ASSIGNED"), complete(REQUESTER))).toEqual({ download: true, delete: true })
    })

    it("lets an uploader who isn't otherwise on the request delete their file but not download it", () => {
      expect(footageFileActions(producer(OTHER), video("ASSIGNED"), complete(OTHER))).toEqual({ download: false, delete: true })
    })

    it("offers nothing for an unfinished or deleted file", () => {
      const admin: VisualActor = { role: "ADMIN", personId: OTHER }
      expect(footageFileActions(admin, video("ASSIGNED"), complete(OTHER, { status: "UPLOADING" }))).toEqual({ download: false, delete: false })
      expect(footageFileActions(admin, video("ASSIGNED"), complete(OTHER, { deletedAt: "2027-02-21T08:00:00.000Z" }))).toEqual({ download: false, delete: false })
    })

    it("stops deletes once the request is finished, but not downloads", () => {
      expect(footageFileActions(producer(ASSIGNEE), video("DELIVERED"), complete(ASSIGNEE))).toEqual({ download: true, delete: false })
    })
  })
})

describe("request status sets", () => {
  it("REQUEST_STATUSES is everything but PLANNED", () => {
    expect([...REQUEST_STATUSES].sort()).toEqual(VISUAL_STATUSES.filter((s) => s !== "PLANNED").sort())
  })

  it("OPEN is REQUESTED, ASSIGNED and IN_PROGRESS", () => {
    expect([...OPEN_REQUEST_STATUSES]).toEqual(["REQUESTED", "ASSIGNED", "IN_PROGRESS"])
  })

  it("ATTACHABLE excludes PLANNED, DECLINED and CANCELED", () => {
    expect([...ATTACHABLE_STATUSES].sort()).toEqual(["ASSIGNED", "DELIVERED", "IN_PROGRESS", "REQUESTED"])
    expect(isAttachableStatus("DECLINED")).toBe(false)
    expect(isAttachableStatus("BOGUS")).toBe(false)
  })
})

describe("visualRequestCreateData", () => {
  const input = {
    type: "PHOTO",
    description: "Kotek file photos",
    priority: "URGENT",
    eventDateTime: "2026-11-18T14:30:00.000Z",
    location: "Portland",
    deadline: null,
    notes: undefined,
    links: ["https://example.com/sheet", "https://example.com/folder"],
  }

  it("files a standalone request with no story", () => {
    expect(visualRequestCreateData(input, "person-1", null)).toEqual({
      storyId: null,
      status: "REQUESTED",
      requestedById: "person-1",
      type: "PHOTO",
      description: "Kotek file photos",
      priority: "URGENT",
      eventDateTime: new Date("2026-11-18T14:30:00.000Z"),
      location: "Portland",
      deadline: null,
      notes: null,
      links: ["https://example.com/sheet", "https://example.com/folder"],
      editorId: null,
      videoHeadline: null,
      videoDescription: null,
      videoShotByRequester: null,
      videoCredit: null,
      videoSourceUrl: null,
      videoPermission: null,
      videoWithStory: null,
      videoEvergreen: null,
      footageUrl: null,
    })
  })

  it("sets the editor when one is given (the route checks canBeRequestEditor first)", () => {
    expect(visualRequestCreateData({ ...input, editorId: "ed-1" }, "p", "story-1").editorId).toBe("ed-1")
    expect(visualRequestCreateData({ ...input, editorId: null }, "p", null).editorId).toBeNull()
  })

  it("writes links only, mapping a legacy dataUrl from an older client into them", () => {
    const { links: _links, ...rest } = input
    void _links
    const data = visualRequestCreateData({ ...rest, dataUrl: "https://example.com/old" }, "p", null)
    expect(data.links).toEqual(["https://example.com/old"])
    expect(data).not.toHaveProperty("dataUrl")
  })

  it("files a story request with the story id, and never an assignee", () => {
    const data = visualRequestCreateData({ type: "MAP", description: "Route map", priority: "NORMAL" }, "person-1", "story-1")
    expect(data.storyId).toBe("story-1")
    expect(data).not.toHaveProperty("personId")
    expect(data.eventDateTime).toBeNull()
    expect(data.location).toBeNull()
    expect(data.links).toEqual([])
  })

  it("keeps newsroom-time-as-UTC instants unchanged", () => {
    const data = visualRequestCreateData({ ...input, deadline: "2026-11-23T06:00:00.000Z" }, "p", null)
    expect(data.deadline?.toISOString()).toBe("2026-11-23T06:00:00.000Z")
  })
})

describe("canBeAssigned", () => {
  it("allows an active person", () => {
    expect(canBeAssigned({ isActive: true })).toEqual({ ok: true })
  })

  it("rejects a person who doesn't exist, with a clear message", () => {
    for (const missing of [null, undefined]) {
      const r = canBeAssigned(missing)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/doesn't exist/)
    }
  })

  it("rejects an inactive person, with a different message", () => {
    const r = canBeAssigned({ isActive: false })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/inactive/)
  })
})

describe("canBeRequestEditor", () => {
  it("allows an active person", () => {
    expect(canBeRequestEditor({ isActive: true })).toEqual({ ok: true })
  })

  it("rejects a missing or inactive person, worded for the editor", () => {
    for (const missing of [null, undefined]) {
      const r = canBeRequestEditor(missing)
      expect(r).toEqual({ ok: false, error: "That editor doesn't exist" })
    }
    const r = canBeRequestEditor({ isActive: false })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/inactive.*editor/)
  })
})

describe("defaultRequestEditorId", () => {
  const a = (role: string, personId: string, isActive = true) => ({ role, personId, person: { isActive } })

  it("takes the story's EDITOR assignment", () => {
    expect(defaultRequestEditorId([a("REPORTER", "rep"), a("EDITOR", "ed")])).toBe("ed")
  })

  it("takes the first EDITOR when there are several", () => {
    expect(defaultRequestEditorId([a("EDITOR", "ed1"), a("REPORTER", "rep"), a("EDITOR", "ed2")])).toBe("ed1")
  })

  it("skips an inactive editor, who couldn't be saved", () => {
    expect(defaultRequestEditorId([a("EDITOR", "gone", false), a("EDITOR", "ed2")])).toBe("ed2")
    expect(defaultRequestEditorId([a("EDITOR", "gone", false)])).toBeNull()
  })

  it("skips a one-time guest, who has no Person to save", () => {
    expect(defaultRequestEditorId([{ role: "EDITOR", personId: null, person: null }, a("EDITOR", "ed2")])).toBe("ed2")
  })

  it("is null with no EDITOR assignment, or none at all (standalone starts blank)", () => {
    expect(defaultRequestEditorId([a("REPORTER", "rep"), a("VIDEOGRAPHER", "v")])).toBeNull()
    expect(defaultRequestEditorId([])).toBeNull()
    expect(defaultRequestEditorId(undefined)).toBeNull()
  })
})

describe("partitionVisualsForStoryDelete", () => {
  it("unplaces IN_PROGRESS and DELIVERED, deletes the rest", () => {
    const visuals = VISUAL_STATUSES.map((status) => ({ id: status, status }))
    const { deleteIds, unplaceIds } = partitionVisualsForStoryDelete(visuals)
    expect(unplaceIds.sort()).toEqual(["DELIVERED", "IN_PROGRESS"])
    expect(deleteIds.sort()).toEqual(["ASSIGNED", "CANCELED", "DECLINED", "PLANNED", "REQUESTED"])
  })

  it("deletes rows with an unknown status and handles an empty list", () => {
    expect(partitionVisualsForStoryDelete([{ id: "x", status: "BOGUS" }])).toEqual({ deleteIds: ["x"], unplaceIds: [] })
    expect(partitionVisualsForStoryDelete([])).toEqual({ deleteIds: [], unplaceIds: [] })
  })

  it("unplaces any request with footage, whatever its status (decision 8)", () => {
    const visuals = VISUAL_STATUSES.map((status) => ({ id: status, status, hasFiles: true }))
    const { deleteIds, unplaceIds } = partitionVisualsForStoryDelete(visuals)
    expect(unplaceIds.sort()).toEqual(["ASSIGNED", "CANCELED", "DECLINED", "DELIVERED", "IN_PROGRESS", "REQUESTED"])
    // A PLANNED credit can't have files; if one somehow claims to, it goes with the story as before.
    expect(deleteIds).toEqual(["PLANNED"])
  })

  it("treats hasFiles false or missing as today's rules", () => {
    const off = VISUAL_STATUSES.map((status) => ({ id: status, status, hasFiles: false }))
    expect(partitionVisualsForStoryDelete(off).unplaceIds.sort()).toEqual(["DELIVERED", "IN_PROGRESS"])
    expect(
      partitionVisualsForStoryDelete([
        { id: "a", status: "REQUESTED", hasFiles: true },
        { id: "b", status: "REQUESTED" },
      ]),
    ).toEqual({ deleteIds: ["b"], unplaceIds: ["a"] })
  })
})

describe("parseDataUrl", () => {
  const ok = (input: string | null | undefined) => {
    const r = parseDataUrl(input)
    if (!r.ok) throw new Error(`expected ok, got: ${r.error}`)
    return r.value
  }

  it("accepts normal https links", () => {
    expect(ok("https://contoso.sharepoint.com/:x:/s/news/abc123?e=xyz")).toBe(
      "https://contoso.sharepoint.com/:x:/s/news/abc123?e=xyz",
    )
    expect(ok("https://docs.google.com/spreadsheets/d/1AbC/edit#gid=0")).toBe(
      "https://docs.google.com/spreadsheets/d/1AbC/edit#gid=0",
    )
  })

  it("accepts an uppercase scheme and normalizes it", () => {
    expect(ok("HTTPS://Example.com/Data")).toBe("https://example.com/Data")
  })

  it("trims surrounding whitespace", () => {
    expect(ok("  https://example.com/a  ")).toBe("https://example.com/a")
  })

  it("maps empty, whitespace and nullish input to null", () => {
    expect(ok("")).toBeNull()
    expect(ok("   ")).toBeNull()
    expect(ok(null)).toBeNull()
    expect(ok(undefined)).toBeNull()
  })

  it("rejects other schemes", () => {
    for (const bad of [
      "http://example.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/x",
      "mailto:a@b.com",
    ]) {
      expect(parseDataUrl(bad).ok, bad).toBe(false)
    }
  })

  it("rejects protocol-relative and scheme-less input", () => {
    for (const bad of ["//example.com/x", "example.com/x", "/relative/path", "www.example.com"]) {
      expect(parseDataUrl(bad).ok, bad).toBe(false)
    }
  })

  it("rejects forms the URL parser would forgive", () => {
    for (const bad of ["https:example.com", "https:/example.com", "https:\\\\example.com"]) {
      expect(parseDataUrl(bad).ok, bad).toBe(false)
    }
  })

  it("rejects credentials in the URL", () => {
    for (const bad of ["https://user:pass@example.com", "https://user@example.com", "https://:pass@example.com"]) {
      expect(parseDataUrl(bad).ok, bad).toBe(false)
    }
  })

  it("rejects input over the length cap but allows exactly the cap", () => {
    const prefix = "https://example.com/"
    expect(parseDataUrl(prefix + "a".repeat(DATA_URL_MAX_LENGTH - prefix.length)).ok).toBe(true)
    expect(parseDataUrl(prefix + "a".repeat(DATA_URL_MAX_LENGTH - prefix.length + 1)).ok).toBe(false)
  })

  it("rejects non-URLs", () => {
    for (const bad of ["not a url", "https://", "https://exa mple.com"]) {
      expect(parseDataUrl(bad).ok, bad).toBe(false)
    }
  })
})

describe("parseVisualLinks", () => {
  const errorsOf = (inputs: (string | null | undefined)[]) => {
    const r = parseVisualLinks(inputs)
    return r.ok ? [] : r.errors
  }

  it("accepts an empty list", () => {
    expect(parseVisualLinks([])).toEqual({ ok: true, value: [] })
  })

  it("normalizes each link and keeps their order", () => {
    expect(parseVisualLinks([" HTTPS://Example.com/b ", "https://example.com/a"])).toEqual({
      ok: true,
      value: ["https://example.com/b", "https://example.com/a"],
    })
  })

  it("drops blank entries", () => {
    expect(parseVisualLinks(["", "https://example.com/a", "   ", null, undefined])).toEqual({
      ok: true,
      value: ["https://example.com/a"],
    })
  })

  it(`allows up to ${VISUAL_LINKS_MAX} links, blanks not counted`, () => {
    const five = Array.from({ length: VISUAL_LINKS_MAX }, (_, i) => `https://example.com/${i}`)
    expect(parseVisualLinks(five).ok).toBe(true)
    expect(parseVisualLinks([...five, "", " "]).ok).toBe(true)

    const errors = errorsOf([...five, "https://example.com/6"])
    expect(errors).toEqual([{ index: null, message: `A request can have up to ${VISUAL_LINKS_MAX} links` }])
  })

  it("names a bad link by its position as typed, counting blanks", () => {
    const errors = errorsOf(["https://example.com/a", "", "http://example.com/c"])
    expect(errors).toEqual([{ index: 2, message: "Link 3: Link must start with https://" }])
  })

  it("reports every bad link, not just the first", () => {
    const errors = errorsOf(["javascript:alert(1)", "https://example.com/ok", "https://user:pw@example.com/"])
    expect(errors.map((e) => e.index)).toEqual([0, 2])
    expect(errors[0].message).toMatch(/^Link 1: /)
    expect(errors[1].message).toMatch(/^Link 3: .*username or password/)
  })
})

describe("visualLinks", () => {
  it("uses links when there are any, ignoring the legacy dataUrl", () => {
    expect(visualLinks({ links: ["https://a.example/", "https://b.example/"], dataUrl: "https://old.example/" }))
      .toEqual(["https://a.example/", "https://b.example/"])
  })

  it("falls back to the legacy dataUrl when links is empty or missing", () => {
    expect(visualLinks({ links: [], dataUrl: "https://old.example/" })).toEqual(["https://old.example/"])
    expect(visualLinks({ dataUrl: "https://old.example/" })).toEqual(["https://old.example/"])
    expect(visualLinks({ links: null, dataUrl: "https://old.example/" })).toEqual(["https://old.example/"])
  })

  it("returns none when neither is set", () => {
    expect(visualLinks({ links: [], dataUrl: null })).toEqual([])
    expect(visualLinks({ links: [], dataUrl: "  " })).toEqual([])
    expect(visualLinks({})).toEqual([])
  })

  it("returns a copy, not the stored array", () => {
    const links = ["https://a.example/"]
    const out = visualLinks({ links })
    out.push("x")
    expect(links).toHaveLength(1)
  })
})

describe("linkHref", () => {
  it("returns the normalized href for a safe link and null for anything else", () => {
    expect(linkHref("https://example.com/a")).toBe("https://example.com/a")
    expect(linkHref("javascript:alert(1)")).toBeNull()
    expect(linkHref("http://example.com/")).toBeNull()
    expect(linkHref("")).toBeNull()
  })
})

describe("linksFromInput", () => {
  it("uses links when sent, including [] to clear", () => {
    expect(linksFromInput({ links: ["https://a.example/"] })).toEqual(["https://a.example/"])
    expect(linksFromInput({ links: [] })).toEqual([])
    expect(linksFromInput({ links: ["https://a.example/"], dataUrl: "https://old.example/" })).toEqual(["https://a.example/"])
  })

  it("maps a legacy dataUrl into a list, and a cleared one to []", () => {
    expect(linksFromInput({ dataUrl: "https://old.example/" })).toEqual(["https://old.example/"])
    expect(linksFromInput({ dataUrl: null })).toEqual([])
  })

  it("is undefined when neither was sent, so a PATCH leaves links alone", () => {
    expect(linksFromInput({})).toBeUndefined()
  })
})

// ─── Video edit requests (docs/video-edit-requests.md) ─────────────────────────

describe("visualTypeLabel", () => {
  it("calls a VIDEO request a Video edit but keeps a PLANNED credit as Video", () => {
    expect(visualTypeLabel("VIDEO", "PLANNED")).toBe("Video")
    for (const status of REQUEST_STATUSES) expect(visualTypeLabel("VIDEO", status), status).toBe("Video edit")
    expect(visualTypeLabel("VIDEO")).toBe("Video edit")
  })

  it("leaves the other types alone and passes unknown types through", () => {
    for (const t of ["PHOTO", "GRAPHIC", "MAP"] as const) {
      expect(visualTypeLabel(t, "PLANNED")).toBe(VISUAL_TYPE_LABELS[t])
      expect(visualTypeLabel(t, "REQUESTED")).toBe(REQUEST_TYPE_LABELS[t])
      expect(REQUEST_TYPE_LABELS[t]).toBe(VISUAL_TYPE_LABELS[t])
    }
    expect(visualTypeLabel("HOLOGRAM", "REQUESTED")).toBe("HOLOGRAM")
  })
})

describe("videoEditProblems", () => {
  // A complete Video edit the requester shot, with a footage folder.
  const shot: VideoEditInput = {
    type: "VIDEO",
    description: null,
    videoHeadline: "Rally at the Capitol",
    videoDescription: "Hundreds gathered in Salem on Tuesday.",
    videoShotByRequester: true,
    videoWithStory: true,
    videoEvergreen: false,
    footageUrl: "https://example.sharepoint.com/sites/x/FOOTAGE",
  }
  // A complete Video edit someone else shot, found online.
  const notShot: VideoEditInput = {
    ...shot,
    footageUrl: null,
    videoShotByRequester: false,
    videoCredit: "Courtesy of KOIN 6",
    videoSourceUrl: "https://www.youtube.com/watch?v=abc",
    videoPermission: true,
  }
  const fields = (v: VideoEditInput) => videoEditProblems(v).map((p) => p.field)

  it("accepts a complete request either way", () => {
    expect(videoEditProblems(shot)).toEqual([])
    expect(videoEditProblems(notShot)).toEqual([])
  })

  it("doesn't require 'What do you need?' on a Video edit, but does on every other type", () => {
    expect(fields({ ...shot, description: undefined })).toEqual([])
    expect(fields({ ...shot, description: "  " })).toEqual([])
    for (const type of ["PHOTO", "GRAPHIC", "MAP"]) {
      for (const description of [undefined, null, "", "   "]) {
        expect(videoEditProblems({ type, description }), `${type} ${JSON.stringify(description)}`).toEqual([
          { field: "description", message: "Describe what you need" },
        ])
      }
      expect(videoEditProblems({ type, description: "Portrait" })).toEqual([])
    }
  })

  it("ignores every video field on other types", () => {
    expect(videoEditProblems({ type: "PHOTO", description: "Portrait", videoShotByRequester: false, videoSourceUrl: "javascript:x" })).toEqual([])
  })

  it("requires the headline, description and the three yes/no answers", () => {
    expect(fields({ type: "VIDEO", footageUrl: shot.footageUrl })).toEqual([
      "videoHeadline",
      "videoDescription",
      "videoShotByRequester",
      "videoWithStory",
      "videoEvergreen",
    ])
    expect(fields({ ...shot, videoHeadline: "   ", videoDescription: "\n" })).toEqual(["videoHeadline", "videoDescription"])
    // false is an answer; only null/undefined is missing.
    expect(fields({ ...shot, videoWithStory: false, videoEvergreen: false })).toEqual([])
    expect(fields({ ...shot, videoWithStory: null })).toEqual(["videoWithStory"])
  })

  it("caps the headline at 100 and the description at 5,000, counting trimmed text", () => {
    expect(fields({ ...shot, videoHeadline: "x".repeat(VIDEO_HEADLINE_MAX) })).toEqual([])
    expect(fields({ ...shot, videoHeadline: ` ${"x".repeat(VIDEO_HEADLINE_MAX)} ` })).toEqual([])
    expect(videoEditProblems({ ...shot, videoHeadline: "x".repeat(VIDEO_HEADLINE_MAX + 1) })).toEqual([
      { field: "videoHeadline", message: "The suggested headline must be 100 characters or fewer" },
    ])
    expect(fields({ ...shot, videoDescription: "x".repeat(VIDEO_DESCRIPTION_MAX) })).toEqual([])
    expect(videoEditProblems({ ...shot, videoDescription: "x".repeat(VIDEO_DESCRIPTION_MAX + 1) })).toEqual([
      { field: "videoDescription", message: "The suggested description must be 5,000 characters or fewer" },
    ])
  })

  describe("not shot by the requester (the No branch)", () => {
    it("requires who to credit", () => {
      for (const videoCredit of [undefined, null, "", "  "]) {
        expect(fields({ ...notShot, videoCredit }), JSON.stringify(videoCredit)).toEqual(["videoCredit"])
      }
      expect(fields({ ...notShot, videoCredit: "x".repeat(VIDEO_CREDIT_MAX) })).toEqual([])
      expect(fields({ ...notShot, videoCredit: "x".repeat(VIDEO_CREDIT_MAX + 1) })).toEqual(["videoCredit"])
    })

    it("requires the written-permission box to be checked: false and missing are both refused", () => {
      for (const videoPermission of [false, null, undefined]) {
        expect(videoEditProblems({ ...notShot, videoPermission }), String(videoPermission)).toEqual([
          { field: "videoPermission", message: "Confirm that you have written permission to use this video" },
        ])
      }
    })

    it("makes the online link optional, but https only when given", () => {
      expect(fields({ ...notShot, videoSourceUrl: null, footageUrl: shot.footageUrl })).toEqual([])
      for (const bad of ["http://youtube.com/x", "javascript:alert(1)", "youtube.com/x"]) {
        expect(fields({ ...notShot, videoSourceUrl: bad, footageUrl: shot.footageUrl }), bad).toEqual(["videoSourceUrl"])
      }
    })

    it("reports everything missing at once", () => {
      expect(fields({ ...notShot, videoCredit: null, videoSourceUrl: null, videoPermission: false })).toEqual([
        "videoCredit",
        "videoPermission",
        "footage",
      ])
    })
  })

  it("doesn't ask for the No-branch fields when the requester shot it", () => {
    expect(fields({ ...shot, videoCredit: null, videoPermission: false, videoSourceUrl: "javascript:x" })).toEqual([])
  })

  describe("footage: at least one source", () => {
    const none: VideoEditInput = { ...shot, footageUrl: null }

    it("fails with none", () => {
      expect(videoEditProblems(none)).toEqual([
        {
          field: "footage",
          message: "Add footage: a footage folder link or files, or a link to where the video is online if you didn't shoot it",
        },
      ])
      expect(fields({ ...none, footageUrl: "   " })).toEqual(["footage"])
    })

    it("accepts a folder link alone, files alone, or queued files alone", () => {
      expect(fields({ ...none, footageUrl: "https://example.com/f" })).toEqual([])
      expect(fields({ ...none, fileCount: 1 })).toEqual([])
      expect(fields({ ...none, filesQueued: true })).toEqual([])
      expect(fields({ ...none, fileCount: 0, filesQueued: false })).toEqual(["footage"])
    })

    it("counts the online link only when the requester didn't shoot it", () => {
      expect(fields({ ...notShot, footageUrl: null })).toEqual([])
      expect(fields({ ...none, videoSourceUrl: "https://www.youtube.com/watch?v=abc" })).toEqual(["footage"])
    })

    it("rejects a non-https folder link, which then doesn't count as footage", () => {
      expect(fields({ ...none, footageUrl: "http://example.com/f" })).toEqual(["footageUrl", "footage"])
      expect(fields({ ...none, footageUrl: "http://example.com/f", fileCount: 2 })).toEqual(["footageUrl"])
    })
  })
})

describe("videoEditColumns", () => {
  const full: VideoEditInput = {
    type: "VIDEO",
    videoHeadline: "  Rally  ",
    videoDescription: " Crowd in Salem ",
    videoShotByRequester: false,
    videoCredit: " KOIN 6 ",
    videoSourceUrl: " HTTPS://YouTube.com/watch?v=abc ",
    videoPermission: true,
    videoWithStory: false,
    videoEvergreen: true,
    footageUrl: "",
  }

  it("stores trimmed text, normalized links and blanks as null", () => {
    expect(videoEditColumns(full)).toEqual({
      videoHeadline: "Rally",
      videoDescription: "Crowd in Salem",
      videoShotByRequester: false,
      videoCredit: "KOIN 6",
      videoSourceUrl: "https://youtube.com/watch?v=abc",
      videoPermission: true,
      videoWithStory: false,
      videoEvergreen: true,
      footageUrl: null,
    })
  })

  it("clears the not-shot-by-me columns when the requester shot it", () => {
    const c = videoEditColumns({ ...full, videoShotByRequester: true })
    expect(c.videoShotByRequester).toBe(true)
    expect(c.videoCredit).toBeNull()
    expect(c.videoSourceUrl).toBeNull()
    expect(c.videoPermission).toBeNull()
    expect(c.videoHeadline).toBe("Rally")
  })

  it("nulls every column for other types, so changing away from Video edit clears them", () => {
    const c = videoEditColumns({ ...full, type: "PHOTO" })
    expect(Object.values(c).every((value) => value === null)).toBe(true)
    expect(Object.keys(c)).toHaveLength(9)
  })
})

describe("requestDisplayName", () => {
  it("uses the description when there is one", () => {
    expect(requestDisplayName({ type: "VIDEO", description: " 60-second cut ", videoHeadline: "Rally" })).toBe("60-second cut")
    expect(requestDisplayName({ type: "PHOTO", description: "Portrait" })).toBe("Portrait")
  })

  it("falls back to a Video edit's suggested headline", () => {
    expect(requestDisplayName({ type: "VIDEO", description: null, videoHeadline: " Rally at the Capitol " })).toBe("Rally at the Capitol")
    expect(requestDisplayName({ type: "VIDEO", description: "  ", videoHeadline: "Rally" })).toBe("Rally")
  })

  it("never uses a headline on another type, and falls back to '<Type> request'", () => {
    expect(requestDisplayName({ type: "PHOTO", description: "", videoHeadline: "Stale" })).toBe("Photo request")
    expect(requestDisplayName({ type: "VIDEO", description: null, videoHeadline: null })).toBe("Video edit request")
  })
})

describe("delivery link", () => {
  const SHOOTER = "person-shooter"
  const delivered = (status = "DELIVERED"): VisualPermissionTarget => ({ status, personId: SHOOTER, requestedById: "person-reporter" })

  it("lets the assignee or an elevated role add or fix it, only once DELIVERED", () => {
    const can = (actor: VisualActor, status: string) => canActOnVisual(actor, delivered(status), "deliveredLink")
    expect(can({ role: "PRODUCER", personId: SHOOTER }, "DELIVERED")).toBe(true)
    expect(can({ role: "SUPERVISOR", personId: "person-desk" }, "DELIVERED")).toBe(true)
    expect(can({ role: "ADMIN", personId: null }, "DELIVERED")).toBe(true)
    // The requester and anyone else may not.
    expect(can({ role: "PRODUCER", personId: "person-reporter" }, "DELIVERED")).toBe(false)
    expect(can({ role: "PRODUCER", personId: "person-stranger" }, "DELIVERED")).toBe(false)
    expect(can({ role: "VIEWER", personId: SHOOTER }, "DELIVERED")).toBe(false)
    // Before delivery it's part of Mark delivered; after a decline or cancel there's no finished work.
    for (const status of ["PLANNED", "REQUESTED", "ASSIGNED", "IN_PROGRESS", "DECLINED", "CANCELED"]) {
      expect(can({ role: "ADMIN", personId: SHOOTER }, status), status).toBe(false)
    }
  })

  it("is labeled for a video on a Video edit", () => {
    expect(deliveredLinkLabel("VIDEO")).toBe("YouTube or published video link")
    expect(deliveredLinkRowLabel("VIDEO")).toBe("Published video")
    for (const t of ["PHOTO", "GRAPHIC", "MAP"]) {
      expect(deliveredLinkLabel(t)).toBe("Link to the finished work")
      expect(deliveredLinkRowLabel(t)).toBe("Finished work")
    }
  })
})

describe("visualRequestCreateData for a Video edit", () => {
  const video = {
    type: "VIDEO",
    description: "   ",
    priority: "NORMAL",
    videoHeadline: "Rally at the Capitol",
    videoDescription: "Crowd in Salem",
    videoShotByRequester: true,
    videoCredit: "Left over from a No answer",
    videoPermission: true,
    videoWithStory: true,
    videoEvergreen: false,
    footageUrl: "https://example.com/footage",
    filesQueued: false,
  }

  it("stores a blank description as null and maps the video columns", () => {
    const data = visualRequestCreateData(video, "p", null)
    expect(data.description).toBeNull()
    expect(data.videoHeadline).toBe("Rally at the Capitol")
    expect(data.footageUrl).toBe("https://example.com/footage")
    expect(data.videoWithStory).toBe(true)
    expect(data.videoEvergreen).toBe(false)
  })

  it("drops No-branch answers when the requester shot it, and never stores filesQueued", () => {
    const data = visualRequestCreateData(video, "p", null)
    expect(data.videoCredit).toBeNull()
    expect(data.videoPermission).toBeNull()
    expect(data).not.toHaveProperty("filesQueued")
  })

  it("stores no video columns on a photo request even if a body sent them", () => {
    const data = visualRequestCreateData({ ...video, type: "PHOTO", description: "Portrait" }, "p", null)
    expect(data.description).toBe("Portrait")
    expect(data.videoHeadline).toBeNull()
    expect(data.footageUrl).toBeNull()
  })
})

describe("requestDetailsPatch (PATCH against the merged row)", () => {
  const blankVideo = Object.fromEntries(VIDEO_EDIT_FIELDS.map((f) => [f, null]))
  const photo = { type: "PHOTO", description: "Portrait of the new chief", ...blankVideo }
  const video = {
    ...blankVideo,
    type: "VIDEO",
    description: null,
    videoHeadline: "Rally",
    videoDescription: "Crowd in Salem",
    videoShotByRequester: true,
    videoWithStory: true,
    videoEvergreen: false,
    footageUrl: "https://example.com/footage",
  }
  // A VIDEO request filed before Dec 22: a description, no video fields.
  const legacyVideo = { ...blankVideo, type: "VIDEO", description: "Cut the rally footage" }
  const fields = (r: ReturnType<typeof requestDetailsPatch>) => r.problems.map((p) => p.field)

  it("refuses blanking a photo request's description", () => {
    for (const description of ["", "   ", null]) {
      const r = requestDetailsPatch(photo, { description })
      expect(r.problems, JSON.stringify(description)).toEqual([{ field: "description", message: "Describe what you need" }])
    }
  })

  it("stores an edited description trimmed, and leaves it alone when not sent", () => {
    expect(requestDetailsPatch(photo, { description: "  New brief  " })).toEqual({
      problems: [],
      description: "New brief",
      videoColumns: null,
      conflict: null,
    })
    expect(requestDetailsPatch(photo, { notes: "x" } as never).description).toBeUndefined()
  })

  it("lets a Video edit's description be blanked, stored as null", () => {
    const r = requestDetailsPatch({ ...video, description: "Old brief" }, { description: "  " })
    expect(r.problems).toEqual([])
    expect(r.description).toBeNull()
  })

  it("checks a Video edit change against the merged row and rewrites all nine columns", () => {
    const r = requestDetailsPatch(video, { videoHeadline: " New headline " })
    expect(r.problems).toEqual([])
    expect(r.videoColumns).toMatchObject({ videoHeadline: "New headline", footageUrl: "https://example.com/footage" })
    expect(Object.keys(r.videoColumns!)).toHaveLength(9)
    expect(fields(requestDetailsPatch(video, { videoHeadline: "" }))).toEqual(["videoHeadline"])
    expect(fields(requestDetailsPatch(video, { footageUrl: null }))).toEqual(["footage"])
  })

  it("enforces the No branch when switching to 'not shot by me'", () => {
    expect(fields(requestDetailsPatch(video, { videoShotByRequester: false }))).toEqual(["videoCredit", "videoPermission"])
    const ok = requestDetailsPatch(video, { videoShotByRequester: false, videoCredit: "KOIN 6", videoPermission: true })
    expect(ok.problems).toEqual([])
    expect(ok.videoColumns).toMatchObject({ videoCredit: "KOIN 6", videoPermission: true })
  })

  it("clears the No-branch columns when switching back to Yes", () => {
    const noBranch = { ...video, videoShotByRequester: false, videoCredit: "KOIN 6", videoPermission: true, videoSourceUrl: "https://youtube.com/x" }
    const r = requestDetailsPatch(noBranch, { videoShotByRequester: true })
    expect(r.videoColumns).toMatchObject({ videoShotByRequester: true, videoCredit: null, videoPermission: null, videoSourceUrl: null })
  })

  it("leaves a legacy VIDEO request alone when nothing video is touched", () => {
    expect(requestDetailsPatch(legacyVideo, {})).toEqual({ problems: [], description: undefined, videoColumns: null, conflict: null })
    expect(requestDetailsPatch(legacyVideo, { description: "New brief" }).problems).toEqual([])
  })

  it("asks a legacy VIDEO request for the fields once any video field is saved", () => {
    expect(fields(requestDetailsPatch(legacyVideo, { videoHeadline: "Rally" }))).toEqual([
      "videoDescription",
      "videoShotByRequester",
      "videoWithStory",
      "videoEvergreen",
      "footage",
    ])
  })

  it("requires the Video edit fields when changing a request's type to VIDEO", () => {
    expect(fields(requestDetailsPatch(photo, { type: "VIDEO" }))).toContain("videoHeadline")
    const r = requestDetailsPatch(photo, { ...video, type: "VIDEO" })
    expect(r.problems).toEqual([])
    expect(r.videoColumns?.videoHeadline).toBe("Rally")
  })

  it("clears the video columns when changing away from VIDEO, and asks for a description if there's none", () => {
    expect(fields(requestDetailsPatch(video, { type: "PHOTO" }))).toEqual(["description"])
    const r = requestDetailsPatch(video, { type: "PHOTO", description: "Portrait" })
    expect(r.problems).toEqual([])
    expect(Object.values(r.videoColumns!).every((v) => v === null)).toBe(true)
  })

  it("ignores video fields sent for another type", () => {
    expect(requestDetailsPatch(photo, { videoHeadline: "Stray" })).toEqual({
      problems: [],
      description: undefined,
      videoColumns: null,
      conflict: null,
    })
  })

  it("refuses changing away from VIDEO while it has files, with a 409 conflict", () => {
    expect(requestDetailsPatch(video, { type: "PHOTO", description: "Portrait" }, 2).conflict).toBe("Remove the uploaded footage first")
    expect(requestDetailsPatch(video, { type: "PHOTO", description: "Portrait" }, 0).conflict).toBeNull()
    // Editing a Video edit that has files, or re-sending its own type, is fine.
    expect(requestDetailsPatch(video, { type: "VIDEO", videoHeadline: "New" }, 2).conflict).toBeNull()
    expect(requestDetailsPatch(video, { videoHeadline: "New" }, 2).conflict).toBeNull()
  })

  it("counts files as footage on the merged row", () => {
    expect(requestDetailsPatch(video, { footageUrl: null }, 1).problems).toEqual([])
  })
})

// ─── Footage permissions (docs/video-edit-requests.md §5, decisions 5 and 14) ──

describe("footage permissions", () => {
  const REQUESTER = "person-requester"
  const EDITOR = "person-editor"
  const ASSIGNEE = "person-assignee"
  const UPLOADER = "person-uploader"
  const BYSTANDER = "person-bystander"
  const ELEVATED = ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR"]
  const OPEN = ["REQUESTED", "ASSIGNED", "IN_PROGRESS"]
  const TERMINAL = ["DELIVERED", "DECLINED", "CANCELED"]
  const REQUEST = VISUAL_STATUSES.filter((s) => s !== "PLANNED")

  const producer = (personId: string | null): VisualActor => ({ role: "PRODUCER", personId })
  const request = (status: string, over: Partial<VisualPermissionTarget> = {}): VisualPermissionTarget => ({
    status,
    type: "VIDEO",
    requestedById: REQUESTER,
    editorId: EDITOR,
    personId: status === "REQUESTED" ? null : ASSIGNEE,
    footageDeleteAfter: null,
    footageDeletedAt: null,
    ...over,
  })
  const file = (over: Partial<FootageFileTarget> = {}): FootageFileTarget => ({
    uploadedById: UPLOADER,
    status: "COMPLETE",
    deletedAt: null,
    ...over,
  })

  describe("upload", () => {
    it("lets the requester, editor, assignee and elevated roles upload to an open Video edit", () => {
      for (const status of OPEN) {
        const v = request(status, { personId: ASSIGNEE })
        for (const who of [REQUESTER, EDITOR, ASSIGNEE]) {
          expect(canActOnVisual(producer(who), v, "upload"), `${who} ${status}`).toBe(true)
        }
        for (const role of ELEVATED) {
          expect(canActOnVisual({ role, personId: BYSTANDER }, v, "upload"), `${role} ${status}`).toBe(true)
        }
      }
    })

    it("refuses another producer, a VIEWER and an unlinked account", () => {
      const v = request("ASSIGNED")
      expect(canActOnVisual(producer(BYSTANDER), v, "upload")).toBe(false)
      expect(canActOnVisual({ role: "VIEWER", personId: REQUESTER }, v, "upload")).toBe(false)
      expect(canActOnVisual(producer(null), v, "upload")).toBe(false)
      // An unlinked account doesn't match a request whose editor is unset.
      expect(canActOnVisual(producer(null), request("ASSIGNED", { editorId: null }), "upload")).toBe(false)
    })

    it("refuses once the request is finished, and on PLANNED credits", () => {
      for (const status of [...TERMINAL, "PLANNED"]) {
        expect(canActOnVisual({ role: "ADMIN", personId: REQUESTER }, request(status), "upload"), status).toBe(false)
      }
    })

    it("is Video edit only: Photo, Graphic, Map and an unknown type are refused (decision 3)", () => {
      for (const type of ["PHOTO", "GRAPHIC", "MAP", undefined]) {
        expect(canActOnVisual({ role: "ADMIN", personId: REQUESTER }, request("ASSIGNED", { type }), "upload"), String(type)).toBe(false)
      }
    })

    it("treats a target with no editorId as having no editor", () => {
      const v = request("ASSIGNED")
      delete v.editorId
      expect(canActOnVisual(producer(EDITOR), v, "upload")).toBe(false)
    })
  })

  describe("downloadFootage (decision 5)", () => {
    it("allows the requester, editor, assignee and elevated roles, in every request status", () => {
      for (const status of REQUEST) {
        const v = request(status, { personId: ASSIGNEE })
        for (const who of [REQUESTER, EDITOR, ASSIGNEE]) {
          expect(canActOnVisual(producer(who), v, "downloadFootage"), `${who} ${status} all`).toBe(true)
          expect(canActOnVisual(producer(who), v, "downloadFootage", file()), `${who} ${status} one`).toBe(true)
        }
        for (const role of ELEVATED) {
          expect(canActOnVisual({ role, personId: null }, v, "downloadFootage", file()), `${role} ${status}`).toBe(true)
        }
      }
    })

    it("refuses another producer (even the uploader), a VIEWER and an unlinked account", () => {
      const v = request("IN_PROGRESS")
      expect(canActOnVisual(producer(BYSTANDER), v, "downloadFootage", file())).toBe(false)
      expect(canActOnVisual(producer(UPLOADER), v, "downloadFootage", file())).toBe(false)
      expect(canActOnVisual({ role: "VIEWER", personId: REQUESTER }, v, "downloadFootage", file())).toBe(false)
      expect(canActOnVisual(producer(null), v, "downloadFootage", file())).toBe(false)
    })

    it("refuses a deleted file for everyone, and everything once the footage is purged", () => {
      const admin: VisualActor = { role: "ADMIN", personId: REQUESTER }
      expect(canActOnVisual(admin, request("DELIVERED"), "downloadFootage", file({ deletedAt: new Date() }))).toBe(false)
      const purged = request("DELIVERED", { footageDeletedAt: new Date() })
      expect(canActOnVisual(admin, purged, "downloadFootage")).toBe(false)
      expect(canActOnVisual(admin, purged, "downloadFootage", file())).toBe(false)
    })

    it("refuses a file that's still uploading", () => {
      expect(canActOnVisual(producer(REQUESTER), request("ASSIGNED"), "downloadFootage", file({ status: "UPLOADING" }))).toBe(false)
    })
  })

  describe("deleteFile (decision 14)", () => {
    it("lets the uploader, the assignee and elevated roles delete, while the request is open", () => {
      for (const status of OPEN) {
        const v = request(status, { personId: ASSIGNEE })
        expect(canActOnVisual(producer(UPLOADER), v, "deleteFile", file()), `uploader ${status}`).toBe(true)
        expect(canActOnVisual(producer(ASSIGNEE), v, "deleteFile", file()), `assignee ${status}`).toBe(true)
        for (const role of ELEVATED) {
          expect(canActOnVisual({ role, personId: BYSTANDER }, v, "deleteFile", file()), `${role} ${status}`).toBe(true)
        }
      }
    })

    it("refuses the requester and editor for someone else's file, and anyone else", () => {
      const v = request("ASSIGNED")
      expect(canActOnVisual(producer(REQUESTER), v, "deleteFile", file())).toBe(false)
      expect(canActOnVisual(producer(EDITOR), v, "deleteFile", file())).toBe(false)
      expect(canActOnVisual(producer(BYSTANDER), v, "deleteFile", file())).toBe(false)
      expect(canActOnVisual({ role: "VIEWER", personId: UPLOADER }, v, "deleteFile", file())).toBe(false)
      // The requester may delete a file they uploaded themselves.
      expect(canActOnVisual(producer(REQUESTER), v, "deleteFile", file({ uploadedById: REQUESTER }))).toBe(true)
    })

    it("doesn't match an unlinked account to a file whose uploader is gone", () => {
      expect(canActOnVisual(producer(null), request("ASSIGNED"), "deleteFile", file({ uploadedById: null }))).toBe(false)
    })

    it("without a file, only the assignee and elevated roles qualify", () => {
      const v = request("ASSIGNED")
      expect(canActOnVisual(producer(UPLOADER), v, "deleteFile")).toBe(false)
      expect(canActOnVisual(producer(ASSIGNEE), v, "deleteFile")).toBe(true)
    })

    it("is locked once the request is finished, and for an already deleted file", () => {
      for (const status of TERMINAL) {
        expect(canActOnVisual({ role: "ADMIN", personId: UPLOADER }, request(status), "deleteFile", file()), status).toBe(false)
      }
      expect(canActOnVisual({ role: "ADMIN", personId: null }, request("ASSIGNED"), "deleteFile", file({ deletedAt: new Date() }))).toBe(false)
    })
  })

  describe("extendFootage", () => {
    const closed = (status: string, over: Partial<VisualPermissionTarget> = {}) =>
      request(status, { personId: ASSIGNEE, footageDeleteAfter: new Date("2027-02-21T08:00:00Z"), ...over })

    it("lets the assignee and elevated roles extend a closed request's footage", () => {
      for (const status of TERMINAL) {
        expect(canActOnVisual(producer(ASSIGNEE), closed(status), "extendFootage"), `assignee ${status}`).toBe(true)
        for (const role of ELEVATED) {
          expect(canActOnVisual({ role, personId: null }, closed(status), "extendFootage"), `${role} ${status}`).toBe(true)
        }
      }
    })

    it("refuses the requester, editor and anyone else", () => {
      for (const who of [REQUESTER, EDITOR, UPLOADER, BYSTANDER]) {
        expect(canActOnVisual(producer(who), closed("DELIVERED"), "extendFootage"), who).toBe(false)
      }
      expect(canActOnVisual({ role: "VIEWER", personId: ASSIGNEE }, closed("DELIVERED"), "extendFootage")).toBe(false)
    })

    it("needs a delete date, footage not yet deleted, and a finished request", () => {
      const admin: VisualActor = { role: "ADMIN", personId: null }
      expect(canActOnVisual(admin, closed("DELIVERED", { footageDeleteAfter: null }), "extendFootage")).toBe(false)
      expect(canActOnVisual(admin, closed("DELIVERED", { footageDeletedAt: new Date() }), "extendFootage")).toBe(false)
      for (const status of OPEN) expect(canActOnVisual(admin, closed(status), "extendFootage"), status).toBe(false)
    })

    it("accepts dates as ISO strings, as an API response carries them", () => {
      const v = closed("DELIVERED", { footageDeleteAfter: "2027-02-21T08:00:00.000Z" })
      expect(canActOnVisual(producer(ASSIGNEE), v, "extendFootage")).toBe(true)
    })
  })
})
