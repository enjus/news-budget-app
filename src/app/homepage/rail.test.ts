import { describe, it, expect } from "vitest"
import { SHIFT_ROLES } from "@/lib/utils"
import { SCHEDULE_START_DATE } from "@/lib/schedule"
import {
  SHIFT_RAIL_ROLES,
  filedAgo,
  fullShiftDate,
  moreUnclaimedLabel,
  pitchExpiryWarning,
  shiftRailWindow,
  unclaimedPitches,
} from "./rail"

function pitch(id: string, claimed: boolean) {
  return { id, assignments: claimed ? [{ personId: "p" }] : [] }
}

describe("unclaimedPitches", () => {
  it("filters out claimed pitches before taking three", () => {
    const pool = [pitch("a", true), pitch("b", false), pitch("c", true), pitch("d", false), pitch("e", false), pitch("f", false)]
    const { shown, more } = unclaimedPitches(pool)
    expect(shown.map((p) => p.id)).toEqual(["b", "d", "e"])
    expect(more).toBe(1)
  })

  it("reports no more when three or fewer are unclaimed", () => {
    expect(unclaimedPitches([pitch("a", false), pitch("b", false), pitch("c", false)]).more).toBe(0)
    expect(unclaimedPitches([pitch("a", true)])).toEqual({ shown: [], more: 0 })
  })
})

describe("moreUnclaimedLabel", () => {
  it("pluralizes", () => {
    expect(moreUnclaimedLabel(1)).toBe("1 more unclaimed pitch")
    expect(moreUnclaimedLabel(9)).toBe("9 more unclaimed pitches")
  })
})

describe("pitchExpiryWarning", () => {
  const now = new Date("2026-12-04T18:00:00Z")

  it("warns only within two days", () => {
    expect(pitchExpiryWarning("2026-12-05T02:00:00Z", now)).toBe("Expires today")
    expect(pitchExpiryWarning("2026-12-05T19:00:00Z", now)).toBe("Expires tomorrow")
    expect(pitchExpiryWarning("2026-12-06T19:00:00Z", now)).toBe("Expires in 2d")
    expect(pitchExpiryWarning("2026-12-07T19:00:00Z", now)).toBeNull()
  })

  it("shows nothing for an evergreen pitch and 'today' once past due", () => {
    expect(pitchExpiryWarning(null, now)).toBeNull()
    expect(pitchExpiryWarning("2026-12-02T00:00:00Z", now)).toBe("Expires today")
  })
})

describe("filedAgo", () => {
  const now = new Date("2026-12-04T18:00:00Z")

  it("uses the largest whole unit", () => {
    expect(filedAgo("2026-12-04T17:59:40Z", now)).toBe("Filed just now")
    expect(filedAgo("2026-12-04T17:20:00Z", now)).toBe("Filed 40m ago")
    expect(filedAgo("2026-12-04T15:00:00Z", now)).toBe("Filed 3h ago")
    expect(filedAgo("2026-12-01T17:00:00Z", now)).toBe("Filed 3d ago")
  })

  it("treats a slightly-ahead clock as just now", () => {
    expect(filedAgo("2026-12-04T18:02:00Z", now)).toBe("Filed just now")
  })
})

describe("shiftRailWindow", () => {
  it("starts at the cutover until the schedule launches", () => {
    expect(shiftRailWindow("2026-12-04")).toEqual({ start: SCHEDULE_START_DATE, end: "2027-01-14" })
  })

  it("covers two weeks from today after it", () => {
    expect(shiftRailWindow("2027-03-10")).toEqual({ start: "2027-03-10", end: "2027-03-23" })
  })
})

describe("fullShiftDate", () => {
  it("formats the date-only string without shifting the day", () => {
    expect(fullShiftDate("2027-01-02")).toBe("Saturday, January 2")
  })
})

describe("SHIFT_RAIL_ROLES", () => {
  it("covers every shift role", () => {
    expect([...SHIFT_RAIL_ROLES].sort()).toEqual([...SHIFT_ROLES].sort())
  })
})
