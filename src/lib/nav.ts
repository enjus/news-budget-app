import type { Metadata } from "next"
import { hasAdminAccess, canViewMyTeams, canCreateContent } from "@/lib/utils"
import { SOURCES_ENABLED, VISUAL_REQUESTS_ENABLED } from "@/lib/features"

// Single source of truth for the two-level nav: TopNav renders the sections,
// SectionTabNav renders the active section's tabs, and the mobile menu
// renders both. Budget is one tool among several (Schedule, Pitches), so
// its old top-level links (Daily, Enterprise, …) live here as tabs.

export type NavSectionId = "budget" | "pitches" | "sources" | "requests" | "schedule" | "admin"

export interface NavContext {
  appRole: string
  personId: string | null | undefined
  /** Team tab label — the team's name when the viewer is on exactly one. */
  teamsLabel: string
}

export interface NavTab {
  label: string
  href: string
  /** Path prefixes that mark this tab active. */
  match: string[]
}

export interface NavSection {
  id: NavSectionId
  label: string
  href: string
  /** Whether the section appears in the top bar/menu. Its sub-nav still renders on its routes either way. */
  enabled: boolean
  /** False for sections reached only from the menus (Admin), never as a top-bar link. */
  inTopBar: boolean
  tabs: NavTab[]
}

interface SectionDef extends Omit<NavSection, "tabs" | "enabled"> {
  match: string[]
  enabled: boolean | ((ctx: NavContext) => boolean)
  /** Returns only the tabs this viewer should see. */
  tabs: (ctx: NavContext) => NavTab[]
}

// Listed in top-bar display order. Order doesn't affect matching:
// sectionForPath() picks the most specific (longest) matching prefix, so
// /budget/pitches belongs to Pitches even though Budget also claims /budget.
const SECTIONS: SectionDef[] = [
  {
    id: "budget",
    label: "Budget",
    // /budget honors the user's defaultView preference (src/app/(budget)/budget/page.tsx).
    href: "/budget",
    match: ["/budget", "/teams", "/me", "/people", "/stories", "/videos", "/tags"],
    enabled: true,
    inTopBar: true,
    tabs: (ctx) => [
      // /budget/daily redirects server-side to today, so a tab left open
      // past midnight still lands on the current date.
      { label: "Daily", href: "/budget/daily", match: ["/budget/daily"] },
      { label: "Enterprise", href: "/budget/enterprise", match: ["/budget/enterprise"] },
      ...(hasAdminAccess(ctx.appRole)
        ? [{ label: "Editions", href: "/budget/edition", match: ["/budget/edition"] }]
        : []),
      { label: "Shelved", href: "/budget/shelved", match: ["/budget/shelved"] },
      ...(canViewMyTeams(ctx.appRole)
        ? [{ label: ctx.teamsLabel, href: "/teams", match: ["/teams"] }]
        : []),
      ...(canCreateContent(ctx.appRole) || ctx.personId
        ? [{ label: "Me", href: "/me", match: ["/me"] }]
        : []),
    ],
  },
  {
    id: "pitches",
    label: "Pitches",
    href: "/budget/pitches",
    match: ["/budget/pitches"],
    enabled: true,
    inTopBar: true,
    tabs: () => [],
  },
  {
    // The shared newsroom contact book (issue #134). Every signed-in user can
    // read it, so the item shows for everyone once the flag is on. No tabs:
    // /sources/groups and /sources/import are linked from the list's header.
    id: "sources",
    label: "Sources",
    href: "/sources",
    match: ["/sources"],
    enabled: () => SOURCES_ENABLED,
    inTopBar: true,
    tabs: () => [],
  },
  {
    // The visuals desk's queue (issue #23, slice 3). Shown to content creators
    // (the desk, and the people who file requests) once the flag is on. Read
    // access is universal, so a VIEWER can still open /requests by URL; the
    // same soft model as Teams. No tabs: the dashboard's filters do that job.
    id: "requests",
    label: "Requests",
    href: "/requests",
    match: ["/requests"],
    enabled: (ctx) => VISUAL_REQUESTS_ENABLED && canCreateContent(ctx.appRole),
    inTopBar: true,
    tabs: () => [],
  },
  {
    id: "schedule",
    label: "Schedule",
    href: "/schedule/today",
    match: ["/schedule"],
    enabled: true,
    inTopBar: true,
    tabs: () => [
      { label: "Today", href: "/schedule/today", match: ["/schedule/today"] },
      { label: "Me", href: "/schedule/me", match: ["/schedule/me"] },
      { label: "Teams", href: "/schedule/teams", match: ["/schedule/teams"] },
      { label: "Shifts", href: "/schedule/shifts", match: ["/schedule/shifts"] },
    ],
  },
  {
    // Reached from the user menu (desktop) or its own group in the mobile
    // menu; the tabs give admin pages a sub-nav. Access is enforced by
    // src/app/admin/layout.tsx, not here.
    id: "admin",
    label: "Admin",
    href: "/admin/users",
    match: ["/admin"],
    enabled: (ctx) => hasAdminAccess(ctx.appRole),
    inTopBar: false,
    tabs: () => [
      { label: "Users", href: "/admin/users", match: ["/admin/users"] },
      { label: "People", href: "/admin/people", match: ["/admin/people"] },
      { label: "Teams", href: "/admin/teams", match: ["/admin/teams"] },
      { label: "Tags", href: "/admin/tags", match: ["/admin/tags"] },
      { label: "Calendar", href: "/admin/calendar", match: ["/admin/calendar"] },
      // Desk routing for visual requests. Shown whether or not the flag is on,
      // so routing can be set up before go-live.
      { label: "Visual requests", href: "/admin/visual-requests", match: ["/admin/visual-requests"] },
    ],
  },
]

export function matchesPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

/** Every section in display order, with tabs filtered for the viewer. */
export function navSections(ctx: NavContext): NavSection[] {
  return SECTIONS.map((def) => ({
    id: def.id,
    label: def.label,
    href: def.href,
    enabled: typeof def.enabled === "function" ? def.enabled(ctx) : def.enabled,
    inTopBar: def.inTopBar,
    tabs: def.tabs(ctx),
  }))
}

/** The section owning `pathname` (longest matching prefix wins), whether or not it's enabled — or null (settings, login…). */
export function sectionForPath(pathname: string): NavSectionId | null {
  let best: { id: NavSectionId; length: number } | null = null
  for (const section of SECTIONS) {
    for (const prefix of section.match) {
      if (matchesPath(pathname, prefix) && (!best || prefix.length > best.length)) {
        best = { id: section.id, length: prefix.length }
      }
    }
  }
  return best?.id ?? null
}

/**
 * Browser-tab title for a section's routes ("Newsroom | Budget"). Exported as
 * `metadata` from a layout covering each of the section's `match` prefixes
 * (Budget's are all under the src/app/(budget) route group), so the title
 * follows the same path→section mapping as the nav; nav.test.ts checks every
 * prefix has one. Absolute rather
 * than a root title template, so nested sections (/budget/pitches inside
 * /budget) don't depend on template inheritance.
 */
export function sectionMetadata(id: NavSectionId): Metadata {
  const section = SECTIONS.find((s) => s.id === id)!
  return { title: { absolute: `Newsroom | ${section.label}` } }
}

/** Each section's `match` prefixes — for nav.test.ts's layout check. */
export function sectionMatchPrefixes(): { id: NavSectionId; prefixes: string[] }[] {
  return SECTIONS.map((s) => ({ id: s.id, prefixes: s.match }))
}

export function isTabActive(pathname: string, tab: NavTab): boolean {
  return tab.match.some((p) => matchesPath(pathname, p))
}

export interface ExternalNavLink {
  label: string
  href: string
}

/**
 * Links out to tools that live outside this app (different origin path,
 * no routing/active-state here). Rendered in top-bar display order after
 * the sections, both desktop and mobile.
 */
export const EXTERNAL_NAV_LINKS: ExternalNavLink[] = [
  { label: "BookStack", href: "/bookstack" },
]
