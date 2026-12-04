"use client"

import Link from "next/link"
import { useSession } from "next-auth/react"
import { ArrowRight } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { FilePitchDialog } from "@/components/budget/FilePitchDialog"
import { usePitches } from "@/lib/hooks/usePitches"
import { useShifts, type ShiftDay } from "@/lib/hooks/useShifts"
import { scheduleToday } from "@/lib/schedule"
import { canCreateContent, displayName } from "@/lib/utils"
import {
  RAIL_LIMIT,
  SHIFT_RAIL_ROLES,
  SHIFT_ROLE_SHORT_LABELS,
  filedAgo,
  fullShiftDate,
  moreUnclaimedLabel,
  pitchExpiryWarning,
  shiftRailWindow,
  unclaimedPitches,
} from "./rail"

/** The homepage's right rail (issue #92): unclaimed pitches and the next few
 *  shift days. Read-only apart from filing a pitch. Each module loads and fails
 *  on its own, independently of the links. Sits after the links in the DOM, so
 *  it wraps below them on narrow screens with tab order intact. */
export function HomepageRail() {
  return (
    <aside aria-label="Pitches and shifts" className="min-w-0 space-y-4 [flex:1_1_280px]">
      <UnclaimedPitchesModule />
      <UpcomingShiftsModule />
    </aside>
  )
}

function RailCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-card">
      <h2 className="border-b px-3.5 py-2.5 text-xs font-semibold tracking-wider uppercase">{title}</h2>
      {children}
    </section>
  )
}

function RailSkeleton() {
  return (
    <div className="space-y-3 p-3.5">
      {Array.from({ length: RAIL_LIMIT }).map((_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  )
}

function RailLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground hover:underline">
      {children}
      <ArrowRight className="size-3.5" aria-hidden="true" />
    </Link>
  )
}

function UnclaimedPitchesModule() {
  const { data: session } = useSession()
  const { pitches, hasData, isLoading, error, mutate } = usePitches()
  const { shown, more } = unclaimedPitches(pitches)
  const now = new Date()
  const canFile = !!session && canCreateContent(session.user.appRole)

  return (
    <RailCard title="Unclaimed pitches">
      {isLoading && !hasData ? (
        <RailSkeleton />
      ) : error && !hasData ? (
        <p className="p-3.5 text-sm text-muted-foreground">Pitches couldn&apos;t be loaded.</p>
      ) : shown.length === 0 ? (
        <p className="p-3.5 text-sm text-muted-foreground">No unclaimed pitches.</p>
      ) : (
        <ul className="divide-y">
          {shown.map((p) => {
            const warning = pitchExpiryWarning(p.expiresAt, now)
            return (
              <li key={p.id}>
                <Link href={`/stories/${p.id}`} className="block px-3.5 py-2.5 transition-colors hover:bg-accent">
                  <p className="line-clamp-2 text-sm">{p.pitchText}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {p.pitchedAt && <span>{filedAgo(p.pitchedAt, now)}</span>}
                    {warning && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                        {warning}
                      </span>
                    )}
                  </div>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5">
        {canFile && <FilePitchDialog triggerVariant="outline" onFiled={() => mutate()} />}
        {/* Once loaded, the link says how many more are waiting when the rail can't show them all. */}
        <RailLink href="/budget/pitches">{hasData && more > 0 ? moreUnclaimedLabel(more) : "All pitches"}</RailLink>
      </div>
    </RailCard>
  )
}

function UpcomingShiftsModule() {
  const { data: session } = useSession()
  const { start, end } = shiftRailWindow(scheduleToday())
  const { days, hasData, isLoading, error } = useShifts(start, end)
  const myPersonId = session?.user?.personId ?? null

  return (
    <RailCard title="Upcoming shifts">
      {isLoading && !hasData ? (
        <RailSkeleton />
      ) : error && !hasData ? (
        <p className="p-3.5 text-sm text-muted-foreground">Shifts couldn&apos;t be loaded.</p>
      ) : days.length === 0 ? (
        <p className="p-3.5 text-sm text-muted-foreground">No shift days in the next two weeks.</p>
      ) : (
        <ul className="divide-y">
          {days.slice(0, RAIL_LIMIT).map((day) => (
            <ShiftDayRow key={day.date} day={day} myPersonId={myPersonId} />
          ))}
        </ul>
      )}
      <div className="border-t px-3.5 py-2.5">
        <RailLink href="/schedule/shifts">Full schedule</RailLink>
      </div>
    </RailCard>
  )
}

function ShiftDayRow({ day, myPersonId }: { day: ShiftDay; myPersonId: string | null }) {
  const [weekday, dayOfMonth] = shiftDateBlock(day.date)
  return (
    <li className="flex gap-3 px-3.5 py-2.5">
      <div className="flex w-10 shrink-0 flex-col items-center self-start rounded-md border py-1 leading-tight" aria-hidden="true">
        <span className="text-[10px] font-semibold text-muted-foreground uppercase">{weekday}</span>
        <span className="text-base font-semibold tabular-nums">{dayOfMonth}</span>
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium">{fullShiftDate(day.date)}</span>
          {day.holiday && (
            <Badge variant="secondary" title={day.holiday.label}>
              {day.holiday.label}
            </Badge>
          )}
          {day.adHoc && (
            <Badge variant="outline" title="Added directly — not a standing weekend or holiday">
              Added
            </Badge>
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
          {SHIFT_RAIL_ROLES.map((role) => {
            const people = day.roles[role] ?? []
            return (
              <div key={role} className="contents">
                <dt className="text-muted-foreground">{SHIFT_ROLE_SHORT_LABELS[role]}</dt>
                <dd className="min-w-0">
                  {people.length === 0 ? (
                    <span className="text-amber-700 italic dark:text-amber-400">Unfilled</span>
                  ) : (
                    people.map((a, i) => (
                      <span key={a.id}>
                        {i > 0 && ", "}
                        {a.personId === myPersonId ? (
                          <strong className="font-semibold">
                            {displayName(a.name)}
                            <span className="sr-only"> (you)</span>
                          </strong>
                        ) : (
                          displayName(a.name)
                        )}
                      </span>
                    ))
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
      </div>
    </li>
  )
}

/** ["SAT", "2"] for the date block beside each shift day. */
function shiftDateBlock(date: string): [string, string] {
  const d = new Date(`${date}T00:00:00Z`)
  return [d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }), String(d.getUTCDate())]
}
