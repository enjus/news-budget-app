import { describe, it, expect } from "vitest"
import { countOnShift, groupPeople, isObservedHoliday, isWeekend } from "./groupPeople"
import type { DaySchedulePerson } from "@/lib/hooks/useDaySchedule"

function person(id: string, resolved: DaySchedulePerson["resolved"]): DaySchedulePerson {
  return { id, name: id, teamIds: [], resolved, note: null }
}

describe("groupPeople", () => {
  it("buckets a normal day's verdicts and drops anyone working normally", () => {
    const people = [
      person("out", { split: false, status: "off", reason: "availability", source: { date: "2026-09-05", segment: "FULL_DAY", status: "OUT" } }),
      person("half", { split: true, am: { status: "working", source: "pattern" }, pm: { status: "off", reason: "availability", source: { date: "2026-09-05", segment: "AFTERNOON", status: "OUT" } } }),
      person("unavail", { split: false, status: "unavailable", source: { date: "2026-09-05", segment: "FULL_DAY", status: "UNAVAILABLE" } }),
      person("off-regular", { split: false, status: "off", reason: "regular" }),
      person("working", { split: false, status: "working", source: "pattern" }),
    ]

    const grouped = groupPeople(people, { weekend: false, shiftPersonIds: new Set() })
    expect(grouped.out.map((p) => p.id)).toEqual(["out"])
    expect(grouped.halfDay.map((p) => p.id)).toEqual(["half"])
    expect(grouped.unavailable.map((p) => p.id)).toEqual(["unavail"])
    expect(grouped.regularlyOff.map((p) => p.id)).toEqual(["off-regular"])
    expect(grouped.working).toEqual([])
    // "working" (normal pattern) never appears anywhere
    const allListed = [...grouped.out, ...grouped.halfDay, ...grouped.unavailable, ...grouped.regularlyOff]
    expect(allListed.some((p) => p.id === "working")).toBe(false)
  })

  it("on a weekend, lists who's working without a shift and leaves out regular days off", () => {
    const people = [
      person("tue-sat", { split: false, status: "working", source: "pattern" }),
      person("override-worker", { split: false, status: "working", source: "availability" }),
      person("shift-worker", {
        split: false,
        status: "working",
        source: "shift",
        shiftRoles: ["EDITOR"],
        baseline: { status: "off", reason: "regular" },
      }),
      // An explicit WORKING entry beats the shift in resolveDay(), so only the id says they're on shift.
      person("shift-and-override", { split: false, status: "working", source: "availability" }),
      person("regular-off", { split: false, status: "off", reason: "regular" }),
      person("out", { split: false, status: "off", reason: "availability", source: { date: "2027-01-09", segment: "FULL_DAY", status: "OUT" } }),
    ]

    const grouped = groupPeople(people, {
      weekend: true,
      shiftPersonIds: new Set(["shift-worker", "shift-and-override"]),
    })
    expect(grouped.working.map((p) => p.id)).toEqual(["tue-sat", "override-worker"])
    expect(grouped.regularlyOff).toEqual([])
    expect(grouped.out.map((p) => p.id)).toEqual(["out"])
  })
})

describe("countOnShift", () => {
  const outAllDay = person("out", { split: false, status: "off", reason: "availability", source: { date: "2027-01-09", segment: "FULL_DAY", status: "OUT" } })
  const outHalfDay = person("half", {
    split: true,
    am: { status: "off", reason: "availability", source: { date: "2027-01-09", segment: "MORNING", status: "OUT" } },
    pm: { status: "working", source: "shift", shiftRoles: ["EDITOR"], baseline: { status: "off", reason: "regular" } },
  })

  it("counts someone with two roles once", () => {
    expect(countOnShift([{ personId: "a" }, { personId: "a" }], [])).toEqual({ total: 1, out: 0 })
  })

  it("counts only shift workers who are out all day as out", () => {
    const offShift = { ...outAllDay, id: "not-on-shift" }
    const shifts = [{ personId: "out" }, { personId: "out" }, { personId: "half" }]
    expect(countOnShift(shifts, [outAllDay, outHalfDay, offShift])).toEqual({ total: 2, out: 1 })
  })
})

describe("isWeekend", () => {
  it("is true only for Saturday and Sunday", () => {
    // Fri 1/8 .. Mon 1/11
    expect(["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"].map(isWeekend)).toEqual([false, true, true, false])
  })
})

describe("isObservedHoliday", () => {
  it("matches a date inside an observed holiday marker's inclusive range", () => {
    const markers = [{ kind: "HOLIDAY", observed: true, startDate: "2026-11-26T00:00:00.000Z", endDate: "2026-11-26T00:00:00.000Z", label: "Thanksgiving" }]
    expect(isObservedHoliday("2026-11-26", markers)).toEqual({ label: "Thanksgiving" })
    expect(isObservedHoliday("2026-11-25", markers)).toBeNull()
  })

  it("ignores an unobserved holiday marker", () => {
    const markers = [{ kind: "HOLIDAY", observed: false, startDate: "2026-12-24T00:00:00.000Z", endDate: "2026-12-24T00:00:00.000Z", label: "Christmas Eve" }]
    expect(isObservedHoliday("2026-12-24", markers)).toBeNull()
  })

  it("ignores non-HOLIDAY markers", () => {
    const markers = [{ kind: "BLACKOUT", observed: true, startDate: "2026-12-01T00:00:00.000Z", endDate: "2026-12-31T00:00:00.000Z", label: "Blackout" }]
    expect(isObservedHoliday("2026-12-15", markers)).toBeNull()
  })
})
