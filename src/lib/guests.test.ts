import { describe, it, expect } from "vitest"
import { assigneeName, assigneeRoleLabel, assigneeShortName, guestNameToOffer, sameGuestName, GUEST_NAME_MAX } from "./guests"
import { reporterTeamExclusionFilter } from "./budget-query"
import { pendingAssignmentBody, withPendingGuest } from "./hooks/usePendingAddMe"
import { claimPitchSchema, createAssignmentSchema } from "./validations"
import type { Person } from "@/types"

const staff = { person: { name: "Ana Van_Der_Berg" }, guestName: null, role: "REPORTER" }
const guest = { person: null, guestName: "Associated Press", role: "REPORTER" }

describe("assignee names", () => {
  it("shows a person's name with the underscores removed, and the surname when compact", () => {
    expect(assigneeName(staff)).toBe("Ana Van Der Berg")
    expect(assigneeShortName(staff)).toBe("Van Der Berg")
    expect(assigneeRoleLabel(staff)).toBe("Reporter")
  })

  it("shows a guest's full name even when compact, and marks the role", () => {
    expect(assigneeName(guest)).toBe("Associated Press")
    expect(assigneeShortName(guest)).toBe("Associated Press")
    expect(assigneeRoleLabel(guest)).toBe("Reporter · Guest")
  })
})

describe("sameGuestName", () => {
  it("ignores case but takes every character literally", () => {
    expect(sameGuestName("Jeremy Smith", "JEREMY smith")).toBe(true)
    expect(sameGuestName("KOIN 6", "KOIN_6")).toBe(false)
    expect(sameGuestName(null, "KOIN 6")).toBe(false)
  })
})

describe("guestNameToOffer", () => {
  const people = [{ name: "Jeremy Smithson" }, { name: "Ana Van_Der_Berg" }]

  it("offers a normalized name that isn't anyone's, even when it partly matches someone", () => {
    expect(guestNameToOffer("  Jeremy   Smith ", people)).toBe("Jeremy Smith")
  })

  it("offers nothing for an exact match, ignoring case and stored underscores", () => {
    expect(guestNameToOffer("jeremy smithson", people)).toBeNull()
    expect(guestNameToOffer("Ana van der Berg", people)).toBeNull()
  })

  it("offers nothing when blank or too long", () => {
    expect(guestNameToOffer("   ", people)).toBeNull()
    expect(guestNameToOffer("x".repeat(GUEST_NAME_MAX + 1), people)).toBeNull()
  })
})

describe("createAssignmentSchema", () => {
  const personId = "cjld2cjxh0000qzrmn831i7rn"

  it("takes a person or a guest, and normalizes the guest's name", () => {
    expect(createAssignmentSchema.parse({ personId, role: "REPORTER" })).toEqual({ personId, role: "REPORTER" })
    expect(createAssignmentSchema.parse({ guestName: " Jeremy  Smith ", role: "EDITOR" })).toEqual({
      guestName: "Jeremy Smith",
      role: "EDITOR",
    })
  })

  it("refuses both, neither, and a blank guest", () => {
    expect(createAssignmentSchema.safeParse({ personId, guestName: "Jeremy Smith", role: "REPORTER" }).success).toBe(false)
    expect(createAssignmentSchema.safeParse({ role: "REPORTER" }).success).toBe(false)
    expect(createAssignmentSchema.safeParse({ guestName: "  ", role: "REPORTER" }).success).toBe(false)
  })

  it("doesn't let a guest claim a pitch", () => {
    expect(claimPitchSchema.safeParse({ guestName: "Jeremy Smith", role: "REPORTER" }).success).toBe(false)
  })
})

describe("pending guests in the create forms", () => {
  it("adds a guest once per role, ignoring case", () => {
    const one = withPendingGuest([], "Jeremy Smith", "REPORTER")
    expect(withPendingGuest(one, "jeremy smith", "REPORTER")).toBe(one)
    expect(withPendingGuest(one, "Jeremy Smith", "EDITOR")).toHaveLength(2)
  })

  it("saves a guest by name and a person by id", () => {
    expect(pendingAssignmentBody({ person: null, guestName: "Jeremy Smith", role: "REPORTER" })).toEqual({
      guestName: "Jeremy Smith",
      role: "REPORTER",
    })
    expect(pendingAssignmentBody({ person: { id: "p1" } as Person, role: "EDITOR" })).toEqual({ personId: "p1", role: "EDITOR" })
  })
})

describe("reporterTeamExclusionFilter", () => {
  it("keeps items with a guest in the role, whose null personId never passes notIn", () => {
    expect(reporterTeamExclusionFilter(["p1"])).toMatchObject({
      OR: expect.arrayContaining([{ assignments: { some: { role: "REPORTER", personId: null } } }]),
    })
  })
})
