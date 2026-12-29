import { describe, it, expect } from "vitest"
import {
  canEditRosterProfile,
  hasNotifiableTeam,
  isNotifiablePerson,
  classifyContentItems,
  itemDateStr,
  formatBudgetLineCopy,
  dedupeVisualCredits,
  placedVisuals,
  nextRoundHourStamp,
  breaksPubTimeRule,
  type DatedContentItem,
} from "./utils"
import type { StoryListItem } from "@/types"

function item(overrides: Partial<DatedContentItem> & { slug: string }): DatedContentItem {
  return {
    onlinePubDate: null,
    onlinePubDateTBD: true,
    ...overrides,
  }
}

const TODAY = "2026-09-08"

describe("itemDateStr", () => {
  it("returns null when onlinePubDateTBD is true, regardless of onlinePubDate", () => {
    expect(itemDateStr({ onlinePubDate: "2026-09-08T07:30:00.000Z", onlinePubDateTBD: true })).toBeNull()
  })

  it("returns null when onlinePubDate is null, even if onlinePubDateTBD is false", () => {
    // Shouldn't occur through the API (requirePubDateField enforces the pairing),
    // but legacy/out-of-band data can still have it — see /api/people/[id]/content.
    expect(itemDateStr({ onlinePubDate: null, onlinePubDateTBD: false })).toBeNull()
  })

  it("reads the date as newsroom-time-encoded-as-UTC, not local time", () => {
    expect(itemDateStr({ onlinePubDate: "2026-09-08T23:30:00.000Z", onlinePubDateTBD: false })).toBe("2026-09-08")
  })
})

describe("classifyContentItems", () => {
  it("buckets a TBD-flagged item as tbd", () => {
    const { tbd, upcoming, past } = classifyContentItems(
      [item({ slug: "A", onlinePubDateTBD: true, onlinePubDate: null })],
      TODAY
    )
    expect(tbd).toHaveLength(1)
    expect(upcoming).toHaveLength(0)
    expect(past).toHaveLength(0)
  })

  it("buckets a null-date item as tbd even when onlinePubDateTBD is false", () => {
    // The edge case behind /api/people/[id]/content's capped-mode fix: this
    // item must not be silently dropped by either the upcoming or past query.
    const { tbd } = classifyContentItems(
      [item({ slug: "A", onlinePubDateTBD: false, onlinePubDate: null })],
      TODAY
    )
    expect(tbd).toHaveLength(1)
  })

  it("treats today as upcoming, not past", () => {
    const { upcoming, past } = classifyContentItems(
      [item({ slug: "A", onlinePubDateTBD: false, onlinePubDate: `${TODAY}T09:00:00.000Z` })],
      TODAY
    )
    expect(upcoming).toHaveLength(1)
    expect(past).toHaveLength(0)
  })

  it("sorts upcoming ascending (soonest first)", () => {
    const { upcoming } = classifyContentItems(
      [
        item({ slug: "LATER", onlinePubDateTBD: false, onlinePubDate: "2026-12-01T09:00:00.000Z" }),
        item({ slug: "SOONER", onlinePubDateTBD: false, onlinePubDate: "2026-09-09T09:00:00.000Z" }),
      ],
      TODAY
    )
    expect(upcoming.map((i) => i.slug)).toEqual(["SOONER", "LATER"])
  })

  it("sorts past descending (most recent first)", () => {
    const { past } = classifyContentItems(
      [
        item({ slug: "OLDER", onlinePubDateTBD: false, onlinePubDate: "2026-01-01T09:00:00.000Z" }),
        item({ slug: "NEWER", onlinePubDateTBD: false, onlinePubDate: "2026-09-01T09:00:00.000Z" }),
      ],
      TODAY
    )
    expect(past.map((i) => i.slug)).toEqual(["NEWER", "OLDER"])
  })

  it("sorts tbd alphabetically by slug", () => {
    const { tbd } = classifyContentItems(
      [
        item({ slug: "ZEBRA", onlinePubDateTBD: true, onlinePubDate: null }),
        item({ slug: "APPLE", onlinePubDateTBD: true, onlinePubDate: null }),
      ],
      TODAY
    )
    expect(tbd.map((i) => i.slug)).toEqual(["APPLE", "ZEBRA"])
  })
})

describe("formatBudgetLineCopy visual credits", () => {
  const story = (visuals: { type: string; status: string; name: string }[]) =>
    ({
      slug: "council-vote",
      budgetLine: "Council votes",
      wordCount: null,
      assignments: [],
      visuals: visuals.map((v, i) => ({ id: String(i), type: v.type, status: v.status, person: { name: v.name } })),
    }) as unknown as StoryListItem

  it("credits planned and delivered visuals only", () => {
    const copy = formatBudgetLineCopy(
      story([
        { type: "PHOTO", status: "PLANNED", name: "Ann Smith" },
        { type: "PHOTO", status: "DELIVERED", name: "Bo Jones" },
        { type: "PHOTO", status: "REQUESTED", name: "Cy Requested" },
        { type: "PHOTO", status: "ASSIGNED", name: "Di Assigned" },
        { type: "PHOTO", status: "IN_PROGRESS", name: "Ed Working" },
        { type: "PHOTO", status: "DECLINED", name: "Flo Declined" },
        { type: "GRAPHIC", status: "CANCELED", name: "Gus Canceled" },
      ])
    )
    expect(copy).toContain("Photos by SMITH & JONES")
    expect(copy).not.toMatch(/Requested|Assigned|Working|Declined|Canceled|Graphic by/i)
  })
})

describe("formatBudgetLineCopy punctuation", () => {
  const copy = (budgetLine: string, wordCount: number | null = 1200) =>
    formatBudgetLineCopy({
      slug: "council-vote",
      budgetLine,
      wordCount,
      assignments: [],
      visuals: [],
    } as unknown as StoryListItem)

  it("puts one period after the budget line, whether or not it was typed", () => {
    for (const line of ["Council votes", "Council votes.", "Council votes. ", "Council votes..", "Council votes.\n", "Council votes.\u00a0"]) {
      expect(copy(line), JSON.stringify(line)).toBe("council vote: Council votes. 1,200 words")
    }
  })

  it("adds no period after a line that already ends a sentence", () => {
    for (const line of ['Mayor says "no."', "Mayor says “no.”", "Will it pass?", "It passed!", "(It passed.)", "And then…", "And then..."]) {
      expect(copy(line), line).toBe(`council vote: ${line} 1,200 words`)
    }
  })

  it("keeps the ending as typed when nothing follows the budget line", () => {
    expect(copy("Council votes.", null)).toBe("council vote: Council votes.")
    expect(copy("Council votes", null)).toBe("council vote: Council votes")
  })

  it("still adds a period after a closing quote with no punctuation inside", () => {
    expect(copy("Mayor vetoes “sit-lie”")).toBe("council vote: Mayor vetoes “sit-lie”. 1,200 words")
  })
})

describe("dedupeVisualCredits", () => {
  it("collapses duplicate story+type credits", () => {
    const out = dedupeVisualCredits([
      { storyId: "s1", type: "PHOTO", n: 1 },
      { storyId: "s1", type: "PHOTO", n: 2 },
      { storyId: "s1", type: "GRAPHIC", n: 3 },
    ])
    expect(out.map((v) => v.n)).toEqual([1, 3])
  })

  it("drops unplaced visuals instead of collapsing them into one null:PHOTO entry", () => {
    const out = dedupeVisualCredits([
      { storyId: null, type: "PHOTO", n: 1 },
      { storyId: null, type: "PHOTO", n: 2 },
      { storyId: "s1", type: "PHOTO", n: 3 },
    ])
    expect(out.map((v) => v.n)).toEqual([3])
  })
})

describe("placedVisuals", () => {
  it("keeps only credits whose story exists", () => {
    const out = placedVisuals([{ story: { id: "a" } }, { story: null }, { story: { id: "b" } }])
    expect(out.map((v) => v.story.id)).toEqual(["a", "b"])
  })
})

// Roster profile + map pin edit rights: self, admins, and — for contributors
// only — anyone who can create content.
describe("canEditRosterProfile", () => {
  it("lets anyone edit their own profile, staff or not", () => {
    expect(canEditRosterProfile("VIEWER", "p1", "p1", true)).toBe(true)
    expect(canEditRosterProfile("PRODUCER", "p1", "p1", false)).toBe(true)
  })

  it("lets admins edit anyone", () => {
    expect(canEditRosterProfile("ADMIN", null, "p2", true)).toBe(true)
    expect(canEditRosterProfile("LEADERSHIP", "p1", "p2", false)).toBe(true)
  })

  it("lets content creators edit a contributor", () => {
    expect(canEditRosterProfile("MANAGING_PRODUCER", "p1", "p2", false)).toBe(true)
    expect(canEditRosterProfile("PRODUCER", null, "p2", false)).toBe(true)
  })

  it("keeps a staffer's profile self-or-admin", () => {
    expect(canEditRosterProfile("MANAGING_PRODUCER", "p1", "p2", true)).toBe(false)
    expect(canEditRosterProfile("PRODUCER", null, "p2", true)).toBe(false)
  })

  it("never lets a viewer edit someone else", () => {
    expect(canEditRosterProfile("VIEWER", "p1", "p2", false)).toBe(false)
    expect(canEditRosterProfile("VIEWER", null, "p2", false)).toBe(false)
    expect(canEditRosterProfile("VIEWER", undefined, "p2", true)).toBe(false)
  })
})

describe("isNotifiablePerson / hasNotifiableTeam", () => {
  const staff = { email: "a@x.com", isActive: true, isStaff: true }
  const contributor = { email: "c@x.com", isActive: true, isStaff: false }
  const inactive = { email: "i@x.com", isActive: false, isStaff: true }
  const noEmail = { email: null, isActive: true, isStaff: true }

  it("only active staff with an email are notifiable", () => {
    expect(isNotifiablePerson(staff)).toBe(true)
    expect(isNotifiablePerson(contributor)).toBe(false)
    expect(isNotifiablePerson(inactive)).toBe(false)
    expect(isNotifiablePerson(noEmail)).toBe(false)
    expect(isNotifiablePerson(null)).toBe(false)
  })

  it("hides Notify All for a contributor-only team", () => {
    expect(hasNotifiableTeam([{ person: contributor }], [{ person: null, status: "PLANNED" }])).toBe(false)
    expect(hasNotifiableTeam([], [])).toBe(false)
  })

  it("counts a notifiable visual credit with no assignees", () => {
    expect(hasNotifiableTeam([{ person: contributor }], [{ person: staff, status: "PLANNED" }])).toBe(true)
  })

  it("ignores visual credits outside a notifiable status, like collectEmails()", () => {
    for (const status of ["REQUESTED", "DECLINED", "CANCELED"]) {
      expect(hasNotifiableTeam([], [{ person: staff, status }])).toBe(false)
    }
    for (const status of ["PLANNED", "ASSIGNED", "IN_PROGRESS", "DELIVERED"]) {
      expect(hasNotifiableTeam([], [{ person: staff, status }])).toBe(true)
    }
    // A notifiable status still doesn't rescue a contributor or inactive credit.
    expect(hasNotifiableTeam([], [{ person: contributor, status: "ASSIGNED" }])).toBe(false)
    expect(hasNotifiableTeam([], [{ person: inactive, status: "DELIVERED" }])).toBe(false)
  })

  it("leaves out the poster, case-insensitively, like the server", () => {
    expect(hasNotifiableTeam([{ person: staff }], [], "A@X.com")).toBe(false)
    expect(hasNotifiableTeam([{ person: staff }], [], "someone@else.com")).toBe(true)
  })
})

describe("nextRoundHourStamp", () => {
  const stamp = (iso: string) => nextRoundHourStamp(new Date(iso))

  it("rounds up to the next Pacific hour, stored as newsroom time in UTC", () => {
    expect(stamp("2026-12-28T22:20:00Z")).toBe("2026-12-28T15:00:00.000Z") // 2:20 PM PST
    expect(stamp("2026-07-01T21:59:59Z")).toBe("2026-07-01T15:00:00.000Z") // 2:59 PM PDT
  })

  it("moves on a full hour when it's exactly on the hour", () => {
    expect(stamp("2026-12-28T22:00:00Z")).toBe("2026-12-28T15:00:00.000Z")
  })

  it("rolls over to midnight tomorrow, including across a year", () => {
    expect(stamp("2026-12-29T07:20:00Z")).toBe("2026-12-29T00:00:00.000Z") // Dec 28, 11:20 PM
    expect(stamp("2027-01-01T07:20:00Z")).toBe("2027-01-01T00:00:00.000Z") // Dec 31, 11:20 PM
  })

  it("uses the Pacific date in the evening, when UTC is already tomorrow", () => {
    expect(stamp("2026-12-29T04:20:00Z")).toBe("2026-12-28T21:00:00.000Z") // Dec 28, 8:20 PM
  })

  it("skips the hour that doesn't exist when daylight time starts", () => {
    expect(stamp("2026-03-08T09:30:00Z")).toBe("2026-03-08T03:00:00.000Z") // 1:30 AM PST
  })
})

describe("breaksPubTimeRule", () => {
  const date = "2026-12-28T15:00:00.000Z"
  const dated = (status: string) => ({ status, onlinePubDate: date, onlinePubDateTBD: false })
  const tbd = (status: string) => ({ status, onlinePubDate: null, onlinePubDateTBD: true })

  it("refuses a status-only change to a timed status when the item is TBD", () => {
    for (const status of ["SCHEDULED", "PUBLISHED_ITERATING", "PUBLISHED_FINAL"]) {
      expect(breaksPubTimeRule(tbd("DRAFT"), { status }), status).toBe(true)
      expect(breaksPubTimeRule(dated("DRAFT"), { status }), status).toBe(false)
    }
    expect(breaksPubTimeRule(tbd("DRAFT"), { status: "SHELVED" })).toBe(false)
  })

  it("refuses removing the date from a timed item, but not from a draft", () => {
    const toTbd = { onlinePubDateTBD: true, onlinePubDate: null }
    expect(breaksPubTimeRule(dated("SCHEDULED"), toTbd)).toBe(true)
    expect(breaksPubTimeRule(dated("SCHEDULED"), { onlinePubDate: null })).toBe(true)
    expect(breaksPubTimeRule(dated("DRAFT"), toTbd)).toBe(false)
  })

  it("judges a status and date sent together by the result", () => {
    expect(breaksPubTimeRule(tbd("DRAFT"), { status: "SCHEDULED", onlinePubDateTBD: false, onlinePubDate: date })).toBe(false)
    expect(breaksPubTimeRule(dated("SCHEDULED"), { status: "DRAFT", onlinePubDateTBD: true, onlinePubDate: null })).toBe(false)
  })

  it("lets an older published item with no date take unrelated edits, but not another timed status", () => {
    expect(breaksPubTimeRule(tbd("PUBLISHED_FINAL"), {})).toBe(false)
    expect(breaksPubTimeRule(tbd("PUBLISHED_FINAL"), { status: "PUBLISHED_FINAL" })).toBe(false)
    expect(breaksPubTimeRule(tbd("PUBLISHED_FINAL"), { status: "PUBLISHED_ITERATING" })).toBe(true)
    expect(breaksPubTimeRule(tbd("PUBLISHED_FINAL"), { status: "DRAFT" })).toBe(false)
  })
})
