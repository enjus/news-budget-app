import { describe, it, expect } from "vitest"
import {
  assigneeNoticeEmail,
  assignNoticeRecipients,
  previousAssigneeEmail,
  requesterAssignedEmail,
  type AssignNoticeInput,
  type AssignNoticePerson,
  PURGE_ACTOR,
  requesterNoticeEmail,
  outcomeNoticeRecipients,
  deskAssignedEmail,
  footageWarningEmail,
  footageWarningRecipients,
  assignmentListRecipients,
  ASSIGNMENT_ROUTING_KEY,
  isRoutingKey,
  type NoticePerson,
  type RequesterNoticeInput,
  deskRecipients,
  deskRecipientSource,
  validateEmailList,
  DESK_LIST_MAX_ADDRESSES,
  DESK_LIST_MAX_LENGTH,
  parseEmailList,
  storyDeletedEmail,
  storyDeletedNotices,
  visualRequestEmail,
  type DeletedStoryNotice,
  type VisualRequestEmailInput,
  videoEditRows,
} from "@/lib/visual-notifications"

describe("parseEmailList", () => {
  it("returns nothing for an unset, empty, or whitespace list", () => {
    expect(parseEmailList(undefined)).toEqual([])
    expect(parseEmailList(null)).toEqual([])
    expect(parseEmailList("")).toEqual([])
    expect(parseEmailList("  , ,")).toEqual([])
  })

  it("trims entries and drops blanks", () => {
    expect(parseEmailList(" a@x.com ,, b@x.com ,")).toEqual(["a@x.com", "b@x.com"])
  })

  it("dedupes case-insensitively, keeping the first spelling", () => {
    expect(parseEmailList("Desk@x.com, desk@x.com, DESK@X.COM, c@x.com")).toEqual(["Desk@x.com", "c@x.com"])
  })
})

describe("deskRecipients", () => {
  const env = {
    VISUAL_REQUEST_EMAILS_PHOTO: "photo@x.com",
    VISUAL_REQUEST_EMAILS_GRAPHIC: "graphics@x.com, dave@x.com",
    VISUAL_REQUEST_EMAILS_VIDEO: "video@x.com",
  }

  it("routes each type to its own list, and Map to the graphic list", () => {
    expect(deskRecipients("PHOTO", env)).toEqual(["photo@x.com"])
    expect(deskRecipients("GRAPHIC", env)).toEqual(["graphics@x.com", "dave@x.com"])
    expect(deskRecipients("MAP", env)).toEqual(["graphics@x.com", "dave@x.com"])
    expect(deskRecipients("VIDEO", env)).toEqual(["video@x.com"])
  })

  it("is empty for an unknown type or an unset list", () => {
    expect(deskRecipients("HOLOGRAM", env)).toEqual([])
    expect(deskRecipients("VIDEO", { ...env, VISUAL_REQUEST_EMAILS_VIDEO: undefined })).toEqual([])
    expect(deskRecipients("PHOTO", {})).toEqual([])
  })

  it("never reads process.env on its own", () => {
    expect(deskRecipients("PHOTO", { VISUAL_REQUEST_EMAILS_GRAPHIC: "g@x.com" })).toEqual([])
  })
})

describe("deskRecipients with the routing table (slice 3 §14)", () => {
  const env = {
    VISUAL_REQUEST_EMAILS_PHOTO: "photo-env@x.com",
    VISUAL_REQUEST_EMAILS_GRAPHIC: "graphic-env@x.com",
    VISUAL_REQUEST_EMAILS_VIDEO: "video-env@x.com",
  }
  const row = (type: string, emails: string) => ({ type, emails })

  it("uses a type's own row when it has addresses", () => {
    const rows = [row("PHOTO", "photo-db@x.com, b@x.com"), row("GRAPHIC", "graphic-db@x.com"), row("VIDEO", "video-db@x.com")]
    expect(deskRecipients("PHOTO", env, rows)).toEqual(["photo-db@x.com", "b@x.com"])
    expect(deskRecipients("GRAPHIC", env, rows)).toEqual(["graphic-db@x.com"])
    expect(deskRecipients("VIDEO", env, rows)).toEqual(["video-db@x.com"])
    expect(deskRecipientSource("PHOTO", env, rows)).toBe("table")
  })

  it("falls back to the env var with no row", () => {
    expect(deskRecipients("PHOTO", env, [row("GRAPHIC", "graphic-db@x.com")])).toEqual(["photo-env@x.com"])
    expect(deskRecipientSource("PHOTO", env, [])).toBe("env")
  })

  it("falls back to the env var when the row is empty or only separators", () => {
    for (const emails of ["", "   ", " , ,"]) {
      expect(deskRecipients("VIDEO", env, [row("VIDEO", emails)]), JSON.stringify(emails)).toEqual(["video-env@x.com"])
    }
  })

  it("Map: its own row, then the Graphic row, then the Graphic env var", () => {
    expect(deskRecipients("MAP", env, [row("MAP", "map-db@x.com"), row("GRAPHIC", "graphic-db@x.com")])).toEqual(["map-db@x.com"])
    expect(deskRecipientSource("MAP", env, [row("MAP", "map-db@x.com")])).toBe("table")

    expect(deskRecipients("MAP", env, [row("GRAPHIC", "graphic-db@x.com")])).toEqual(["graphic-db@x.com"])
    expect(deskRecipientSource("MAP", env, [row("GRAPHIC", "graphic-db@x.com")])).toBe("graphic table")

    expect(deskRecipients("MAP", env, [])).toEqual(["graphic-env@x.com"])
    expect(deskRecipientSource("MAP", env, [])).toBe("env")
  })

  it("Map with its own empty row still follows Graphic", () => {
    const rows = [row("MAP", " "), row("GRAPHIC", "graphic-db@x.com")]
    expect(deskRecipients("MAP", env, rows)).toEqual(["graphic-db@x.com"])
    expect(deskRecipients("MAP", env, [row("MAP", "")])).toEqual(["graphic-env@x.com"])
  })

  it("only Map follows Graphic: other types never borrow another row", () => {
    expect(deskRecipients("PHOTO", {}, [row("GRAPHIC", "graphic-db@x.com")])).toEqual([])
    expect(deskRecipients("VIDEO", {}, [row("PHOTO", "photo-db@x.com")])).toEqual([])
  })

  it("is empty, source none, when nothing is configured or the type is unknown", () => {
    expect(deskRecipients("PHOTO", {}, [])).toEqual([])
    expect(deskRecipientSource("PHOTO", {}, [])).toBe("none")
    expect(deskRecipients("HOLOGRAM", env, [row("HOLOGRAM", "h@x.com")])).toEqual([])
    expect(deskRecipientSource("HOLOGRAM", env, [])).toBe("none")
  })

  it("keeps slice 2 behavior when no rows are passed", () => {
    expect(deskRecipients("GRAPHIC", env)).toEqual(["graphic-env@x.com"])
    expect(deskRecipients("MAP", env)).toEqual(["graphic-env@x.com"])
  })
})

describe("validateEmailList", () => {
  it("normalizes a good list: trimmed, blanks and duplicates dropped", () => {
    expect(validateEmailList(" a@x.com ,, B@x.com, a@X.com ,")).toEqual({ ok: true, emails: ["a@x.com", "B@x.com"] })
  })

  it("accepts empty input as an empty list (use the fallback)", () => {
    expect(validateEmailList("")).toEqual({ ok: true, emails: [] })
    expect(validateEmailList(" , ")).toEqual({ ok: true, emails: [] })
  })

  it("names exactly the bad address among good ones", () => {
    expect(validateEmailList("visualrequests@oregonian.com, dave@oregonian, mfriesen@oregonian.com")).toEqual({
      ok: false,
      errors: [{ address: "dave@oregonian", message: "dave@oregonian isn't a valid email address" }],
    })
  })

  it("gives one error per bad address", () => {
    const result = validateEmailList("nope, also nope@, ok@x.com")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.map((e) => e.address)).toEqual(["nope", "also nope@"])
  })

  it("rejects too many addresses or too long a list", () => {
    const many = Array.from({ length: DESK_LIST_MAX_ADDRESSES + 1 }, (_, i) => `p${i}@x.com`).join(",")
    const tooMany = validateEmailList(many)
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) expect(tooMany.errors[0].address).toBeNull()

    const exactly = Array.from({ length: DESK_LIST_MAX_ADDRESSES }, (_, i) => `p${i}@x.com`).join(",")
    expect(validateEmailList(exactly).ok).toBe(true)

    expect(validateEmailList("a".repeat(DESK_LIST_MAX_LENGTH + 1)).ok).toBe(false)
  })
})

describe("visualRequestEmail", () => {
  const base: VisualRequestEmailInput = {
    id: "v1",
    type: "PHOTO",
    priority: "NORMAL",
    description: "Portrait of the new superintendent",
    eventDateTime: null,
    location: null,
    deadline: null,
    notes: null,
    links: [],
    dataUrl: null,
    story: { id: "s1", slug: "SUPERINTENDENT", budgetLine: "New superintendent starts Monday" },
    requestedBy: { name: "Ann Smith" },
  }

  it("builds a normal subject with the type label and slug", () => {
    expect(visualRequestEmail(base).subject).toBe("Visuals Request (Photo): SUPERINTENDENT")
    expect(visualRequestEmail({ ...base, type: "GRAPHIC" }).subject).toBe("Visuals Request (Graphic): SUPERINTENDENT")
  })

  it("flags an urgent request in the subject and adds a Priority line", () => {
    const { subject, text, html } = visualRequestEmail({ ...base, priority: "URGENT" })
    expect(subject).toBe("Visuals Request URGENT (Photo): SUPERINTENDENT")
    expect(text).toContain("Priority: Urgent")
    expect(html).toContain("<strong>Priority:</strong> Urgent")
    expect(visualRequestEmail(base).text).not.toContain("Priority:")
  })

  it("leads with the requester, the slug, the budget line and the description", () => {
    const { text, html } = visualRequestEmail(base)
    expect(text).toContain("Ann Smith requested a photo for a story in the News Budget.")
    expect(text).toContain("SUPERINTENDENT: New superintendent starts Monday")
    expect(text).toContain("What's needed: Portrait of the new superintendent")
    expect(html).toContain("<strong>SUPERINTENDENT:</strong> New superintendent starts Monday")
    expect(html).toContain("<strong>What's needed:</strong> Portrait of the new superintendent")
  })

  it("falls back to an anonymous lead when the requester is gone", () => {
    expect(visualRequestEmail({ ...base, requestedBy: null }).text).toContain(
      "A photo was requested for a story in the News Budget."
    )
  })

  it("omits optional rows when they are null and includes them when set", () => {
    const sparse = visualRequestEmail(base).text
    for (const label of ["Event:", "Location:", "Needed by:", "Link:", "Links:", "Notes:"]) {
      expect(sparse, label).not.toContain(label)
    }

    const full = visualRequestEmail({
      ...base,
      eventDateTime: new Date("2026-11-18T14:30:00.000Z"),
      location: "City Hall",
      deadline: "2026-11-23T06:00:00.000Z",
      notes: "Ask for Maria\nat the front desk",
      links: ["https://example.com/sheet"],
    })
    expect(full.text).toMatch(/Event: .*Nov 18, 2026/)
    expect(full.text).toContain("Location: City Hall")
    expect(full.text).toMatch(/Needed by: .*Nov 23, 2026/)
    expect(full.text).toContain("Link: https://example.com/sheet")
    expect(full.text).toContain("Notes: Ask for Maria\nat the front desk")
    expect(full.html).toContain("Ask for Maria<br>at the front desk")
  })

  it("names the editor when the request has one", () => {
    expect(visualRequestEmail({ ...base, editor: { name: "Ed Park" } }).text).toContain("Editor: Ed Park")
    expect(visualRequestEmail(base).text).not.toContain("Editor:")
  })

  it("shows no link row with no links", () => {
    const { text, html } = visualRequestEmail({ ...base, links: [] })
    expect(text).not.toMatch(/Links?:/)
    expect(html).not.toMatch(/Links?:/)
  })

  it("shows one link inline, as an href in HTML", () => {
    const { text, html } = visualRequestEmail({ ...base, links: ["https://example.com/sheet"] })
    expect(text).toContain("Link: https://example.com/sheet")
    expect(html).toContain('<strong>Link:</strong> <a href="https://example.com/sheet">https://example.com/sheet</a>')
  })

  it("lists several links one per line, each an href in HTML", () => {
    const { text, html } = visualRequestEmail({
      ...base,
      links: ["https://example.com/a", "https://example.com/b", "https://example.com/c"],
      notes: "Thanks",
    })
    expect(text).toContain("Links:\n- https://example.com/a\n- https://example.com/b\n- https://example.com/c\nNotes: Thanks")
    expect(html).toContain(
      '<strong>Links:</strong> <a href="https://example.com/a">https://example.com/a</a><br>' +
        '<a href="https://example.com/b">https://example.com/b</a><br>' +
        '<a href="https://example.com/c">https://example.com/c</a>'
    )
  })

  it("falls back to the legacy dataUrl when links is empty", () => {
    const { text, html } = visualRequestEmail({ ...base, links: [], dataUrl: "https://example.com/old" })
    expect(text).toContain("Link: https://example.com/old")
    expect(html).toContain('<a href="https://example.com/old">')
    // links wins when it has any.
    expect(visualRequestEmail({ ...base, links: ["https://example.com/new"], dataUrl: "https://example.com/old" }).text)
      .not.toContain("example.com/old")
  })

  it("links each URL in HTML only when it passes parseDataUrl again", () => {
    // A value that could only get here by bypassing the schema is shown as text, never an href.
    const bad = visualRequestEmail({ ...base, links: ["https://example.com/ok", "javascript:alert(1)"] })
    expect(bad.html).toContain('<a href="https://example.com/ok">')
    expect(bad.html).not.toContain("<a href=\"javascript")
    expect(bad.html).toContain("javascript:alert(1)")
    expect(bad.text).toContain("- javascript:alert(1)")

    const legacyBad = visualRequestEmail({ ...base, dataUrl: "javascript:alert(1)" })
    expect(legacyBad.html).not.toContain("<a href=\"javascript")
    expect(legacyBad.text).toContain("Link: javascript:alert(1)")
  })

  it("escapes HTML in user-supplied text", () => {
    const { html } = visualRequestEmail({ ...base, description: "<b>bold</b> & \"quoted\"" })
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;")
    expect(html).not.toContain("<b>bold</b>")
  })

  it("links to the request page and, for a story request, the story", () => {
    const { text, html } = visualRequestEmail(base)
    expect(text).toMatch(/View the request: \S+\/requests\/v1\nView the story: \S+\/stories\/s1$/)
    expect(html).toMatch(/<a href="[^"]+\/requests\/v1">View the request in the News Budget<\/a>/)
    expect(html).toMatch(/<a href="[^"]+\/stories\/s1">View the story<\/a>/)
  })

  describe("standalone request (no story)", () => {
    const standalone: VisualRequestEmailInput = {
      ...base,
      description: "Gov. Tina Kotek is speaking in Portland, update our file photos",
      story: null,
    }

    it("takes its subject from the description, cut at a word", () => {
      expect(visualRequestEmail(standalone).subject).toBe(
        "Visuals Request (Photo): Gov. Tina Kotek is speaking in Portland, update our…"
      )
      expect(visualRequestEmail({ ...standalone, priority: "URGENT" }).subject).toMatch(
        /^Visuals Request URGENT \(Photo\): Gov\. Tina Kotek/
      )
      expect(visualRequestEmail({ ...standalone, description: "Kotek portraits" }).subject).toBe(
        "Visuals Request (Photo): Kotek portraits"
      )
    })

    it("says it isn't on a story, and has no story line or story link", () => {
      const { text, html } = visualRequestEmail(standalone)
      expect(text).toContain("Ann Smith requested a photo in the News Budget. It isn't attached to a story yet.")
      expect(text).not.toContain("SUPERINTENDENT")
      expect(text).not.toContain("/stories/")
      expect(html).not.toContain("/stories/")
      expect(visualRequestEmail({ ...standalone, requestedBy: null }).text).toContain(
        "A photo was requested in the News Budget. It isn't attached to a story yet."
      )
    })

    it("still lists the details and links to the request page", () => {
      const { text, html } = visualRequestEmail({ ...standalone, location: "Portland" })
      expect(text).toContain("What's needed: Gov. Tina Kotek is speaking in Portland, update our file photos")
      expect(text).toContain("Location: Portland")
      expect(text).toMatch(/View the request: \S+\/requests\/v1$/)
      expect(html).toMatch(/<a href="[^"]+\/requests\/v1">View the request in the News Budget<\/a><\/p>$/)
    })
  })
})

describe("storyDeletedNotices", () => {
  const story = { id: "s1", slug: "COUNCIL", budgetLine: "Council votes on budget" }
  const staff = (name: string, email: string, isActive = true) => ({ name, email, isActive, isStaff: true })
  const contributor = { name: "Cy", email: "cy@x.com", isActive: true, isStaff: false }
  const notice = (over: Partial<DeletedStoryNotice>): DeletedStoryNotice => ({
    id: "v1",
    type: "PHOTO",
    status: "ASSIGNED",
    person: staff("Ann", "ann@x.com"),
    story,
    ...over,
  })

  it("groups several visuals for one person into one notice with a line each", () => {
    const groups = storyDeletedNotices([
      notice({ type: "PHOTO", status: "ASSIGNED" }),
      notice({ id: "v2", type: "GRAPHIC", status: "IN_PROGRESS" }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].email).toBe("ann@x.com")
    expect(groups[0].name).toBe("Ann")
    expect(groups[0].lines).toEqual([
      { text: "Photo (assigned): this assignment was removed with the story." },
      {
        text: "Graphic (in progress): your visual was kept and is now unplaced. Attach it to another story from its request page:",
        href: expect.stringMatching(/\/requests\/v2$/),
      },
    ])
  })

  it("makes one group per person, and per story for the purge cron", () => {
    const other = { id: "s2", slug: "PARKS", budgetLine: "Parks levy" }
    const groups = storyDeletedNotices([
      notice({}),
      notice({ person: staff("Bo", "bo@x.com") }),
      notice({ story: other }),
      notice({ person: staff("Ann again", "ANN@x.com") }), // same person, different spelling
    ])
    expect(groups.map((g) => `${g.email}|${g.story.slug}|${g.lines.length}`)).toEqual([
      "ann@x.com|COUNCIL|2",
      "bo@x.com|COUNCIL|1",
      "ann@x.com|PARKS|1",
    ])
  })

  it("drops rows with no assignee, a contributor, an inactive staffer, or no email", () => {
    expect(
      storyDeletedNotices([
        notice({ person: null }),
        notice({ person: contributor }),
        notice({ person: staff("Gone", "gone@x.com", false) }),
        notice({ person: { name: "No mail", email: null, isActive: true, isStaff: true } }),
      ])
    ).toEqual([])
  })

  it("only notices ASSIGNED and IN_PROGRESS visuals", () => {
    for (const status of ["PLANNED", "REQUESTED", "DELIVERED", "DECLINED", "CANCELED"]) {
      expect(storyDeletedNotices([notice({ status })]), status).toEqual([])
    }
  })
})

describe("storyDeletedEmail", () => {
  const group = {
    email: "ann@x.com",
    name: "Ann",
    story: { id: "s1", slug: "COUNCIL", budgetLine: "Council votes on budget" },
    lines: [
      { text: "Photo (assigned): this assignment was removed with the story." },
      {
        text: "Graphic (in progress): your visual was kept and is now unplaced. Attach it to another story from its request page:",
        href: "https://news.example/requests/v2",
      },
    ],
  }

  it("builds the subject and both wording variants in text and HTML", () => {
    const { subject, text, html } = storyDeletedEmail(group, "Sam Okafor")
    expect(subject).toBe("Visuals Request: story deleted: COUNCIL")
    expect(text).toContain("A story you have a visual assignment on was deleted from the News Budget.")
    expect(text).toContain("COUNCIL: Council votes on budget")
    expect(text).toContain("- Photo (assigned): this assignment was removed with the story.\n")
    expect(text).toContain("- Graphic (in progress): your visual was kept and is now unplaced.")
    expect(html).toContain("<li>Photo (assigned): this assignment was removed with the story.</li>")
    expect(html).toContain("<li>Graphic (in progress): your visual was kept and is now unplaced.")
  })

  it("links an in-progress visual to its request page, and nothing else", () => {
    const { text, html } = storyDeletedEmail(group, "Sam Okafor")
    expect(text).toContain("from its request page: https://news.example/requests/v2\n")
    expect(html).toContain(
      'from its request page: <a href="https://news.example/requests/v2">https://news.example/requests/v2</a></li>'
    )
    // One link only: the assigned line has none, and there's no link to the deleted story.
    expect(text.match(/https?:\/\//g)).toHaveLength(1)
    expect(html).not.toContain("/stories/")
  })

  it("names who deleted it, a person or the purge", () => {
    expect(storyDeletedEmail(group, "Sam Okafor").text).toContain("Deleted by: Sam Okafor")
    expect(storyDeletedEmail(group, PURGE_ACTOR).text).toContain(
      "Deleted by: the nightly purge of stories shelved more than 90 days"
    )
    expect(storyDeletedEmail(group, "<Sam>").html).toContain("<strong>Deleted by:</strong> &lt;Sam&gt;")
  })
})

describe("outcomeNoticeRecipients (declined / delivered)", () => {
  const person = (id: string, over: Partial<NoticePerson> = {}): NoticePerson => ({
    id, email: `${id}@x.com`, isActive: true, isStaff: true, ...over,
  })
  const ann = person("ann") // requester
  const ed = person("ed") // editor

  it("emails an active staff requester and editor", () => {
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ed }, "desk")).toEqual({ requester: "ann@x.com", editor: "ed@x.com" })
  })

  it("still emails when the actor's account isn't linked to a Person", () => {
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ed }, null)).toEqual({ requester: "ann@x.com", editor: "ed@x.com" })
  })

  it("never emails the person who made the change: requester or editor", () => {
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ed }, "ann")).toEqual({ requester: null, editor: "ed@x.com" })
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ed }, "ed")).toEqual({ requester: "ann@x.com", editor: null })
  })

  it("an editor who is also the requester gets one email, the requester's", () => {
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ann }, "desk")).toEqual({ requester: "ann@x.com", editor: null })
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: ann }, "ann")).toEqual({ requester: null, editor: null })
  })

  it("an editor sharing the requester's address (different Person) isn't emailed twice", () => {
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: person("ed", { email: "ANN@x.com" }) }, "desk")).toEqual({
      requester: "ann@x.com", editor: null,
    })
  })

  it("follows notifiableEmail for both: no contributor, inactive staffer, or missing email", () => {
    for (const over of [{ isStaff: false }, { isActive: false }, { email: null }]) {
      expect(outcomeNoticeRecipients({ requestedBy: person("ann", over), editor: person("ed", over) }, "desk"), JSON.stringify(over))
        .toEqual({ requester: null, editor: null })
    }
  })

  it("no requester (gone) or no editor: only the other one", () => {
    expect(outcomeNoticeRecipients({ requestedBy: null, editor: ed }, "desk")).toEqual({ requester: null, editor: "ed@x.com" })
    expect(outcomeNoticeRecipients({ requestedBy: ann, editor: null }, "desk")).toEqual({ requester: "ann@x.com", editor: null })
  })
})

describe("requesterNoticeEmail", () => {
  const base: RequesterNoticeInput = {
    id: "v1",
    type: "PHOTO",
    status: "DELIVERED",
    description: "Portrait of the new superintendent",
    declineReason: null,
    story: { id: "s1", slug: "SUPERINTENDENT", budgetLine: "New superintendent starts Monday" },
    person: { name: "Beth Nakamura" },
    actorName: "Sam Okafor",
  }
  const email = (over: Partial<RequesterNoticeInput>) => requesterNoticeEmail({ ...base, ...over })!

  it("only covers declined and delivered", () => {
    for (const status of ["PLANNED", "REQUESTED", "ASSIGNED", "IN_PROGRESS", "CANCELED"]) {
      expect(requesterNoticeEmail({ ...base, status }), status).toBeNull()
    }
  })

  it("delivered on a story: who delivered it, the story, both links", () => {
    const { subject, text, html } = email({})
    expect(subject).toBe("Visuals Request delivered (Photo): SUPERINTENDENT")
    expect(text).toContain("Your photo request was delivered by Beth Nakamura.")
    expect(text).toContain("SUPERINTENDENT: New superintendent starts Monday")
    expect(text).toContain("You asked for: Portrait of the new superintendent")
    expect(text).not.toContain("Reason:")
    expect(text).not.toContain("isn't attached")
    expect(text).toMatch(/View the request: \S+\/requests\/v1\nView the story: \S+\/stories\/s1$/)
    expect(html).toMatch(/<a href="[^"]+\/requests\/v1">View the request in the News Budget<\/a>/)
  })

  it("delivered standalone: subject from the description, a nudge to attach it, request link only", () => {
    const { subject, text, html } = email({
      story: null,
      description: "Gov. Tina Kotek is speaking in Portland, update our file photos",
    })
    expect(subject).toBe("Visuals Request delivered (Photo): Gov. Tina Kotek is speaking in Portland, update our…")
    expect(text).toContain("It isn't attached to a story yet. Attach it to one from its request page.")
    expect(text).toMatch(/View the request: \S+\/requests\/v1$/)
    expect(html).not.toContain("/stories/")
  })

  it("delivered with no assignee on the row still reads sensibly", () => {
    expect(email({ person: null }).text).toContain("Your photo request was marked delivered.")
  })

  describe("editor's copy", () => {
    const forEditor = (over: Partial<RequesterNoticeInput>) =>
      requesterNoticeEmail({ ...base, requestedBy: { name: "Ann Smith" }, ...over }, "editor")!

    it("delivered: same subject, worded for the editor, names the requester", () => {
      const { subject, text } = forEditor({})
      expect(subject).toBe("Visuals Request delivered (Photo): SUPERINTENDENT")
      expect(text).toContain("A photo request you're the editor on was delivered by Beth Nakamura.")
      expect(text).toContain("What's needed: Portrait of the new superintendent\nRequested by: Ann Smith")
      expect(text).not.toContain("You asked for")
      expect(text).not.toContain("Your photo request")
    })

    it("declined: who declined it and the reason", () => {
      const { subject, text } = forEditor({ status: "DECLINED", declineReason: "No one free" })
      expect(subject).toBe("Visuals Request declined (Photo): SUPERINTENDENT")
      expect(text).toContain("A photo request you're the editor on was declined by Sam Okafor.")
      expect(text).toContain("Reason: No one free")
    })

    it("only covers declined and delivered, like the requester's", () => {
      expect(requesterNoticeEmail({ ...base, status: "ASSIGNED" }, "editor")).toBeNull()
    })
  })

  it("declined: who declined it, the reason, what to do next", () => {
    const { subject, text, html } = email({ status: "DECLINED", declineReason: "No photographer free that night", type: "GRAPHIC" })
    expect(subject).toBe("Visuals Request declined (Graphic): SUPERINTENDENT")
    expect(text).toContain("Your graphic request was declined by Sam Okafor.")
    expect(text).toContain("Reason: No photographer free that night")
    expect(text).toContain("If you still need it, talk to the visuals desk or file a new request.")
    expect(html).toContain("<strong>Reason:</strong> No photographer free that night")
  })

  it("declined standalone has no story line or story link", () => {
    const { subject, text } = email({ status: "DECLINED", declineReason: "Use file art", story: null, description: "Kotek portraits" })
    expect(subject).toBe("Visuals Request declined (Photo): Kotek portraits")
    expect(text).not.toContain("/stories/")
  })

  it("shows no link row without links, one inline, several one per line", () => {
    expect(email({}).text).not.toMatch(/Links?:/)
    expect(email({ links: [] }).text).not.toMatch(/Links?:/)

    const one = email({ links: ["https://example.com/sheet"] })
    expect(one.text).toContain("You asked for: Portrait of the new superintendent\nLink: https://example.com/sheet")
    expect(one.html).toContain('<strong>Link:</strong> <a href="https://example.com/sheet">')

    const several = email({ status: "DECLINED", declineReason: "No one free", links: ["https://example.com/a", "https://example.com/b"] })
    expect(several.text).toContain("Links:\n- https://example.com/a\n- https://example.com/b\nReason: No one free")
    expect(several.html).toContain('<a href="https://example.com/a">https://example.com/a</a><br><a href="https://example.com/b">')
  })

  it("falls back to the legacy dataUrl, and never makes an unsafe link an href", () => {
    expect(email({ dataUrl: "https://example.com/old" }).text).toContain("Link: https://example.com/old")
    const bad = email({ links: ["javascript:alert(1)"] })
    expect(bad.html).not.toContain('<a href="javascript')
    expect(bad.text).toContain("Link: javascript:alert(1)")
  })

  it("escapes HTML in the reason and description", () => {
    const { html } = email({ status: "DECLINED", declineReason: "<b>no</b> & \"never\"", description: "<i>x</i>" })
    expect(html).toContain("&lt;b&gt;no&lt;/b&gt; &amp; &quot;never&quot;")
    expect(html).toContain("&lt;i&gt;x&lt;/i&gt;")
    expect(html).not.toContain("<b>no</b>")
  })
})

describe("assignNoticeRecipients", () => {
  const person = (id: string, over: Partial<AssignNoticePerson> = {}): AssignNoticePerson => ({
    id, email: `${id}@x.com`, isActive: true, isStaff: true, ...over,
  })
  const ann = person("ann") // requester
  const beth = person("beth") // photographer
  const cal = person("cal") // another photographer
  const desk = "desk" // a desk editor's personId

  it("desk assigns a request: assignee and requester are emailed", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, desk)).toMatchObject({
      assignee: "beth@x.com", requester: "ann@x.com", previousAssignee: null,
    })
  })

  it("claim: the claimer gets nothing, the requester hears who has it", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, "beth")).toMatchObject({
      assignee: null, requester: "ann@x.com", previousAssignee: null,
    })
  })

  it("the requester assigns someone: only the assignee is emailed", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, "ann")).toMatchObject({
      assignee: "beth@x.com", requester: null, previousAssignee: null,
    })
  })

  it("the requester assigns (or claims) it for themselves: nobody is emailed", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: ann, previousAssignee: null }, "ann")).toMatchObject({
      assignee: null, requester: null, previousAssignee: null,
    })
  })

  it("someone else assigns the requester their own request: one 'assigned to you', no requester email", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: ann, previousAssignee: null }, desk)).toMatchObject({
      assignee: "ann@x.com", requester: null, previousAssignee: null,
    })
  })

  it("reassign: new assignee, requester and previous assignee are all emailed", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: cal, previousAssignee: beth }, desk)).toMatchObject({
      assignee: "cal@x.com", requester: "ann@x.com", previousAssignee: "beth@x.com",
    })
  })

  it("reassign by the previous assignee: they get no 'reassigned' email", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: cal, previousAssignee: beth }, "beth")).toMatchObject({
      assignee: "cal@x.com", requester: "ann@x.com", previousAssignee: null,
    })
  })

  it("reassign to oneself: the taker gets nothing, the previous assignee and requester do", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: cal, previousAssignee: beth }, "cal")).toMatchObject({
      assignee: null, requester: "ann@x.com", previousAssignee: "beth@x.com",
    })
  })

  it("reassign away from the requester: their 'reassigned' email covers it, no second email", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: ann }, desk)).toMatchObject({
      assignee: "beth@x.com", requester: null, previousAssignee: "ann@x.com",
    })
  })

  it("a previous assignee who is also the new one isn't a reassign", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: beth }, desk).previousAssignee).toBeNull()
  })

  it("an unlinked actor never matches anyone", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: cal, previousAssignee: beth }, null)).toMatchObject({
      assignee: "cal@x.com", requester: "ann@x.com", previousAssignee: "beth@x.com",
    })
  })

  it("follows notifiableEmail for every recipient: no contributor, inactive staffer, or missing email", () => {
    for (const over of [{ isStaff: false }, { isActive: false }, { email: null }]) {
      const result = assignNoticeRecipients(
        { requestedBy: person("ann", over), assignee: person("cal", over), previousAssignee: person("beth", over) },
        desk,
      )
      expect(result, JSON.stringify(over)).toMatchObject({ assignee: null, requester: null, previousAssignee: null })
    }
  })

  it("a request whose requester is gone still emails the assignee", () => {
    expect(assignNoticeRecipients({ requestedBy: null, assignee: beth, previousAssignee: null }, desk)).toMatchObject({
      assignee: "beth@x.com", requester: null, previousAssignee: null,
    })
  })

  it("no editor and no list: editor is null and the list is empty", () => {
    expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, desk)).toEqual({
      assignee: "beth@x.com", requester: "ann@x.com", editor: null, previousAssignee: null, desk: [],
    })
  })

  describe("editor (Ryan, Dec 2)", () => {
    const ed = person("ed")

    it("desk assigns: the editor hears too", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: ed, assignee: beth, previousAssignee: null }, desk)).toEqual({
        assignee: "beth@x.com", requester: "ann@x.com", editor: "ed@x.com", previousAssignee: null, desk: [],
      })
    })

    it("claim: the editor hears who picked it up", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: ed, assignee: beth, previousAssignee: null }, "beth"))
        .toMatchObject({ assignee: null, requester: "ann@x.com", editor: "ed@x.com" })
    })

    it("the editor made the change: no email to them", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: ed, assignee: beth, previousAssignee: null }, "ed"))
        .toMatchObject({ assignee: "beth@x.com", requester: "ann@x.com", editor: null })
    })

    it("the editor is the requester: one email, the requester's", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: ann, assignee: beth, previousAssignee: null }, desk))
        .toMatchObject({ requester: "ann@x.com", editor: null })
    })

    it("the editor is the new assignee: only 'assigned to you'", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: beth, assignee: beth, previousAssignee: null }, desk))
        .toMatchObject({ assignee: "beth@x.com", editor: null })
    })

    it("the editor is the previous assignee: only 'reassigned'", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, editor: beth, assignee: cal, previousAssignee: beth }, desk))
        .toMatchObject({ assignee: "cal@x.com", previousAssignee: "beth@x.com", requester: "ann@x.com", editor: null })
    })

    it("follows notifiableEmail", () => {
      for (const over of [{ isStaff: false }, { isActive: false }, { email: null }]) {
        expect(
          assignNoticeRecipients({ requestedBy: ann, editor: person("ed", over), assignee: beth, previousAssignee: null }, desk).editor,
          JSON.stringify(over),
        ).toBeNull()
      }
    })
  })

  describe("Notify on assignment list (Ryan, Dec 2)", () => {
    const ed = person("ed")
    const list = (emails: string[], actorEmails: (string | null)[] = []) => ({ list: emails, actorEmails })

    it("emails the list on an assign", () => {
      expect(
        assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, desk, list(["ryan@x.com", "photo@x.com"])).desk,
      ).toEqual(["ryan@x.com", "photo@x.com"])
    })

    it("and on a claim and a reassign", () => {
      expect(assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, "beth", list(["ryan@x.com"])).desk)
        .toEqual(["ryan@x.com"])
      expect(assignNoticeRecipients({ requestedBy: ann, assignee: cal, previousAssignee: beth }, desk, list(["ryan@x.com"])).desk)
        .toEqual(["ryan@x.com"])
    })

    it("skips any address of the person who made the change, Person email or login, any case", () => {
      expect(
        assignNoticeRecipients(
          { requestedBy: ann, assignee: beth, previousAssignee: null },
          desk,
          list(["Ryan@X.com", "sam.login@x.com", "photo@x.com"], ["ryan@x.com", "Sam.Login@x.com"]),
        ).desk,
      ).toEqual(["photo@x.com"])
    })

    it("a claim by someone on the list: they're left off it", () => {
      expect(
        assignNoticeRecipients({ requestedBy: ann, assignee: beth, previousAssignee: null }, "beth", list(["beth@x.com", "ryan@x.com"], ["beth@x.com"])).desk,
      ).toEqual(["ryan@x.com"])
    })

    it("dedupes across everyone: no one on the list who already gets an assignment email", () => {
      const result = assignNoticeRecipients(
        { requestedBy: ann, editor: ed, assignee: cal, previousAssignee: beth },
        desk,
        list(["CAL@x.com", "beth@x.com", "ann@x.com", "ed@x.com", "ryan@x.com"]),
      )
      expect(result).toEqual({
        assignee: "cal@x.com",
        previousAssignee: "beth@x.com",
        requester: "ann@x.com",
        editor: "ed@x.com",
        desk: ["ryan@x.com"],
      })
    })

    it("keeps a list address whose person is on the request but gets no email (e.g. a contributor requester)", () => {
      const contributor = person("ann", { isStaff: false })
      expect(
        assignNoticeRecipients({ requestedBy: contributor, assignee: beth, previousAssignee: null }, desk, list(["ann@x.com"])),
      ).toMatchObject({ requester: null, desk: ["ann@x.com"] })
    })

    it("two Person records sharing an address get one email, the earlier role's", () => {
      const result = assignNoticeRecipients(
        { requestedBy: person("ann2", { email: "beth@x.com" }), editor: person("ed2", { email: "BETH@x.com" }), assignee: beth, previousAssignee: null },
        desk,
      )
      expect(result).toMatchObject({ assignee: "beth@x.com", requester: null, editor: null })
    })

    it("dedupes within the list itself and keeps its order", () => {
      expect(
        assignNoticeRecipients({ requestedBy: null, assignee: beth, previousAssignee: null }, desk, list(["b@x.com", "a@x.com", "B@x.com"])).desk,
      ).toEqual(["b@x.com", "a@x.com"])
    })
  })
})

describe("assignmentListRecipients", () => {
  it("reads the ASSIGNED row, parsed; no env fallback, so no row or an empty one is nobody", () => {
    expect(ASSIGNMENT_ROUTING_KEY).toBe("ASSIGNED")
    expect(assignmentListRecipients([{ type: "ASSIGNED", emails: " ryan@x.com, , Ryan@x.com, b@x.com" }])).toEqual(["ryan@x.com", "b@x.com"])
    expect(assignmentListRecipients([])).toEqual([])
    expect(assignmentListRecipients([{ type: "ASSIGNED", emails: " , " }])).toEqual([])
    expect(assignmentListRecipients([{ type: "PHOTO", emails: "photo@x.com" }])).toEqual([])
  })

  it("never feeds the desk lists: ASSIGNED isn't a visual type", () => {
    expect(deskRecipients("ASSIGNED", { VISUAL_REQUEST_EMAILS_PHOTO: "p@x.com" }, [{ type: "ASSIGNED", emails: "a@x.com" }])).toEqual([])
  })

  it("is one of the keys the admin page may save", () => {
    for (const k of ["PHOTO", "GRAPHIC", "MAP", "VIDEO", "ASSIGNED"]) expect(isRoutingKey(k), k).toBe(true)
    for (const k of ["assigned", "BOGUS", "", null]) expect(isRoutingKey(k), String(k)).toBe(false)
  })
})

describe("assignment emails", () => {
  const base: AssignNoticeInput = {
    id: "v1",
    type: "PHOTO",
    priority: "NORMAL",
    description: "Portrait of the new superintendent",
    eventDateTime: null,
    location: null,
    deadline: null,
    notes: null,
    links: [],
    dataUrl: null,
    story: { id: "s1", slug: "SUPERINTENDENT", budgetLine: "New superintendent starts Monday" },
    requestedBy: { name: "Ann Smith" },
    assignee: { id: "beth", name: "Beth Nakamura" },
    actor: { personId: "desk", name: "Sam Okafor" },
  }
  const standalone: Partial<AssignNoticeInput> = {
    story: null,
    description: "Gov. Tina Kotek is speaking in Portland, update our file photos",
  }

  describe("assigneeNoticeEmail", () => {
    it("names who assigned it, the story, and both links", () => {
      const { subject, text, html } = assigneeNoticeEmail(base)
      expect(subject).toBe("Visuals Request assigned to you (Photo): SUPERINTENDENT")
      expect(text).toContain("Sam Okafor assigned you a photo request in the News Budget.")
      expect(text).toContain("SUPERINTENDENT: New superintendent starts Monday")
      expect(text).toMatch(/View the request: \S+\/requests\/v1\nView the story: \S+\/stories\/s1$/)
      expect(html).toMatch(/<a href="[^"]+\/requests\/v1">View the request in the News Budget<\/a>/)
      expect(html).toMatch(/<a href="[^"]+\/stories\/s1">View the story<\/a>/)
    })

    it("lists the full request: type, priority (always), what's needed, event, location, needed by, links, notes, requester", () => {
      const { text, html } = assigneeNoticeEmail({
        ...base,
        priority: "URGENT",
        eventDateTime: new Date("2026-12-03T14:30:00.000Z"),
        location: "City Hall",
        deadline: "2026-12-04T06:00:00.000Z",
        notes: "Ask for Maria\nat the front desk",
        links: ["https://example.com/a", "https://example.com/b"],
      })
      expect(text).toContain("Type: Photo\nPriority: Urgent\nWhat's needed: Portrait of the new superintendent\n")
      expect(text).toMatch(/Event: .*Dec 3, 2026/)
      expect(text).toContain("Location: City Hall")
      expect(text).toMatch(/Needed by: .*Dec 4, 2026/)
      expect(text).toContain("Links:\n- https://example.com/a\n- https://example.com/b\nNotes: Ask for Maria\nat the front desk")
      expect(text).toContain("Requested by: Ann Smith")
      expect(html).toContain('<a href="https://example.com/a">https://example.com/a</a><br>')
      expect(assigneeNoticeEmail(base).text).toContain("Priority: Normal")
    })

    it("standalone: subject from the description, says it isn't on a story, request link only", () => {
      const { subject, text, html } = assigneeNoticeEmail({ ...base, ...standalone })
      expect(subject).toBe("Visuals Request assigned to you (Photo): Gov. Tina Kotek is speaking in Portland, update our…")
      expect(text).toContain("Sam Okafor assigned you a photo request in the News Budget. It isn't attached to a story yet.")
      expect(text).toMatch(/View the request: \S+\/requests\/v1$/)
      expect(html).not.toContain("/stories/")
    })

    it("flags an urgent request in the assignee's subject only, right after the prefix", () => {
      const urgent = { ...base, priority: "URGENT" }
      expect(assigneeNoticeEmail(urgent).subject).toBe("Visuals Request URGENT assigned to you (Photo): SUPERINTENDENT")
      expect(assigneeNoticeEmail({ ...urgent, ...standalone, description: "Kotek portraits" }).subject).toBe(
        "Visuals Request URGENT assigned to you (Photo): Kotek portraits"
      )
      expect(requesterAssignedEmail(urgent).subject).toBe("Visuals Request assigned (Photo): SUPERINTENDENT")
      expect(previousAssigneeEmail(urgent).subject).toBe("Visuals Request reassigned (Photo): SUPERINTENDENT")
    })

    it("leaves out the requester row when they're gone, and escapes HTML", () => {
      expect(assigneeNoticeEmail({ ...base, requestedBy: null }).text).not.toContain("Requested by")
      const { html } = assigneeNoticeEmail({ ...base, notes: "<b>x</b>", actor: { personId: "desk", name: "<Sam>" } })
      expect(html).toContain("&lt;b&gt;x&lt;/b&gt;")
      expect(html).toContain("&lt;Sam&gt; assigned you")
    })
  })

  describe("requesterAssignedEmail", () => {
    it("assigned by the desk: who assigned it to whom", () => {
      const { subject, text } = requesterAssignedEmail(base)
      expect(subject).toBe("Visuals Request assigned (Photo): SUPERINTENDENT")
      expect(text).toContain("Sam Okafor assigned your photo request to Beth Nakamura.")
      expect(text).toContain("You asked for: Portrait of the new superintendent")
      expect(text).toMatch(/View the request: \S+\/requests\/v1\nView the story: \S+\/stories\/s1$/)
    })

    it("claimed: says who picked it up", () => {
      const { text } = requesterAssignedEmail({ ...base, actor: { personId: "beth", name: "Beth Nakamura" } })
      expect(text).toContain("Beth Nakamura picked up your photo request.")
    })

    it("standalone: subject from the description, no story link", () => {
      const { subject, html } = requesterAssignedEmail({ ...base, ...standalone, description: "Kotek portraits" })
      expect(subject).toBe("Visuals Request assigned (Photo): Kotek portraits")
      expect(html).not.toContain("/stories/")
    })

    it("editor's copy: same subject, worded for the editor, names the requester", () => {
      const { subject, text } = requesterAssignedEmail(base, "editor")
      expect(subject).toBe("Visuals Request assigned (Photo): SUPERINTENDENT")
      expect(text).toContain("Sam Okafor assigned a photo request you're the editor on to Beth Nakamura.")
      expect(text).toContain("What's needed: Portrait of the new superintendent\nRequested by: Ann Smith")
      expect(text).not.toContain("You asked for")
      expect(requesterAssignedEmail({ ...base, actor: { personId: "beth", name: "Beth Nakamura" } }, "editor").text).toContain(
        "Beth Nakamura picked up a photo request you're the editor on."
      )
    })
  })

  describe("deskAssignedEmail (Notify on assignment)", () => {
    it("who has it and who assigned it, with what's needed, requester, editor and links", () => {
      const { subject, text, html } = deskAssignedEmail({ ...base, editor: { name: "Ed Park" } })
      expect(subject).toBe("Visuals Request assigned (Photo): SUPERINTENDENT")
      expect(text).toContain("Sam Okafor assigned a photo request to Beth Nakamura.")
      expect(text).toContain("What's needed: Portrait of the new superintendent\nRequested by: Ann Smith\nEditor: Ed Park")
      expect(text).toMatch(/View the request: \S+\/requests\/v1\nView the story: \S+\/stories\/s1$/)
      expect(html).toMatch(/<a href="[^"]+\/requests\/v1">View the request in the News Budget<\/a>/)
    })

    it("claimed: says who claimed it", () => {
      expect(deskAssignedEmail({ ...base, actor: { personId: "beth", name: "Beth Nakamura" } }).text).toContain(
        "Beth Nakamura claimed a photo request."
      )
    })

    it("standalone: description subject, not on a story, request link only; no Editor row without one", () => {
      const { subject, text, html } = deskAssignedEmail({ ...base, ...standalone, description: "Kotek portraits" })
      expect(subject).toBe("Visuals Request assigned (Photo): Kotek portraits")
      expect(text).toContain("It isn't attached to a story yet.")
      expect(text).not.toContain("Editor:")
      expect(html).not.toContain("/stories/")
    })
  })

  it("the assignee's email names the editor when there is one", () => {
    expect(assigneeNoticeEmail({ ...base, editor: { name: "Ed Park" } }).text).toContain("Requested by: Ann Smith\nEditor: Ed Park")
    expect(assigneeNoticeEmail(base).text).not.toContain("Editor:")
  })

  describe("previousAssigneeEmail", () => {
    const reassigned = { ...base, assignee: { id: "cal", name: "Cal Reyes" } }

    it("says who it went to and that nothing is needed", () => {
      const { subject, text, html } = previousAssigneeEmail(reassigned)
      expect(subject).toBe("Visuals Request reassigned (Photo): SUPERINTENDENT")
      expect(text).toContain("Sam Okafor reassigned a photo request you had to Cal Reyes.")
      expect(text).toContain("What's needed: Portrait of the new superintendent\n\nNo action is needed from you.")
      expect(html).toContain("<p>No action is needed from you.</p>")
      expect(text).toMatch(/View the request: \S+\/requests\/v1/)
    })

    it("taken over by the new assignee themselves", () => {
      expect(previousAssigneeEmail({ ...reassigned, actor: { personId: "cal", name: "Cal Reyes" } }).text).toContain(
        "A photo request assigned to you was taken over by Cal Reyes."
      )
    })

    it("standalone subject uses the description", () => {
      expect(previousAssigneeEmail({ ...reassigned, ...standalone, description: "Kotek portraits" }).subject).toBe(
        "Visuals Request reassigned (Photo): Kotek portraits"
      )
    })
  })

  // Ryan, Dec 2: the note the desk saves with the assignment goes in every
  // email for it, except the previous assignee's (it isn't theirs any more).
  describe("desk note", () => {
    const note = "Vickie will contact this person and set something up for next week."
    const withNote = { ...base, deskNote: note }
    const builders: Array<[string, (v: AssignNoticeInput) => { text: string; html: string }]> = [
      ["assignee", assigneeNoticeEmail],
      ["requester", (v) => requesterAssignedEmail(v)],
      ["editor", (v) => requesterAssignedEmail(v, "editor")],
      ["Notify on assignment list", deskAssignedEmail],
    ]

    it.each(builders)("is a Desk note line in the %s email", (_who, build) => {
      const { text, html } = build(withNote)
      expect(text).toContain(`Desk note: ${note}`)
      expect(html).toContain(`<p><strong>Desk note:</strong> ${note}</p>`)
    })

    it.each(builders)("is left out of the %s email when empty, blank or absent", (_who, build) => {
      for (const deskNote of [undefined, null, "", "   \n  "]) {
        const { text, html } = build({ ...base, deskNote })
        expect(text, JSON.stringify(deskNote)).not.toContain("Desk note")
        expect(html, JSON.stringify(deskNote)).not.toContain("Desk note")
      }
    })

    it.each(builders)("is HTML-escaped, with newlines as <br>, in the %s email", (_who, build) => {
      const { text, html } = build({ ...base, deskNote: "<script>alert(1)</script> & \"Tom's\"\nCall first" })
      expect(html).toContain(
        "<p><strong>Desk note:</strong> &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Tom's&quot;<br>Call first</p>"
      )
      expect(html).not.toContain("<script>")
      // Plain text keeps the note as typed.
      expect(text).toContain("Desk note: <script>alert(1)</script> & \"Tom's\"\nCall first")
    })

    it("comes first in the rows, ahead of the request's own details and notes", () => {
      const { text } = assigneeNoticeEmail({ ...withNote, notes: "Requester's notes" })
      expect(text).toContain(`SUPERINTENDENT: New superintendent starts Monday\n\nDesk note: ${note}\nType: Photo`)
      expect(text).toContain("Notes: Requester's notes")
    })

    it("isn't in the previous assignee's email", () => {
      const { text, html } = previousAssigneeEmail({ ...withNote, assignee: { id: "cal", name: "Cal Reyes" } })
      expect(text).not.toContain("Desk note")
      expect(html).not.toContain("Desk note")
    })
  })
})

// The visuals desk files these with inbox rules that match the start of the
// subject (Ryan and Elliot, Nov 18). Every visual-request email must keep it.
describe("visual-request subject prefix", () => {
  const story = { id: "s1", slug: "SLUG", budgetLine: "Budget line" }
  const request = {
    id: "v1", type: "PHOTO", priority: "NORMAL", description: "Kotek portraits",
    eventDateTime: null, location: null, deadline: null, notes: null, story, requestedBy: { name: "Ann" },
  }
  const notice = {
    id: "v1", type: "PHOTO", status: "DELIVERED", description: "Kotek portraits", declineReason: "No",
    story, person: { name: "Beth" }, actorName: "Sam",
  }

  it("starts every subject with \"Visuals Request\", urgent and standalone included", () => {
    const subjects = [
      visualRequestEmail(request).subject,
      visualRequestEmail({ ...request, priority: "URGENT" }).subject,
      visualRequestEmail({ ...request, story: null }).subject,
      visualRequestEmail({ ...request, priority: "URGENT", story: null }).subject,
      requesterNoticeEmail(notice)!.subject,
      requesterNoticeEmail({ ...notice, status: "DECLINED" })!.subject,
      requesterNoticeEmail({ ...notice, story: null })!.subject,
      requesterNoticeEmail(notice, "editor")!.subject,
      requesterNoticeEmail({ ...notice, status: "DECLINED", story: null }, "editor")!.subject,
      storyDeletedEmail({ email: "a@x.com", name: "A", story, lines: [{ text: "x" }] }, "Sam").subject,
    ]
    const assign: AssignNoticeInput = {
      ...request, links: [], dataUrl: null,
      assignee: { id: "beth", name: "Beth" }, actor: { personId: "desk", name: "Sam" },
    }
    for (const a of [assign, { ...assign, story: null }, { ...assign, priority: "URGENT" }, { ...assign, priority: "URGENT", story: null }]) {
      subjects.push(
        assigneeNoticeEmail(a).subject,
        requesterAssignedEmail(a).subject,
        requesterAssignedEmail(a, "editor").subject,
        previousAssigneeEmail(a).subject,
        deskAssignedEmail(a).subject,
      )
    }
    for (const subject of subjects) expect(subject, subject).toMatch(/^Visuals Request\b/)
  })
})

// ─── Video edit requests (docs/video-edit-requests.md §3, §4) ──────────────────

describe("Video edit emails", () => {
  const story = { id: "s1", slug: "FLOOD", budgetLine: "Willamette floods Sellwood" }
  // A Video edit the requester didn't shoot, with no description (decision 2).
  const video = {
    type: "VIDEO",
    description: null,
    videoHeadline: "Flooding on the Willamette",
    videoDescription: "Viewer video of high water.\nShot Tuesday <evening>.",
    videoShotByRequester: false,
    videoCredit: "Courtesy of Jane & Co.",
    videoSourceUrl: "https://www.facebook.com/watch/?v=123",
    videoPermission: true,
    videoWithStory: true,
    videoEvergreen: false,
    footageUrl: "https://example.sharepoint.com/sites/x/FOOTAGE",
  }
  const request: VisualRequestEmailInput = {
    id: "v9", priority: "NORMAL", eventDateTime: null, location: null, deadline: null, notes: null,
    links: [], dataUrl: null, story, requestedBy: { name: "Ann Smith" }, ...video,
  }
  const assign: AssignNoticeInput = {
    ...request, assignee: { id: "beth", name: "Beth Nakamura" }, actor: { personId: "desk", name: "Sam Okafor" },
  }
  const notice: RequesterNoticeInput = {
    id: "v9", status: "DELIVERED", declineReason: null, story, person: { name: "Beth Nakamura" }, actorName: "Sam Okafor",
    requestedBy: { name: "Ann Smith" }, ...video,
  }
  const VIDEO_LABELS = ["Suggested headline", "Suggested description", "Shot by", "Permission", "Video link", "Publish with story", "Evergreen", "Footage folder"]

  describe("videoEditRows", () => {
    const labels = (v: Parameters<typeof videoEditRows>[0]) => videoEditRows(v).map((r) => r.label)

    it("lists the No branch in the request page's order", () => {
      expect(labels(video)).toEqual(VIDEO_LABELS)
      const rows = Object.fromEntries(videoEditRows(video).map((r) => [r.label, r]))
      expect(rows["Shot by"].text).toBe("Not the requester. Credit: Courtesy of Jane & Co.")
      expect(rows["Permission"].text).toBe("Written permission confirmed")
      expect(rows["Publish with story"].text).toBe("Yes")
      expect(rows["Evergreen"].text).toBe("No")
    })

    it("says the requester shot it on a Yes, with no credit, permission or online link", () => {
      const yes = { ...video, videoShotByRequester: true }
      expect(labels(yes)).toEqual(["Suggested headline", "Suggested description", "Shot by", "Publish with story", "Evergreen", "Footage folder"])
      expect(videoEditRows(yes).find((r) => r.label === "Shot by")!.text).toBe("The requester")
    })

    it("escapes text, keeps line breaks, and links only https", () => {
      const rows = Object.fromEntries(videoEditRows(video).map((r) => [r.label, r]))
      expect(rows["Suggested description"].html).toBe("Viewer video of high water.<br>Shot Tuesday &lt;evening&gt;.")
      expect(rows["Shot by"].html).toContain("Jane &amp; Co.")
      expect(rows["Footage folder"].html).toBe(
        '<a href="https://example.sharepoint.com/sites/x/FOOTAGE">https://example.sharepoint.com/sites/x/FOOTAGE</a>',
      )
      const bad = videoEditRows({ ...video, footageUrl: "javascript:alert(1)" }).find((r) => r.label === "Footage folder")!
      expect(bad.html).not.toContain("<a ")
    })

    it("is empty for other types and for a VIDEO request filed before the fields existed", () => {
      expect(videoEditRows({ ...video, type: "PHOTO" })).toEqual([])
      expect(videoEditRows({ type: "VIDEO" })).toEqual([])
    })

    it("ends with the uploads line: uploaded files, or footage on its way", () => {
      const uploaded = videoEditRows({ ...video, footage: { files: 3, bytes: 12.4 * 1024 ** 3, uploading: false } })
      expect(uploaded.map((r) => r.label)).toEqual([...VIDEO_LABELS, "Uploaded footage"])
      expect(uploaded.at(-1)!.text).toBe("3 files, 12.4 GB")
      const coming = videoEditRows({ ...video, footage: { files: 0, bytes: 0, uploading: true } })
      expect(coming.at(-1)).toEqual({ label: "Footage", text: "being uploaded to the request page", html: "being uploaded to the request page" })
      expect(labels({ ...video, footage: null })).toEqual(VIDEO_LABELS)
      expect(videoEditRows({ ...video, type: "PHOTO", footage: { files: 1, bytes: 1, uploading: false } })).toEqual([])
    })
  })

  it("puts the uploads line in the desk, assignee, Notify on assignment, requester and editor emails, not the reassigned one", () => {
    const footage = { files: 2, bytes: 5 * 1024 ** 3, uploading: true }
    const line = "Uploaded footage: 2 files, 5 GB"
    const a = { ...assign, footage }
    for (const email of [
      visualRequestEmail({ ...request, footage }),
      assigneeNoticeEmail(a),
      deskAssignedEmail(a),
      requesterAssignedEmail(a),
      requesterAssignedEmail(a, "editor"),
      requesterNoticeEmail({ ...notice, footage })!,
      requesterNoticeEmail({ ...notice, footage }, "editor")!,
    ]) {
      expect(email.text, email.subject).toContain(line)
      expect(email.html, email.subject).toContain("<strong>Uploaded footage:</strong> 2 files, 5 GB")
    }
    expect(previousAssigneeEmail(a).text).not.toContain("footage")
  })

  it("tells the desk at filing that footage is being uploaded", () => {
    const email = visualRequestEmail({ ...request, footageUrl: null, footage: { files: 0, bytes: 0, uploading: true } })
    expect(email.text).toContain("Footage: being uploaded to the request page")
  })

  it("labels Video edit in every subject and keeps the prefix", () => {
    expect(visualRequestEmail(request).subject).toBe("Visuals Request (Video edit): FLOOD")
    expect(assigneeNoticeEmail(assign).subject).toBe("Visuals Request assigned to you (Video edit): FLOOD")
    expect(requesterNoticeEmail(notice)!.subject).toBe("Visuals Request delivered (Video edit): FLOOD")
    expect(visualRequestEmail(request).text).toContain("requested a video edit for a story")
  })

  it("names a standalone Video edit with no description by its suggested headline", () => {
    expect(visualRequestEmail({ ...request, story: null }).subject).toBe("Visuals Request (Video edit): Flooding on the Willamette")
    expect(requesterNoticeEmail({ ...notice, story: null })!.subject).toBe("Visuals Request delivered (Video edit): Flooding on the Willamette")
    for (const subject of [
      assigneeNoticeEmail({ ...assign, story: null }).subject,
      requesterAssignedEmail({ ...assign, story: null }).subject,
      deskAssignedEmail({ ...assign, story: null }).subject,
      previousAssigneeEmail({ ...assign, story: null }).subject,
    ]) {
      expect(subject).toMatch(/^Visuals Request .*\(Video edit\): Flooding on the Willamette$/)
    }
    // The description still wins when there is one.
    expect(visualRequestEmail({ ...request, story: null, description: "60-second cut" }).subject).toBe("Visuals Request (Video edit): 60-second cut")
  })

  it("leaves out What's needed when there's no description, since the headline has its own row", () => {
    const emails = {
      desk: visualRequestEmail(request),
      assignee: assigneeNoticeEmail(assign),
      notifyList: deskAssignedEmail(assign),
      requesterAssigned: requesterAssignedEmail(assign),
      editorAssigned: requesterAssignedEmail(assign, "editor"),
      requesterDelivered: requesterNoticeEmail(notice)!,
      editorDelivered: requesterNoticeEmail(notice, "editor")!,
    }
    for (const [name, email] of Object.entries(emails)) {
      expect(email.text, name).not.toContain("What's needed:")
      expect(email.text, name).not.toContain("You asked for:")
      expect(email.text, name).toContain("Suggested headline: Flooding on the Willamette")
      // Once, not twice.
      expect(email.text.split("Flooding on the Willamette").length - 1, name).toBe(1)
    }
  })

  it("still shows What's needed when a Video edit has a description", () => {
    const described = { ...request, description: "60-second cut" }
    expect(visualRequestEmail(described).text).toContain("What's needed: 60-second cut")
    expect(requesterNoticeEmail({ ...notice, description: "60-second cut" })!.text).toContain("You asked for: 60-second cut")
  })

  it("keeps the headline as What's needed in the reassigned email, which has no headline row", () => {
    expect(previousAssigneeEmail(assign).text).toContain("What's needed: Flooding on the Willamette")
    expect(previousAssigneeEmail({ ...assign, description: "60-second cut" }).text).toContain("What's needed: 60-second cut")
  })

  it("shows the video rows in the desk, assignee, Notify on assignment, requester and editor emails", () => {
    const bodies = {
      desk: visualRequestEmail(request),
      assignee: assigneeNoticeEmail(assign),
      notifyList: deskAssignedEmail(assign),
      requesterAssigned: requesterAssignedEmail(assign),
      editorAssigned: requesterAssignedEmail(assign, "editor"),
      requesterDelivered: requesterNoticeEmail(notice)!,
      editorDelivered: requesterNoticeEmail(notice, "editor")!,
      requesterDeclined: requesterNoticeEmail({ ...notice, status: "DECLINED", declineReason: "No editor free" })!,
    }
    for (const [name, email] of Object.entries(bodies)) {
      for (const label of VIDEO_LABELS) {
        expect(email.text, `${name}: ${label}`).toContain(`${label}:`)
        expect(email.html, `${name}: ${label}`).toContain(`<strong>${label}:</strong>`)
      }
    }
  })

  it("leaves the video rows out of the previous assignee's email and out of other types", () => {
    const prev = previousAssigneeEmail(assign)
    for (const label of VIDEO_LABELS) expect(prev.text).not.toContain(`${label}:`)
    const photo = visualRequestEmail({ ...request, type: "PHOTO", description: "Portrait" })
    for (const label of VIDEO_LABELS) expect(photo.text).not.toContain(`${label}:`)
  })

  describe("finished-work link in the delivered email", () => {
    it("shows it as Published video on a Video edit, linked", () => {
      const email = requesterNoticeEmail({ ...notice, deliveredUrl: "https://www.youtube.com/watch?v=abc" })!
      expect(email.text).toContain("Published video: https://www.youtube.com/watch?v=abc")
      expect(email.html).toContain('<strong>Published video:</strong> <a href="https://www.youtube.com/watch?v=abc">')
      const editor = requesterNoticeEmail({ ...notice, deliveredUrl: "https://www.youtube.com/watch?v=abc" }, "editor")!
      expect(editor.text).toContain("Published video: https://www.youtube.com/watch?v=abc")
    })

    it("shows it as Finished work on other types", () => {
      const email = requesterNoticeEmail({
        id: "v1", type: "GRAPHIC", status: "DELIVERED", description: "Flood map", declineReason: null, story,
        person: { name: "Beth" }, actorName: "Sam", deliveredUrl: "https://example.com/graphic",
      })!
      expect(email.text).toContain("Finished work: https://example.com/graphic")
    })

    it("is left out when blank, and never in a declined email", () => {
      expect(requesterNoticeEmail(notice)!.text).not.toContain("Published video")
      expect(requesterNoticeEmail({ ...notice, deliveredUrl: null })!.text).not.toContain("Published video")
      const declined = requesterNoticeEmail({ ...notice, status: "DECLINED", declineReason: "No", deliveredUrl: "https://x.com/a" })!
      expect(declined.text).not.toContain("Published video")
    })

    it("doesn't link a stored value that fails the https check", () => {
      const email = requesterNoticeEmail({ ...notice, deliveredUrl: "javascript:alert(1)" })!
      expect(email.html).not.toContain('href="javascript')
    })
  })
})

// ─── Footage deletion warning (docs/video-edit-requests.md §8) ─────────────────

describe("footage warning email", () => {
  const now = new Date("2027-02-14T20:00:00.000Z")
  const warning = {
    id: "v9",
    type: "VIDEO",
    description: null,
    videoHeadline: "Flooding <on> the Willamette",
    story: { id: "s1", slug: "FLOOD", budgetLine: "Willamette floods Sellwood" },
    footageDeleteAfter: new Date("2027-02-21T20:00:00.000Z"),
    files: 12,
    bytes: 48.2 * 1024 ** 3,
  }

  it("names the days left, the type and the slug in a Visuals Request subject", () => {
    expect(footageWarningEmail(warning, now).subject).toBe("Visuals Request footage deleted in 7 days (Video edit): FLOOD")
    const late = new Date("2027-02-20T21:00:00.000Z")
    expect(footageWarningEmail(warning, late).subject).toBe("Visuals Request footage deleted in 1 day (Video edit): FLOOD")
    expect(footageWarningEmail(warning, new Date("2027-02-22T00:00:00.000Z")).subject).toMatch(/^Visuals Request footage deleted today/)
  })

  it("uses the headline for a standalone request, escaped in HTML", () => {
    const email = footageWarningEmail({ ...warning, story: null }, now)
    expect(email.subject).toBe("Visuals Request footage deleted in 7 days (Video edit): Flooding <on> the Willamette")
    expect(email.html).toContain("Flooding &lt;on&gt; the Willamette")
    expect(email.html).not.toContain("<on>")
  })

  it("gives the date, the file count and size, and links to the Keep button without extending", () => {
    const { text, html } = footageWarningEmail(warning, now)
    expect(text).toContain("will be deleted from the News Budget on Feb 21, 2027")
    expect(text).toContain("Footage: 12 files, 48.2 GB")
    expect(text).toContain("Keep 30 more days")
    expect(text).toContain("/requests/v9?keep=1")
    expect(html).toContain('/requests/v9?keep=1"')
    expect(footageWarningEmail({ ...warning, files: 1, bytes: 1024 ** 3 }, now).text).toContain("Footage: 1 file, 1 GB")
  })

  it("goes to the assignee, or the Video desk list when the assignee can't be emailed", () => {
    const staff = { email: "beth@x.com", isActive: true, isStaff: true }
    const desk = ["teresa@x.com"]
    expect(footageWarningRecipients(staff, desk)).toEqual({ to: ["beth@x.com"], via: "assignee" })
    expect(footageWarningRecipients(null, desk)).toEqual({ to: ["teresa@x.com"], via: "desk" })
    expect(footageWarningRecipients({ ...staff, isActive: false }, desk)).toEqual({ to: ["teresa@x.com"], via: "desk" })
    expect(footageWarningRecipients({ ...staff, isStaff: false }, desk).via).toBe("desk")
    expect(footageWarningRecipients(null, [])).toEqual({ to: [], via: null })
  })
})

describe("story-delete notice for a request kept for its footage", () => {
  it("tells an ASSIGNED assignee the request was kept, with a link, when it had footage", () => {
    const person = { name: "Maya", email: "maya@x.com", isActive: true, isStaff: true }
    const story = { id: "s1", slug: "FLOOD", budgetLine: "Floods" }
    const [kept] = storyDeletedNotices([{ id: "v1", type: "VIDEO", status: "ASSIGNED", person, story, kept: true }])
    expect(kept.lines[0].text).toBe(
      "Video edit (assigned): the request was kept, with its uploaded footage, and is now unplaced. Attach it to another story from its request page:",
    )
    expect(kept.lines[0].href).toMatch(/\/requests\/v1$/)
    const [gone] = storyDeletedNotices([{ id: "v1", type: "VIDEO", status: "ASSIGNED", person, story }])
    expect(gone.lines[0]).toEqual({ text: "Video edit (assigned): this assignment was removed with the story." })
  })
})
