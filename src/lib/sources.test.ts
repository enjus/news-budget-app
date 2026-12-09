import { describe, it, expect } from "vitest"
import {
  sourceNameKey, groupNameKey, splitPhoneExtension, normalizeSourcePhone, normalizeExtension, telHref,
  groupPath, groupPathNodes, groupDescendantIds, wouldCreateCycle, hiddenGroupIds, buildSnapshot, diffSnapshots, findDuplicates,
  duplicateReasonText, buildSourcesCsv, SOURCES_CSV_HEADER, canSetDoNotContact, canWriteSources,
  canArchiveSourceGroup, canDeleteSourceGroup, canAdministerSources, shortDatePacific,
  type SourceSnapshot, type SnapshotInput,
} from "@/lib/sources"

describe("permissions", () => {
  it("lets only Admin and Leadership set do-not-contact, delete, import and export", () => {
    for (const fn of [canSetDoNotContact, canAdministerSources, canDeleteSourceGroup]) {
      expect(fn("ADMIN")).toBe(true)
      expect(fn("LEADERSHIP")).toBe(true)
      expect(fn("MANAGING_PRODUCER")).toBe(false)
      expect(fn("SUPERVISOR")).toBe(false)
      expect(fn("PRODUCER")).toBe(false)
      expect(fn("VIEWER")).toBe(false)
    }
  })

  it("lets elevated roles archive groups", () => {
    expect(canArchiveSourceGroup("SUPERVISOR")).toBe(true)
    expect(canArchiveSourceGroup("PRODUCER")).toBe(false)
  })

  it("lets every content creator write, but not viewers", () => {
    expect(canWriteSources("PRODUCER")).toBe(true)
    expect(canWriteSources("VIEWER")).toBe(false)
  })
})

describe("sourceNameKey", () => {
  it("ignores case, punctuation, initials, honorifics and word order", () => {
    const key = sourceNameKey("Jane Smith")
    expect(sourceNameKey("Smith, Jane A.")).toBe(key)
    expect(sourceNameKey("Dr. Jane  Smith")).toBe(key)
    expect(sourceNameKey("JANE SMITH")).toBe(key)
  })

  it("strips accents and joins apostrophes", () => {
    expect(sourceNameKey("José O'Brien")).toBe(sourceNameKey("Jose OBrien"))
  })

  it("keeps different names apart", () => {
    expect(sourceNameKey("Jane Smith")).not.toBe(sourceNameKey("Jane Smithers"))
  })

  it("is empty for a name of only initials", () => {
    expect(sourceNameKey("J. Q.")).toBe("")
  })
})

describe("groupNameKey", () => {
  it("ignores case and spacing", () => {
    expect(groupNameKey("  City   Council ")).toBe(groupNameKey("city council"))
  })
})

describe("phones", () => {
  it("splits extensions in every common form", () => {
    expect(splitPhoneExtension("503-555-0100 x12")).toEqual({ number: "503-555-0100", extension: "12" })
    expect(splitPhoneExtension("503-555-0100, ext. 12")).toEqual({ number: "503-555-0100", extension: "12" })
    expect(splitPhoneExtension("(503) 555-0100 extension 12")).toEqual({ number: "(503) 555-0100", extension: "12" })
    expect(splitPhoneExtension("tel:+1-503-555-0100;ext=12")).toEqual({ number: "+1-503-555-0100", extension: "12" })
    expect(splitPhoneExtension("503-555-0100")).toEqual({ number: "503-555-0100", extension: null })
  })

  it("normalizes to E.164 and keeps the extension", () => {
    expect(normalizeSourcePhone("(503) 555-0100 x 12")).toEqual({ number: "+15035550100", extension: "12" })
    expect(normalizeSourcePhone("+44 20 7946 0958")).toEqual({ number: "+442079460958", extension: null })
  })

  it("returns null for blank and undefined for invalid", () => {
    expect(normalizeSourcePhone("  ")).toBeNull()
    expect(normalizeSourcePhone("555")).toBeUndefined()
  })

  it("normalizes a separate extension field", () => {
    expect(normalizeExtension("x 12")).toBe("12")
    expect(normalizeExtension("")).toBeNull()
    expect(normalizeExtension("12a")).toBeUndefined()
  })

  it("dials an extension after a pause", () => {
    expect(telHref("+15035550100", "12")).toBe("tel:+15035550100,12")
    expect(telHref("+15035550100", null)).toBe("tel:+15035550100")
  })
})

describe("group tree", () => {
  const groups = [
    { id: "pol", name: "Politics", parentId: null },
    { id: "leg", name: "Oregon Legislature", parentId: "pol" },
    { id: "s27", name: "2027 Session", parentId: "leg" },
    { id: "gov", name: "Government", parentId: null },
  ]

  it("builds the path from the root", () => {
    expect(groupPath(groups, "s27")).toBe("Politics › Oregon Legislature › 2027 Session")
  })

  it("gives each level's id and name, top first, for linking", () => {
    expect(groupPathNodes(groups, "s27")).toEqual([
      { id: "pol", name: "Politics" },
      { id: "leg", name: "Oregon Legislature" },
      { id: "s27", name: "2027 Session" },
    ])
    expect(groupPathNodes(groups, "missing")).toEqual([])
  })

  it("includes every descendant", () => {
    expect(groupDescendantIds(groups, "pol").sort()).toEqual(["leg", "pol", "s27"])
    expect(groupDescendantIds(groups, "gov")).toEqual(["gov"])
  })

  it("refuses a move under the group itself or its descendants", () => {
    expect(wouldCreateCycle(groups, "pol", "s27")).toBe(true)
    expect(wouldCreateCycle(groups, "pol", "pol")).toBe(true)
    expect(wouldCreateCycle(groups, "s27", "gov")).toBe(false)
    expect(wouldCreateCycle(groups, "s27", null)).toBe(false)
  })

  it("hides archived groups and everything below them", () => {
    const withArchive = groups.map((g) => ({ ...g, archivedAt: g.id === "leg" ? new Date() : null }))
    expect([...hiddenGroupIds(withArchive)].sort()).toEqual(["leg", "s27"])
  })

  it("survives a corrupt loop without hanging", () => {
    const loop = [
      { id: "a", name: "A", parentId: "b" },
      { id: "b", name: "B", parentId: "a" },
    ]
    expect(groupPath(loop, "a")).toBe("B › A")
    expect(groupDescendantIds(loop, "a").sort()).toEqual(["a", "b"])
  })
})

describe("snapshots and history diff", () => {
  const groups = [
    { id: "pol", name: "Politics", parentId: null },
    { id: "cc", name: "City Council", parentId: "pol" },
  ]
  const base: SnapshotInput = {
    name: "Jane Smith",
    title: "Commissioner",
    pronouns: null,
    notes: null,
    xHandle: null,
    blueskyHandle: null,
    linkedinSlug: null,
    instagramHandle: null,
    archivedAt: null,
    doNotContact: false,
    doNotContactReason: null,
    phones: [{ label: "CELL", number: "+15035550100", extension: null }],
    emails: [{ label: "WORK", email: "jane@example.gov" }],
    memberships: [{ groupId: "cc", role: "District 3" }],
  }

  it("snapshots group paths as they are now", () => {
    expect(buildSnapshot(base, groups).groups).toEqual([
      { groupId: "cc", path: "Politics › City Council", role: "District 3" },
    ])
  })

  it("has no diff for the first revision", () => {
    expect(diffSnapshots(null, buildSnapshot(base, groups))).toEqual([])
  })

  it("reports field, list, role, archive and do-not-contact changes", () => {
    const prev = buildSnapshot(base, groups)
    const next: SourceSnapshot = {
      ...buildSnapshot(
        {
          ...base,
          title: "Council President",
          phones: [{ label: "OFFICE", number: "+15035550111", extension: "4" }],
          memberships: [{ groupId: "cc", role: "President" }, { groupId: "pol", role: null }],
          archivedAt: new Date(),
          doNotContact: true,
          doNotContactReason: "Go through her chief of staff",
        },
        groups
      ),
    }
    expect(diffSnapshots(prev, next)).toEqual([
      { field: "Title", before: "Commissioner", after: "Council President" },
      { field: "Phone", before: "Cell: (503) 555-0100", after: null },
      { field: "Phone", before: null, after: "Office: (503) 555-0111 ext. 4" },
      { field: "Group role", before: "Politics › City Council (District 3)", after: "Politics › City Council (President)" },
      { field: "Group", before: null, after: "Politics" },
      { field: "Archived", before: null, after: "Archived" },
      { field: "Do not contact", before: null, after: "Go through her chief of staff" },
    ])
  })

  it("doesn't report a group renamed between edits", () => {
    const prev = buildSnapshot(base, groups)
    const renamed = groups.map((g) => (g.id === "cc" ? { ...g, name: "Portland City Council" } : g))
    expect(diffSnapshots(prev, buildSnapshot(base, renamed))).toEqual([])
  })
})

describe("findDuplicates", () => {
  const existing = [
    { id: "1", name: "Smith, Jane", title: null, archivedAt: null, phones: [], emails: [] },
    { id: "2", name: "Bob Jones", title: "PIO", archivedAt: new Date(), phones: [{ number: "+15035550100" }], emails: [] },
    { id: "3", name: "Ann Lee", title: null, archivedAt: null, phones: [], emails: [{ email: "ann@example.org" }] },
  ]

  it("matches on name, phone and email, labeling archived sources", () => {
    const matches = findDuplicates(
      { name: "Jane Smith", phones: ["+15035550100"], emails: ["ANN@example.org"] },
      existing
    )
    expect(matches).toEqual([
      { id: "1", name: "Smith, Jane", title: null, archived: false, reasons: ["name"] },
      { id: "2", name: "Bob Jones", title: "PIO", archived: true, reasons: ["phone"] },
      { id: "3", name: "Ann Lee", title: null, archived: false, reasons: ["email"] },
    ])
  })

  it("skips the source being edited", () => {
    expect(findDuplicates({ name: "Jane Smith", phones: [], emails: [] }, existing, "1")).toEqual([])
  })

  it("describes the reasons", () => {
    expect(duplicateReasonText(["name"])).toBe("Same name")
    expect(duplicateReasonText(["name", "phone", "email"])).toBe("Same name, phone number and email")
  })
})

describe("buildSourcesCsv", () => {
  it("writes one guarded row per source", () => {
    const rows = buildSourcesCsv([
      {
        name: "=Jane",
        title: null,
        pronouns: "she/her",
        notes: null,
        xHandle: "jane",
        blueskyHandle: null,
        linkedinSlug: null,
        instagramHandle: null,
        doNotContact: true,
        doNotContactReason: "Ask Maria",
        archivedAt: null,
        updatedAt: new Date("2026-12-01T20:00:00Z"),
        updatedByName: "Sam",
        lastContactAt: null,
        lastContactByName: null,
        phones: [
          { label: "CELL", number: "+15035550100", extension: null },
          { label: "OFFICE", number: "+15035550111", extension: "4" },
        ],
        emails: [{ label: "WORK", email: "jane@example.gov" }],
        groups: [{ path: "Politics › City Council", role: "District 3" }],
      },
    ])
    expect(rows[0]).toEqual(SOURCES_CSV_HEADER)
    expect(rows[1][0]).toBe("'=Jane")
    expect(rows[1][3]).toBe("Cell: (503) 555-0100; Office: (503) 555-0111 ext. 4")
    expect(rows[1][5]).toBe("Politics › City Council (District 3)")
    expect(rows[1][11]).toBe("Yes")
    expect(rows[1][12]).toBe("Ask Maria")
    expect(rows[1][16]).toBe("2026-12-01")
  })
})

describe("shortDatePacific", () => {
  it("uses the Pacific date and adds the year only outside the current one", () => {
    // 2026-03-05 03:00 UTC is still Mar 4 in Portland.
    expect(shortDatePacific(new Date("2026-03-05T03:00:00Z"), "2026-12-08")).toBe("Mar 4")
    expect(shortDatePacific(new Date("2025-03-05T20:00:00Z"), "2026-12-08")).toBe("Mar 5, 2025")
  })
})
