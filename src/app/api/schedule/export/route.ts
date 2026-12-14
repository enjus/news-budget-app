import { NextRequest, NextResponse } from "next/server";
import { dateOnly, displayName, toDateString, SHIFT_ROLE_LABELS } from "@/lib/utils";
import { clampToScheduleStart, isBeforeScheduleStart, SCHEDULE_START_LABEL, resolveDay, resolveNotes, detectBlackoutOverlap, expandDateRange, shiftRolesOn, type AvailabilityEntry, type ResolvedDay, type ResolvedSegment } from "@/lib/schedule";
import { loadScheduleWindow, toShiftEntries, type AvailabilityRow } from "@/lib/schedule-queries";
import { toCsvRow } from "@/lib/csv";

export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

// A fuller-fidelity label than the UI chip's (which leaves plain "working
// normally" blank as a visual convention) — a CSV export is the record, so
// every row states its status explicitly.
function segmentLabel(segment: ResolvedSegment): string {
  if (segment.status === "off" && segment.reason === "regular") return "Regularly off";
  if (segment.status === "off" && segment.reason === "holiday") return `Holiday: ${segment.markerLabel}`;
  if (segment.status === "off" && segment.reason === "availability") return "Out";
  if (segment.status === "unavailable") return "Unavailable";
  if (segment.status === "working" && segment.source === "availability") return "Working (override)";
  if (segment.status === "working" && segment.source === "shift") return `Working (shift: ${roleList(segment.shiftRoles)})`;
  return "Working";
}

function roleList(roles: string[]): string {
  return roles.map((r) => SHIFT_ROLE_LABELS[r] ?? r).join(", ");
}

function statusLabel(resolved: ResolvedDay): string {
  if (!resolved.split) return segmentLabel(resolved);
  return `Split (AM: ${segmentLabel(resolved.am)}, PM: ${segmentLabel(resolved.pm)})`;
}

// A split (half-day) date can carry a note on either half — surface both
// rather than blanking the column, since this export is meant to be the
// complete record (a half-day PTO note like "doctor appt AM" is exactly the
// kind of detail someone exports the CSV to keep). Built on the same
// resolveNotes() the other schedule routes use, then flattened to one
// column for the CSV.
function noteFor(resolved: ResolvedDay, rowsForDate: AvailabilityRow[]): string {
  const { note, amNote, pmNote } = resolveNotes(resolved, rowsForDate);
  if (!resolved.split) return note ?? "";
  return [amNote && `AM: ${amNote}`, pmNote && `PM: ${pmNote}`].filter(Boolean).join(" / ");
}

// CSV export of the full roster's resolved schedule over a range (issue #19
// §10 — "people trust a system they can get their data out of"). One row
// per roster person × date in range, the complete record rather than just
// exceptions — an editor exporting a season wants every day accounted for,
// not only the ones with an override. Read-open, matching every other
// schedule GET; batched via the same loadScheduleWindow() as /api/schedule/week.
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const start = searchParams.get("start");
    const end = searchParams.get("end");

    if (!start || !end || !DATE_RE.test(start) || !DATE_RE.test(end) || end < start) {
      return NextResponse.json({ error: "start and end (YYYY-MM-DD, end >= start) are required" }, { status: 400 });
    }

    // Issue #85: the spreadsheet is the only source before the cutover, so the
    // export starts no earlier than it (and has nothing to say if it ends
    // earlier).
    if (isBeforeScheduleStart(end)) {
      // Plain text, not JSON: this endpoint is opened as a CSV download, so a
      // browser navigating here should show a readable message.
      return new Response(`Nothing to export: the schedule starts ${SCHEDULE_START_LABEL}. Earlier dates are in the spreadsheet.
`, {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    const exportStart = clampToScheduleStart(start);

    const startDate = dateOnly(exportStart);
    const endDate = dateOnly(end);
    const dayCount = Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (dayCount > MAX_RANGE_DAYS) {
      return NextResponse.json({ error: `Range too large — max ${MAX_RANGE_DAYS} days` }, { status: 400 });
    }

    // Delegated to the same tested range-walker the availability write path
    // uses, rather than a second hand-rolled ms-based loop (unconditional
    // here — skipNonWorkingDays only matters for a write).
    const dates = expandDateRange(exportStart, end, { skipNonWorkingDays: false, workSchedule: [], markers: [] });

    const { roster, teams, availabilityByPerson, workScheduleByPerson, shiftsByPerson, markers } = await loadScheduleWindow(
      startDate,
      endDate,
      ["HOLIDAY", "BLACKOUT"]
    );
    const teamNameById = new Map(teams.map((t) => [t.id, t.name]));
    const holidayMarkers = markers.filter((m) => m.kind === "HOLIDAY");
    const blackoutMarkers = markers.filter((m) => m.kind === "BLACKOUT");

    const rows: string[] = [toCsvRow(["Person", "Teams", "Date", "Status", "Note", "PTO restricted", "Shift"])];

    for (const person of roster) {
      const teamNames = person.teamIds.map((id) => teamNameById.get(id) ?? id).join("; ");
      const rawRows = availabilityByPerson.get(person.id) ?? [];
      const entries: AvailabilityEntry[] = rawRows.map((r) => ({
        date: toDateString(r.date),
        segment: r.segment,
        status: r.status,
      }));
      const personWorkSchedule = workScheduleByPerson.get(person.id) ?? [];
      const shifts = toShiftEntries(shiftsByPerson.get(person.id) ?? []);

      for (const date of dates) {
        const resolved = resolveDay(dateOnly(date), entries, personWorkSchedule, holidayMarkers, shifts);
        const inBlackout = detectBlackoutOverlap([date], blackoutMarkers).length > 0;
        const rowsForDate = rawRows.filter((r) => toDateString(r.date) === date);

        rows.push(
          toCsvRow([
            displayName(person.name),
            teamNames,
            date,
            statusLabel(resolved),
            noteFor(resolved, rowsForDate),
            inBlackout ? "Y" : "N",
            // Its own column (not only in Status) so a shift the person is
            // out for still shows: an explicit OUT beats the shift.
            roleList(shiftRolesOn(shifts, date).shiftRoles ?? []),
          ])
        );
      }
    }

    return new Response(rows.join("\n") + "\n", {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="schedule-${exportStart}-to-${end}.csv"`,
      },
    });
  } catch (error) {
    console.error("GET /api/schedule/export error:", error);
    return NextResponse.json({ error: "Failed to export schedule" }, { status: 500 });
  }
}
