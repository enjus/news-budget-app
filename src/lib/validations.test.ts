import { describe, it, expect } from "vitest"
import {
  createPersonSchema,
  createStorySchema,
  createVideoSchema,
  createVisualSchema,
  requestVisualSchema,
  makeRequestVisualSchema,
  rosterLocationSchema,
  updatePersonSchema,
  updateRosterProfileSchema,
  updateStorySchema,
  updateVideoSchema,
  updateVisualSchema,
} from "@/lib/validations"

describe("rosterLocationSchema", () => {
  it("accepts a valid pin", () => {
    expect(rosterLocationSchema.parse({ latitude: 45.5, longitude: -122.6 })).toEqual({
      latitude: 45.5,
      longitude: -122.6,
    })
  })

  it("rejects out-of-range, non-numeric, and half-set coordinates", () => {
    expect(rosterLocationSchema.safeParse({ latitude: 91, longitude: 0 }).success).toBe(false)
    expect(rosterLocationSchema.safeParse({ latitude: 0, longitude: -181 }).success).toBe(false)
    expect(rosterLocationSchema.safeParse({ latitude: NaN, longitude: 0 }).success).toBe(false)
    expect(rosterLocationSchema.safeParse({ latitude: "45.5", longitude: "-122.6" }).success).toBe(false)
    expect(rosterLocationSchema.safeParse({ latitude: 45.5 }).success).toBe(false)
  })
})

// Regression: Zod v4's .partial() keeps .default(), so updatePersonSchema
// used to fill in defaultRole: "OTHER" on every status-only PATCH (Mark
// inactive, Add to staff), silently resetting the person's role.
describe("updatePersonSchema", () => {
  it("leaves defaultRole out of a status-only update", () => {
    expect(updatePersonSchema.parse({ isActive: false })).toEqual({ isActive: false })
    expect(updatePersonSchema.parse({ isStaff: true })).toEqual({ isStaff: true })
  })

  it("still accepts an explicit role change", () => {
    expect(updatePersonSchema.parse({ defaultRole: "EDITOR" })).toEqual({ defaultRole: "EDITOR" })
  })

  it("keeps the OTHER default when creating", () => {
    expect(createPersonSchema.parse({ kind: "contributor", name: "New Person" }).defaultRole).toBe("OTHER")
  })
})

describe("createPersonSchema", () => {
  it("requires a work email for staff", () => {
    expect(createPersonSchema.safeParse({ kind: "staff", name: "A" }).success).toBe(false)
    expect(createPersonSchema.safeParse({ kind: "staff", name: "A", email: "" }).success).toBe(false)
    expect(createPersonSchema.parse({ kind: "staff", name: "A", email: "a@x.com" })).toEqual({
      kind: "staff",
      name: "A",
      email: "a@x.com",
      defaultRole: "OTHER",
    })
  })

  it("allows an optional work email on a contributor", () => {
    expect(
      createPersonSchema.parse({ kind: "contributor", name: "C", email: "c@freelance.example" })
    ).toMatchObject({ email: "c@freelance.example" })
    expect(createPersonSchema.parse({ kind: "contributor", name: "C", email: "" })).toMatchObject({
      email: null,
    })
    expect(createPersonSchema.parse({ kind: "contributor", name: "C" }).email).toBeUndefined()
    expect(
      createPersonSchema.safeParse({ kind: "contributor", name: "C", email: "not-an-email" }).success
    ).toBe(false)
  })

  it("rejects unknown fields on a contributor", () => {
    expect(
      createPersonSchema.safeParse({ kind: "contributor", name: "C", isStaff: true }).success
    ).toBe(false)
  })

  it("tells a missing staff email apart from a malformed one", () => {
    const missing = createPersonSchema.safeParse({ kind: "staff", name: "A", email: "" })
    const malformed = createPersonSchema.safeParse({ kind: "staff", name: "A", email: "jane@" })
    expect(missing.success || missing.error.issues[0].message).toBe("A work email is required")
    expect(malformed.success || malformed.error.issues[0].message).toBe("Invalid email address")
  })

  it("requires a kind", () => {
    expect(createPersonSchema.safeParse({ name: "No kind" }).success).toBe(false)
  })
})

describe("work email trimming", () => {
  it("trims a pasted email on edit, like on create", () => {
    expect(updatePersonSchema.parse({ email: "  jane@oregonian.com " })).toEqual({ email: "jane@oregonian.com" })
    expect(updatePersonSchema.parse({ email: "   " })).toEqual({ email: null })
  })
})

describe("updateRosterProfileSchema contributor record fields", () => {
  it("leaves name, email and role out when absent (a staffer's form)", () => {
    const parsed = updateRosterProfileSchema.parse({ title: "Reporter" })
    expect(parsed.name).toBeUndefined()
    expect(parsed.email).toBeUndefined()
    expect(parsed.defaultRole).toBeUndefined()
  })

  it("accepts them and turns a blank email into null", () => {
    expect(
      updateRosterProfileSchema.parse({ name: "Riley Park", email: "", defaultRole: "REPORTER" })
    ).toMatchObject({ name: "Riley Park", email: null, defaultRole: "REPORTER" })
  })

  it("rejects a blank name or a bad email", () => {
    expect(updateRosterProfileSchema.safeParse({ name: "" }).success).toBe(false)
    expect(updateRosterProfileSchema.safeParse({ email: "nope" }).success).toBe(false)
  })
})

describe("requestVisualSchema", () => {
  const base = { status: "REQUESTED", type: "PHOTO", description: "Council chambers exterior" }

  it("requires a non-blank description, trimmed", () => {
    for (const description of [undefined, null, "", "   ", "\n\t"]) {
      const r = requestVisualSchema.safeParse({ ...base, description })
      expect(r.success, `description ${JSON.stringify(description)}`).toBe(false)
      if (!r.success) expect(r.error.flatten().fieldErrors.description).toBeTruthy()
    }
    expect(requestVisualSchema.parse({ ...base, description: "  Mayor at podium  " }).description).toBe("Mayor at podium")
    expect(requestVisualSchema.safeParse({ ...base, description: "x".repeat(501) }).success).toBe(false)
  })

  it("takes an optional editorId: a cuid, null, or absent; PATCH can clear it with null", () => {
    const cuid = "ckxyzabc0000qwertyuiop123"
    expect(requestVisualSchema.parse({ ...base, editorId: cuid }).editorId).toBe(cuid)
    expect(requestVisualSchema.parse(base).editorId).toBeUndefined()
    expect(requestVisualSchema.safeParse({ ...base, editorId: "not a cuid" }).success).toBe(false)
    expect(updateVisualSchema.parse({ editorId: null }).editorId).toBeNull()
    expect(updateVisualSchema.parse({}).editorId).toBeUndefined()
  })

  it("takes a desk note on PATCH only, trimmed, up to 1,000 characters", () => {
    expect(updateVisualSchema.parse({ deskNote: "  Vickie will call.  " }).deskNote).toBe("Vickie will call.")
    expect(updateVisualSchema.parse({ deskNote: null }).deskNote).toBeNull()
    expect(updateVisualSchema.parse({}).deskNote).toBeUndefined()
    expect(updateVisualSchema.safeParse({ deskNote: "x".repeat(1000) }).success).toBe(true)
    const tooLong = updateVisualSchema.safeParse({ deskNote: "x".repeat(1001) })
    expect(tooLong.success).toBe(false)
    if (!tooLong.success) {
      expect(tooLong.error.flatten().fieldErrors.deskNote).toEqual(["The desk note must be 1,000 characters or fewer"])
    }
    // The limit counts what's kept, not surrounding whitespace.
    expect(updateVisualSchema.safeParse({ deskNote: ` ${"x".repeat(1000)} ` }).success).toBe(true)
    // Filing a request has no desk note: the desk adds it when assigning.
    expect("deskNote" in requestVisualSchema.parse({ ...base, deskNote: "x" })).toBe(false)
  })

  it("leaves plain Add visuals (createVisualSchema) with an optional description", () => {
    expect(createVisualSchema.safeParse({ type: "PHOTO" }).success).toBe(true)
    expect(createVisualSchema.safeParse({ type: "PHOTO", description: null }).success).toBe(true)
    expect(createVisualSchema.safeParse({ type: "PHOTO", description: "" }).success).toBe(true)
  })

  it("defaults priority to NORMAL and nulls an absent link", () => {
    const parsed = requestVisualSchema.parse(base)
    expect(parsed.priority).toBe("NORMAL")
    expect(parsed.dataUrl).toBeUndefined()
  })

  it("normalizes a valid data link and turns a blank one into null", () => {
    expect(requestVisualSchema.parse({ ...base, dataUrl: " HTTPS://Example.com/d " }).dataUrl).toBe("https://example.com/d")
    expect(requestVisualSchema.parse({ ...base, dataUrl: "  " }).dataUrl).toBeNull()
  })

  it("rejects an unsafe data link with a field error", () => {
    const r = requestVisualSchema.safeParse({ ...base, dataUrl: "javascript:alert(1)" })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.flatten().fieldErrors.dataUrl).toBeTruthy()
  })

  it("takes a links list: normalized, blanks dropped, absent stays undefined", () => {
    expect(requestVisualSchema.parse(base).links).toBeUndefined()
    expect(requestVisualSchema.parse({ ...base, links: [" HTTPS://Example.com/a ", "", "https://example.com/b"] }).links)
      .toEqual(["https://example.com/a", "https://example.com/b"])
  })

  it("rejects a bad link with a links field error naming its position", () => {
    const r = requestVisualSchema.safeParse({ ...base, links: ["https://example.com/a", "javascript:alert(1)"] })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.flatten().fieldErrors.links).toEqual(["Link 2: Link must start with https://"])
  })

  it("rejects more than five links", () => {
    const six = Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`)
    const r = requestVisualSchema.safeParse({ ...base, links: six })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.flatten().fieldErrors.links).toEqual(["A request can have up to 5 links"])
  })

  it("rejects links that aren't a list of strings", () => {
    expect(requestVisualSchema.safeParse({ ...base, links: "https://example.com/a" }).success).toBe(false)
    expect(requestVisualSchema.safeParse({ ...base, links: [42] }).success).toBe(false)
  })

  it("only accepts status REQUESTED and ignores a personId", () => {
    expect(requestVisualSchema.safeParse({ ...base, status: "ASSIGNED" }).success).toBe(false)
    expect(requestVisualSchema.parse({ ...base, personId: "x" })).not.toHaveProperty("personId")
  })

  it("requires offset datetimes for deadline and eventDateTime", () => {
    expect(requestVisualSchema.safeParse({ ...base, deadline: "2026-11-02T17:00:00.000Z" }).success).toBe(true)
    expect(requestVisualSchema.safeParse({ ...base, deadline: "tomorrow" }).success).toBe(false)
    expect(requestVisualSchema.safeParse({ ...base, eventDateTime: "2026-11-02" }).success).toBe(false)
  })
})

// Regression: spelled out instead of createVisualSchema.partial(), because
// Zod v4's .partial() keeps defaults and would reset priority on every edit.
describe("updateVisualSchema", () => {
  it("takes a story id to attach or move a request, and leaves it alone when absent", () => {
    const id = "ckz1q2w3e0000abcdefghijk"
    expect(updateVisualSchema.parse({ storyId: id })).toEqual({ storyId: id })
    expect(updateVisualSchema.parse({ notes: "x" })).not.toHaveProperty("storyId")
  })

  it("takes a null story id to unattach (Dec 16, reversing slice 3 decision 4), and rejects a non-cuid one", () => {
    expect(updateVisualSchema.parse({ storyId: null })).toEqual({ storyId: null })
    expect(updateVisualSchema.safeParse({ storyId: "not a cuid" }).success).toBe(false)
    expect(updateVisualSchema.safeParse({ storyId: "" }).success).toBe(false)
  })

  it("leaves unsent fields out, including priority and dataUrl", () => {
    expect(updateVisualSchema.parse({ notes: "hi" })).toEqual({ notes: "hi" })
  })

  it("takes links as a whole replacement list; [] clears it", () => {
    expect(updateVisualSchema.parse({ links: [] })).toEqual({ links: [] })
    expect(updateVisualSchema.parse({ links: ["https://example.com/a"] })).toEqual({ links: ["https://example.com/a"] })
    expect(updateVisualSchema.parse({ notes: "x" })).not.toHaveProperty("links")
  })

  it("distinguishes clearing the legacy link (null) from not sending it", () => {
    expect(updateVisualSchema.parse({ dataUrl: "" })).toEqual({ dataUrl: null })
    expect(updateVisualSchema.parse({ dataUrl: null })).toEqual({ dataUrl: null })
  })

  it("requires a non-blank declineReason when declining", () => {
    expect(updateVisualSchema.safeParse({ status: "DECLINED" }).success).toBe(false)
    expect(updateVisualSchema.safeParse({ status: "DECLINED", declineReason: "   " }).success).toBe(false)
    expect(updateVisualSchema.safeParse({ status: "DECLINED", declineReason: "No staff" }).success).toBe(true)
  })

  it("rejects a declineReason on any other status", () => {
    expect(updateVisualSchema.safeParse({ declineReason: "x" }).success).toBe(false)
    expect(updateVisualSchema.safeParse({ status: "CANCELED", declineReason: "x" }).success).toBe(false)
  })

  it("rejects unknown statuses and a null-clearable personId passes through", () => {
    expect(updateVisualSchema.safeParse({ status: "BOGUS" }).success).toBe(false)
    expect(updateVisualSchema.parse({ personId: null })).toEqual({ personId: null })
  })
})

describe("scheduled/published items need a publish time", () => {
  const base = { slug: "TEST", budgetLine: "A story" }
  const date = "2026-12-28T15:00:00.000Z"
  const schemas = { createStorySchema, updateStorySchema, createVideoSchema, updateVideoSchema }

  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name}: rejects TBD in a timed status, on the date field`, () => {
      for (const status of ["SCHEDULED", "PUBLISHED_ITERATING", "PUBLISHED_FINAL"]) {
        const r = schema.safeParse({ ...base, status, onlinePubDateTBD: true, onlinePubDate: null })
        expect(r.success, status).toBe(false)
        if (!r.success) expect(r.error.flatten().fieldErrors).toHaveProperty("onlinePubDate")
        expect(schema.safeParse({ ...base, status, onlinePubDateTBD: false, onlinePubDate: date }).success, status).toBe(true)
      }
    })

    it(`${name}: still allows TBD in the works or shelved`, () => {
      for (const status of ["DRAFT", "SHELVED"]) {
        expect(schema.safeParse({ ...base, status, onlinePubDateTBD: true }).success, status).toBe(true)
      }
    })
  }

  it("rejects a create that leaves TBD out, since it defaults to true", () => {
    expect(createStorySchema.safeParse({ ...base, status: "SCHEDULED" }).success).toBe(false)
  })

  it("leaves status-only and date-only updates alone", () => {
    expect(updateStorySchema.safeParse({ status: "PUBLISHED_FINAL" }).success).toBe(true)
    expect(updateStorySchema.safeParse({ onlinePubDateTBD: true, onlinePubDate: null }).success).toBe(true)
  })
})

// ─── Video edit requests (docs/video-edit-requests.md) ─────────────────────────

describe("requestVisualSchema: Video edit", () => {
  const video = {
    status: "REQUESTED",
    type: "VIDEO",
    videoHeadline: "  Rally at the Capitol  ",
    videoDescription: "Crowd in Salem",
    videoShotByRequester: true,
    videoWithStory: true,
    videoEvergreen: false,
    footageUrl: " HTTPS://Example.sharepoint.com/sites/x/FOOTAGE ",
  }
  // Loosely typed: "footage" is a problem key (the at-least-one-source rule), not a schema field.
  const fieldErrors = (body: Record<string, unknown>): Record<string, string[] | undefined> => {
    const r = requestVisualSchema.safeParse(body)
    return r.success ? {} : r.error.flatten().fieldErrors
  }

  it("accepts a Video edit with no description, storing it as null (decision 2, Dec 22)", () => {
    for (const description of [undefined, null, "", "   "]) {
      const r = requestVisualSchema.safeParse({ ...video, description })
      expect(r.success, JSON.stringify(description)).toBe(true)
    }
    // A blank description parses to "" here; visualRequestCreateData stores it as null.
    expect(requestVisualSchema.parse({ ...video, description: "  " }).description).toBe("")
  })

  it("still rejects a photo request with no description, on the description field", () => {
    const errors = fieldErrors({ status: "REQUESTED", type: "PHOTO" })
    expect(errors.description).toEqual(["Describe what you need"])
  })

  it("trims the text fields and normalizes the links", () => {
    const parsed = requestVisualSchema.parse(video)
    expect(parsed.videoHeadline).toBe("Rally at the Capitol")
    expect(parsed.footageUrl).toBe("https://example.sharepoint.com/sites/x/FOOTAGE")
  })

  it("puts each Video edit problem on its own field", () => {
    const errors = fieldErrors({ status: "REQUESTED", type: "VIDEO" })
    expect(Object.keys(errors).sort()).toEqual(
      ["footage", "videoDescription", "videoEvergreen", "videoHeadline", "videoShotByRequester", "videoWithStory"].sort(),
    )
  })

  it("enforces the No branch: credit and the permission checkbox", () => {
    const errors = fieldErrors({ ...video, videoShotByRequester: false, videoPermission: false })
    expect(errors.videoCredit).toEqual(["Say who to credit for the video"])
    expect(errors.videoPermission).toEqual(["Confirm that you have written permission to use this video"])
    const ok = requestVisualSchema.safeParse({ ...video, videoShotByRequester: false, videoCredit: "KOIN 6", videoPermission: true })
    expect(ok.success).toBe(true)
  })

  it("rejects non-https video and footage links at the field", () => {
    expect(fieldErrors({ ...video, footageUrl: "http://example.com/f" }).footageUrl).toEqual(["Link must start with https://"])
    const errors = fieldErrors({ ...video, videoShotByRequester: false, videoCredit: "X", videoPermission: true, videoSourceUrl: "javascript:alert(1)" })
    expect(errors.videoSourceUrl).toEqual(["Link must start with https://"])
  })

  it("caps the headline at 100 characters", () => {
    expect(fieldErrors({ ...video, videoHeadline: "x".repeat(101) }).videoHeadline).toContain(
      "The suggested headline must be 100 characters or fewer",
    )
    expect(requestVisualSchema.safeParse({ ...video, videoHeadline: "x".repeat(100) }).success).toBe(true)
  })

  it("refuses filesQueued when uploads are off, and doesn't count it as footage", () => {
    const errors = fieldErrors({ ...video, footageUrl: null, filesQueued: true })
    expect(errors.filesQueued).toEqual(["Footage uploads aren't available right now"])
    expect(errors.footage).toBeTruthy()
    expect(requestVisualSchema.safeParse({ ...video, filesQueued: false }).success).toBe(true)
    // The exported schema is the uploads-off one.
    const off = makeRequestVisualSchema({ uploadsEnabled: false }).safeParse({ ...video, footageUrl: null, filesQueued: true })
    expect(off.success).toBe(false)
  })

  describe("with uploads enabled", () => {
    const on = makeRequestVisualSchema({ uploadsEnabled: true })
    const errorsOn = (body: Record<string, unknown>): Record<string, string[] | undefined> => {
      const r = on.safeParse(body)
      return r.success ? {} : r.error.flatten().fieldErrors
    }

    it("accepts filesQueued as the Video edit's only footage", () => {
      const r = on.safeParse({ ...video, footageUrl: null, filesQueued: true })
      expect(r.success).toBe(true)
      if (r.success) expect(r.data.filesQueued).toBe(true)
    })

    it("still needs footage when nothing is queued", () => {
      expect(errorsOn({ ...video, footageUrl: null, filesQueued: false }).footage).toBeTruthy()
      expect(errorsOn({ ...video, footageUrl: null }).footage).toBeTruthy()
    })

    it("refuses filesQueued on other types: uploads are Video edit only (decision 3)", () => {
      const errors = errorsOn({ status: "REQUESTED", type: "PHOTO", description: "Portrait", filesQueued: true })
      expect(errors.filesQueued).toEqual(["Footage uploads are only for Video edit requests"])
      expect(on.safeParse({ status: "REQUESTED", type: "PHOTO", description: "Portrait", filesQueued: false }).success).toBe(true)
    })

    it("leaves every other rule as it is", () => {
      expect(errorsOn({ ...video, filesQueued: true, videoHeadline: "" }).videoHeadline).toEqual(["Add a suggested headline"])
      expect(errorsOn({ status: "REQUESTED", type: "PHOTO" }).description).toEqual(["Describe what you need"])
    })
  })

  it("ignores video fields on other types (the create mapping stores them as null)", () => {
    const r = requestVisualSchema.safeParse({ status: "REQUESTED", type: "PHOTO", description: "Portrait", videoShotByRequester: false })
    expect(r.success).toBe(true)
  })
})

describe("updateVisualSchema: Video edit fields and the delivery link", () => {
  it("takes video fields as optional edits, leaving unsent ones out", () => {
    expect(updateVisualSchema.parse({ videoHeadline: " New " })).toEqual({ videoHeadline: "New" })
    expect(updateVisualSchema.parse({ footageUrl: "" })).toEqual({ footageUrl: null })
    expect(updateVisualSchema.parse({ notes: "x" })).not.toHaveProperty("videoHeadline")
  })

  it("takes a finished-work link with DELIVERED, https only, blank as null", () => {
    expect(updateVisualSchema.parse({ status: "DELIVERED", deliveredUrl: " HTTPS://YouTube.com/watch?v=1 " })).toEqual({
      status: "DELIVERED",
      deliveredUrl: "https://youtube.com/watch?v=1",
    })
    expect(updateVisualSchema.parse({ status: "DELIVERED", deliveredUrl: "" }).deliveredUrl).toBeNull()
    expect(updateVisualSchema.safeParse({ status: "DELIVERED", deliveredUrl: "http://example.com" }).success).toBe(false)
  })

  it("accepts the link alone (the route checks the row is DELIVERED) but not with another status", () => {
    expect(updateVisualSchema.safeParse({ deliveredUrl: "https://example.com/done" }).success).toBe(true)
    const r = updateVisualSchema.safeParse({ status: "IN_PROGRESS", deliveredUrl: "https://example.com/done" })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.flatten().fieldErrors.deliveredUrl).toEqual(["A finished-work link can only be set when delivering"])
  })

  it("never offers filesQueued on a PATCH", () => {
    expect(updateVisualSchema.parse({ filesQueued: true })).not.toHaveProperty("filesQueued")
  })
})
