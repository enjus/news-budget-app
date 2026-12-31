import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { format } from "date-fns";
import type { StoryListItem } from "@/types";
import { isCreditedStatus, isNotifiableStatus } from "./visual-statuses";
import { assigneeShortName } from "@/lib/guests";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface TimeBucket {
  id: string;
  label: string;
  description: string;
  /** Default local hour (0–23) to assign when dropping into this bucket, or null for TBD */
  defaultHour: number | null;
  defaultMinute: number | null;
  /** Inclusive start, in minutes from local midnight. Absent for TBD. */
  startMinutes?: number;
  /** Inclusive end, in minutes from local midnight. Absent for TBD. */
  endMinutes?: number;
}

export const TIME_BUCKETS: TimeBucket[] = [
  {
    id: "TBD",
    label: "TBD",
    description: "No publication time set",
    defaultHour: null,
    defaultMinute: null,
  },
  {
    id: "MORNING",
    label: "4–7:30 AM",
    description: "Morning newsletter deadline",
    defaultHour: 7,
    defaultMinute: 30,
    // Starts at local midnight (not 4 AM) so midnight–4 AM pub times — rare
    // but real — silently classify here instead of falling through to TBD.
    startMinutes: 0,
    endMinutes: 7 * 60 + 30,
  },
  {
    id: "MIDDAY",
    label: "7:30 AM–Noon",
    description: "Afternoon newsletter deadline",
    defaultHour: 12,
    defaultMinute: 0,
    startMinutes: 7 * 60 + 30,
    endMinutes: 12 * 60,
  },
  {
    id: "AFTERNOON",
    label: "Noon–5 PM",
    description: "Daily edition cutoff for most stories",
    defaultHour: 17,
    defaultMinute: 0,
    startMinutes: 12 * 60,
    endMinutes: 17 * 60,
  },
  {
    id: "EVENING",
    label: "5 PM & Later",
    description: "Consider holding for the morning",
    defaultHour: 23,
    defaultMinute: 0,
    startMinutes: 17 * 60,
    endMinutes: 24 * 60,
  },
];

/** Assign a Date to a TIME_BUCKETS id.
 *  All pub times are stored as "newsroom time encoded as UTC" (07:30Z = 7:30 AM
 *  newsroom time), so we always read UTC hours/minutes here. */
export function dateToBucket(date: Date): string {
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  for (const bucket of TIME_BUCKETS) {
    if (bucket.startMinutes !== undefined && bucket.endMinutes !== undefined) {
      // Inclusive end: items exactly at a boundary (e.g. 7:30, 5:00 PM) go to the
      // earlier bucket because buckets are checked in order.
      if (minutes >= bucket.startMinutes && minutes <= bucket.endMinutes) {
        return bucket.id;
      }
    }
  }
  return "TBD";
}

/** Build the UTC ISO stamp for a bucket's default time on a given date
 *  (e.g. "2026-08-16" + "MORNING" -> "2026-08-16T07:30:00.000Z"), for
 *  assigning a plausible pub time when an item is dropped into a bucket
 *  without an exact time. Returns null for TBD or an unknown bucket id. */
export function bucketToUtcStamp(dateStr: string, bucketId: string): string | null {
  const bucket = TIME_BUCKETS.find((b) => b.id === bucketId);
  if (!bucket || bucket.defaultHour === null) return null;
  const h = String(bucket.defaultHour).padStart(2, "0");
  const m = String(bucket.defaultMinute ?? 0).padStart(2, "0");
  return `${dateStr}T${h}:${m}:00.000Z`;
}

/** Agenda ordering: dated items chronologically, with `sortOrder` breaking ties
 *  between items that share an exact pub time (the common case after a bucket
 *  drop, which stamps the bucket's default time). Dated items precede TBD ones.
 *  TBD items have no time, so `sortOrder` (manual priority) is their only key;
 *  callers rely on a stable sort to keep their fetched order for further ties. */
export function compareAgendaOrder(
  a: { onlinePubDate: Date | string | null; sortOrder: number },
  b: { onlinePubDate: Date | string | null; sortOrder: number }
): number {
  if (!a.onlinePubDate || !b.onlinePubDate) {
    if (a.onlinePubDate) return -1;
    if (b.onlinePubDate) return 1;
    return a.sortOrder - b.sortOrder;
  }
  const byTime = new Date(a.onlinePubDate).getTime() - new Date(b.onlinePubDate).getTime();
  return byTime !== 0 ? byTime : a.sortOrder - b.sortOrder;
}

/** Tie-group key for manual ordering: the exact pub time, or "TBD" when there
 *  is none. Items sharing a key are the only ones `sortOrder` can reorder. */
export function pubTimeKey(i: { onlinePubDate: Date | string | null }): string {
  return i.onlinePubDate ? new Date(i.onlinePubDate).toISOString() : "TBD";
}

/** Format a UTC-as-local ISO date as a short time string.
 *  Omits ":00" for on-the-hour times (e.g. "9 AM" not "9:00 AM"). */
export function formatTime(date: Date | string | null | undefined): string | null {
  if (!date) return null;
  const d = typeof date === "string" ? new Date(date) : date;
  const fake = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
  return fake.getMinutes() === 0
    ? fake.toLocaleTimeString([], { hour: "numeric" })
    : fake.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Format a nullable pub date for display.
 *  Pub times are stored as "newsroom time encoded as UTC", so we read UTC
 *  fields and create a synthetic local Date to let date-fns format correctly. */
export function formatPubDate(
  date: Date | string | null | undefined,
  isTBD: boolean
): string {
  if (isTBD || !date) return "TBD";
  const d = typeof date === "string" ? new Date(date) : date;
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
  const timePart = local.getMinutes() === 0
    ? local.toLocaleTimeString([], { hour: "numeric" })
    : local.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${format(local, "MMM d, yyyy")} ${timePart}`;
}

/** Format a nullable pub date for display in the compact "Online:" row used by
 *  edition/enterprise budget cards — weekday + month/day, no year, ` · ` separator.
 *  Same "newsroom time encoded as UTC" convention as formatPubDate/formatTime. */
export function formatOnlinePubShort(
  date: Date | string | null | undefined,
  isTBD: boolean
): string {
  if (isTBD || !date) return "TBD";
  const d = typeof date === "string" ? new Date(date) : date;
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
  return `${format(local, "EEE, MMM d")} · ${formatTime(date)}`;
}

/** Format a nullable print date (date only) for display. */
export function formatPrintDate(
  date: Date | string | null | undefined,
  isTBD: boolean
): string {
  if (isTBD || !date) return "TBD";
  const d = typeof date === "string" ? new Date(date) : date;
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return format(local, "MMM d, yyyy");
}

/** Today as YYYY-MM-DD in Pacific Time (America/Los_Angeles) */
export function todayString(): string {
  return pacificDateString(new Date());
}

const PACIFIC_YMD = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** A real instant's Pacific calendar date as "yyyy-MM-dd" — comparable
 *  against todayString(). */
export function pacificDateString(date: Date): string {
  const parts = PACIFIC_YMD.formatToParts(date);
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  const d = parts.find((p) => p.type === "day")!.value;
  return `${y}-${m}-${d}`;
}

const PACIFIC_YMDH = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/** The next round hour in the newsroom, as a pub-time stamp ("newsroom time
 *  encoded as UTC"): 2:20 PM Pacific -> "...T15:00:00.000Z". Late at night it
 *  rolls over to midnight tomorrow. Prefills the date when TBD is unchecked. */
export function nextRoundHourStamp(now = new Date()): string {
  const parts = PACIFIC_YMDH.formatToParts(new Date(now.getTime() + 60 * 60 * 1000));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:00:00.000Z`;
}

/** Minimal shape needed to classify/format a "content item" by its online pub
 *  date — satisfied by PersonContentItem (see /api/people/[id]/content) and
 *  anything shaped like it (draft stories/videos, StoryListItem, etc). Date is
 *  accepted because Prisma-typed items declare Date even though they arrive
 *  over JSON as ISO strings; every consumer goes through `new Date()`. */
export interface DatedContentItem {
  onlinePubDate: string | Date | null;
  onlinePubDateTBD: boolean;
  slug: string;
}

/** A dated item's online pub date as "YYYY-MM-DD", or null if TBD/unset.
 *  Pub dates are "newsroom time encoded as UTC" (see dateToBucket), so this
 *  reads UTC fields rather than converting time zones. */
export function itemDateStr(item: Pick<DatedContentItem, "onlinePubDate" | "onlinePubDateTBD">): string | null {
  if (item.onlinePubDateTBD || !item.onlinePubDate) return null;
  const d = new Date(item.onlinePubDate);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Format a dated item's online pub date for display in a content list row
 *  (e.g. "Sep 12, 2026 · 7:30 AM"), or "TBD". Same UTC-as-newsroom-time
 *  convention as itemDateStr/formatPubDate. */
export function formatItemDate(item: Pick<DatedContentItem, "onlinePubDate" | "onlinePubDateTBD">): string {
  if (item.onlinePubDateTBD || !item.onlinePubDate) return "TBD";
  const d = new Date(item.onlinePubDate);
  const fakeLocal = new Date(
    d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes()
  );
  return format(fakeLocal, "MMM d, yyyy · h:mm a");
}

/** Split a list of dated content items into TBD / Upcoming / Past buckets,
 *  each pre-sorted for display:
 *   - tbd: alphabetical by slug
 *   - upcoming: soonest-first (ascending) — what's due next belongs on top
 *   - past: most-recent-first (descending)
 *  `today` should be todayString() so classification and callers agree on
 *  the Pacific-time "today" boundary used across the budget views. */
export function classifyContentItems<T extends DatedContentItem>(
  items: T[],
  today: string
): { tbd: T[]; upcoming: T[]; past: T[] } {
  const tbd: T[] = [];
  const upcoming: T[] = [];
  const past: T[] = [];

  for (const item of items) {
    const ds = itemDateStr(item);
    if (ds === null) tbd.push(item);
    else if (ds >= today) upcoming.push(item);
    else past.push(item);
  }

  tbd.sort((a, b) => a.slug.localeCompare(b.slug));
  upcoming.sort((a, b) => new Date(a.onlinePubDate!).getTime() - new Date(b.onlinePubDate!).getTime());
  past.sort((a, b) => new Date(b.onlinePubDate!).getTime() - new Date(a.onlinePubDate!).getTime());

  return { tbd, upcoming, past };
}

/** Format a real instant (e.g. a comment's createdAt) in Pacific Time.
 *  Unlike formatPubDate, this must NOT read UTC fields — pub dates are
 *  "newsroom time encoded as UTC" but timestamps are genuine instants, so we
 *  convert properly via Intl. The year is included only when it isn't the
 *  current Pacific year. */
export function formatTimestampPacific(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    ...yearIfNotCurrent(d, todayString()),
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

/** Intl option adding the year only when `d` falls outside `today`'s Pacific year. */
function yearIfNotCurrent(d: Date, today: string) {
  return pacificDateString(d).slice(0, 4) === today.slice(0, 4)
    ? {}
    : { year: "numeric" as const };
}

/** Date-only sibling of formatTimestampPacific(): "Wed, Oct 28" (plus the
 *  year when it isn't the current Pacific year). `today` is injectable for
 *  tests. */
export function formatDatePacific(date: Date, today = todayString()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "short",
    month: "short",
    day: "numeric",
    ...yearIfNotCurrent(date, today),
  }).format(date);
}

/** Full Pacific-time timestamp with weekday and zone — for title/tooltips. */
export function formatTimestampPacificLong(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(d);
}

/** Return initials from a full name (up to 2 chars) */
export function initials(name: string): string {
  return name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

/** Render a full name for display, converting the underscore used to join a
 *  multipart surname back into a space. A multipart surname (e.g. "Van Der
 *  Berg") is stored as a single underscore-joined token ("Van_Der_Berg") so
 *  it survives a whitespace split as one word; use this anywhere a Person's
 *  raw `name` field is rendered — the underscore should never reach the
 *  screen. */
export function displayName(name: string): string {
  return name.replace(/_/g, " ");
}

/** Return the last word of a full name as the surname, with any
 *  underscore-joined multipart surname (see `displayName()`) converted back
 *  to spaces. */
export function surname(name: string): string {
  const parts = name.trim().split(/\s+/);
  return displayName(parts[parts.length - 1]);
}

/** The parts of a story that the copied budget line uses. */
export type BudgetLineCopySource = Pick<StoryListItem, "slug" | "budgetLine" | "wordCount" | "assignments" | "visuals">;

// Sentence-ending punctuation, optionally inside closing quotes or brackets: `."`, `?`, `!)`.
const ENDS_SENTENCE = /[.?!…]["'”’)\]]*$/;

/** Build a copy-paste budget line string for a story.
 *  Format: "Slug: Budget line. 1,200 words. Photos by Smith. Jones & Williams/Martinez"
 *  - Reporters listed first, joined by " & "
 *  - A one-time guest's full name is used instead of a surname
 *  - Editor surname follows "/" with no extra label
 *  - "Photos by" uses surnames of photographers assigned to PHOTO visuals
 *    that count as credits (planned or delivered — not merely requested)
 *  - Word count and photo credit omitted when absent
 *  - Parts are joined by ". ", or just a space when a part already ends a sentence */
export function formatBudgetLineCopy(story: BudgetLineCopySource): string {
  const parts: string[] = [];

  const slug = story.slug.replace(/-/g, " ");
  // Keep the typed ending, but collapse an accidental ".." (an ellipsis stays).
  const budgetLine = (story.budgetLine ?? "").trim().replace(/(^|[^.])\.\.$/, "$1.");
  parts.push(`${slug}: ${budgetLine}`.trimEnd());

  if (story.wordCount) {
    parts.push(`${story.wordCount.toLocaleString()} words`);
  }

  const visualCredits: [string, string][] = [
    ["PHOTO",   "Photos by"],
    ["GRAPHIC", "Graphic by"],
    ["MAP",     "Map by"],
  ];
  for (const [type, label] of visualCredits) {
    const names = [
      ...new Set(
        story.visuals
          .filter((v) => v.type === type && isCreditedStatus(v.status) && v.person?.name)
          .map((v) => surname(v.person!.name).toUpperCase())
      ),
    ];
    if (names.length > 0) {
      parts.push(`${label} ${names.join(" & ")}`);
    }
  }

  const reporters = story.assignments
    .filter((a) => a.role === "REPORTER")
    .map((a) => assigneeShortName(a).toUpperCase());
  const editors = story.assignments
    .filter((a) => a.role === "EDITOR")
    .map(assigneeShortName);

  if (reporters.length > 0 || editors.length > 0) {
    let peoplePart = reporters.join(" & ");
    if (editors.length > 0) {
      peoplePart = peoplePart
        ? `${peoplePart}/${editors.join(" & ")}`
        : `${editors.join(" & ")}/Editor`;
    }
    parts.push(peoplePart);
  }

  return parts.reduce((copy, part) => `${copy}${ENDS_SENTENCE.test(copy) ? " " : ". "}${part}`);
}

export const ROLE_ABBREV: Record<string, string> = {
  REPORTER:             "Rptr",
  EDITOR:               "Ed",
  PHOTOGRAPHER:         "Photo",
  VIDEOGRAPHER:         "Video",
  GRAPHIC_DESIGNER:     "Grafk",
  PUBLICATION_DESIGNER: "PubOps",
};

/** Map a Person.defaultRole to a valid assignment role (REPORTER|EDITOR|VIDEOGRAPHER|OTHER) —
 *  shared by Story and Video assignments, which use the same AssignmentRoleEnum. */
export function toAssignmentRole(defaultRole: string): string {
  if (defaultRole === "REPORTER" || defaultRole === "EDITOR" || defaultRole === "VIDEOGRAPHER") return defaultRole
  return "OTHER"
}

// ─── Story Indicators ──────────────────────────────────────────────────────────
// The two built-in indicators shown alongside admin-managed tags in the
// StoryForm picker and the Daily view's bulk-apply picker. They back real
// Story/Video boolean columns (they drive budget routing / compliance), so they
// stay hard-coded and can't be edited or deleted from /admin/tags. Every other
// indicator is a Tag row — see src/lib/tags.ts and the useTags() hook.

export interface IndicatorOption {
  value: string
  label: string
  /** Tailwind classes for the active/filled chip state */
  color: string
  /** True for indicators that only apply to Story (not Video) */
  storyOnly: boolean
}

export const BUILTIN_INDICATORS: IndicatorOption[] = [
  { value: "ENTERPRISE", label: "Enterprise", storyOnly: false,
    color: "bg-secondary text-secondary-foreground" },
  { value: "AI_CONTRIBUTED", label: "AI Contributed", storyOnly: true,
    color: "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-400" },
]

export const STORY_STATUS_LABELS: Record<string, string> = {
  DRAFT: "In the works",
  SCHEDULED: "Scheduled",
  PUBLISHED_ITERATING: "Updating",
  PUBLISHED_FINAL: "Published (Final)",
  SHELVED: "Shelved",
};

/** Statuses that by definition have an online publish time, so it can't be TBD. */
const PUB_TIME_STATUSES = ["SCHEDULED", "PUBLISHED_ITERATING", "PUBLISHED_FINAL"];

export const PUB_TIME_REQUIRED_MESSAGE = "Scheduled and published items need a publish time";

export function statusNeedsPubTime(status: unknown): boolean {
  return typeof status === "string" && PUB_TIME_STATUSES.includes(status);
}

/** Whether an update would leave a Scheduled/Updating/Published item with no
 *  online publish time, judged against the saved item so a status-only or
 *  date-only PATCH is caught too. An older item that's already in that state
 *  can still take unrelated edits; only a new status or a removed date counts. */
export function breaksPubTimeRule(
  saved: { status: string; onlinePubDate: Date | string | null; onlinePubDateTBD: boolean },
  patch: { status?: string; onlinePubDate?: string | null; onlinePubDateTBD?: boolean }
): boolean {
  const hadTime = !saved.onlinePubDateTBD && !!saved.onlinePubDate;
  const touchesDate = patch.onlinePubDate !== undefined || patch.onlinePubDateTBD !== undefined;
  // Same reading as the PATCH routes: no date in a date update means TBD.
  const hasTime = touchesDate ? !patch.onlinePubDateTBD && !!patch.onlinePubDate : hadTime;
  if (hasTime || !statusNeedsPubTime(patch.status ?? saved.status)) return false;
  return hadTime || (patch.status !== undefined && patch.status !== saved.status);
}

export const PERSON_ROLE_LABELS: Record<string, string> = {
  REPORTER: "Reporter",
  EDITOR: "Editor",
  PHOTOGRAPHER: "Photographer",
  VIDEOGRAPHER: "Videographer",
  GRAPHIC_DESIGNER: "Graphic Designer",
  PUBLICATION_DESIGNER: "Publication Designer",
  OTHER: "Other",
  // Visual credit types (Story.visuals) — shown as a "role" on person/team content lists.
  PHOTO: "Photo",
  GRAPHIC: "Graphic",
  MAP: "Map",
  VIDEO: "Video",
};

/** Collapse duplicate visual credits (same story + visual type) for one person down to one entry each.
 *  Unplaced visuals (storyId = null) have no story to credit and are dropped — left in, they
 *  would all collapse into one `null:PHOTO` entry. */
export function dedupeVisualCredits<T extends { storyId: string | null; type: string }>(visuals: T[]): T[] {
  const seen = new Map<string, T>();
  for (const v of visuals) {
    if (v.storyId === null) continue;
    const key = `${v.storyId}:${v.type}`;
    if (!seen.has(key)) seen.set(key, v);
  }
  return Array.from(seen.values());
}

/** Visual credits whose story still exists, with `story` narrowed to non-null. */
export function placedVisuals<T extends { story: object | null }>(visuals: T[]): (T & { story: NonNullable<T["story"]> })[] {
  return visuals.filter((v): v is T & { story: NonNullable<T["story"]> } => v.story !== null);
}

export const TEAM_MEMBER_ROLE_LABELS: Record<string, string> = {
  LEAD: "Team lead",
  EDITOR: "Editor",
  MEMBER: "Member",
};

/** Display order for team members: the lead first, then editors, then
 *  everyone else. Explicit because the stored strings don't sort this way —
 *  `orderBy: { role: "asc" }` would put LEAD between EDITOR and MEMBER. */
export const TEAM_MEMBER_ROLE_ORDER = ["LEAD", "EDITOR", "MEMBER"] as const;

/** Rank for sorting by team role; unknown values sort last. */
export function teamRoleRank(role: string): number {
  const i = (TEAM_MEMBER_ROLE_ORDER as readonly string[]).indexOf(role);
  return i === -1 ? TEAM_MEMBER_ROLE_ORDER.length : i;
}

/** Stable sort of team memberships by role rank — order within a role is
 *  left as the query returned it. */
export function sortByTeamRole<T extends { role: string }>(members: T[]): T[] {
  return [...members].sort((a, b) => teamRoleRank(a.role) - teamRoleRank(b.role));
}

// ─── App Role Permissions ─────────────────────────────────────────────────────

export const APP_ROLE_LABELS: Record<string, string> = {
  ADMIN: "Admin",
  LEADERSHIP: "Leadership",
  MANAGING_PRODUCER: "Managing Producer",
  SUPERVISOR: "Supervisor",
  PRODUCER: "Producer",
  VIEWER: "Viewer",
}

/** Roles with admin panel access (manage users + teams). */
const ADMIN_ROLES = ["ADMIN", "LEADERSHIP"] as const

export function hasAdminAccess(role: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(role)
}

/** Whether the role can view/edit Editions and print publication dates. */
export function canEditPrint(role: string): boolean {
  return hasAdminAccess(role)
}

const ELEVATED_ROLES = ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR"] as const
const CONTENT_CREATOR_ROLES = ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR", "PRODUCER"] as const
const TEAMS_ROLES = ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR"] as const

/** Whether the role has elevated privileges (e.g. media request actions). */
export function hasElevatedAccess(role: string): boolean {
  return (ELEVATED_ROLES as readonly string[]).includes(role)
}

/** Whether the My Teams nav item is visible for this role. */
export function canViewMyTeams(role: string): boolean {
  return (TEAMS_ROLES as readonly string[]).includes(role)
}

/** Whether the role can create or edit content (stories, videos). */
export function canCreateContent(role: string): boolean {
  return (CONTENT_CREATOR_ROLES as readonly string[]).includes(role)
}

/** Whether a person's workload page (/people/[id]) and the links to it are shown for this role. Hidden from VIEWER and PRODUCER. */
export function canViewPeople(role: string): boolean {
  return hasElevatedAccess(role)
}

/** The one notification rule: only active staff with an email are emailed.
 *  notifiableEmail() (server, src/lib/notifications.ts) and the "Notify All"
 *  button's visibility both use it, so they can't disagree. */
export function isNotifiablePerson(
  person: { email: string | null; isActive: boolean; isStaff: boolean } | null | undefined
): boolean {
  return !!person?.email && person.isActive && person.isStaff
}

export type TeamMember = { person: Parameters<typeof isNotifiablePerson>[0] }
/** A visual credit: its `status` decides whether the credit is emailed at all
 *  (see NOTIFIABLE_STATUSES). */
export type TeamVisual = TeamMember & { status: string }

/** Whether "Post and Notify All" would email anyone: an assignee or (on
 *  stories) a visual credit who passes isNotifiablePerson(), other than the
 *  poster — createComment() drops the author's own email (compared
 *  case-insensitively), so pass the viewer's email as `excludeEmail`. A visual
 *  credit also has to be in a notifiable status, the same filter the server's
 *  collectEmails() applies: a REQUESTED visual has no assignee to tell, and
 *  DECLINED/CANCELED ones are off the story. */
export function hasNotifiableTeam(
  assignments: TeamMember[],
  visuals: TeamVisual[] = [],
  excludeEmail?: string | null
): boolean {
  const exclude = excludeEmail?.toLowerCase()
  const liveVisuals = visuals.filter((v) => isNotifiableStatus(v.status))
  return [...assignments, ...liveVisuals].some(
    (x) => isNotifiablePerson(x.person) && x.person!.email!.toLowerCase() !== exclude
  )
}

/** Whether the viewer can edit a roster profile (/roster) and map pin: their
 *  own linked Person, anyone's for admins, and a contributor's (non-staff)
 *  for anyone who can create content — contributors mostly have no login,
 *  so editors keep their contact details. A staffer's profile stays
 *  self-or-admin. Viewing the roster needs only a session. */
export function canEditRosterProfile(
  role: string,
  viewerPersonId: string | null | undefined,
  personId: string,
  targetIsStaff: boolean
): boolean {
  return (
    (!!viewerPersonId && viewerPersonId === personId) ||
    hasAdminAccess(role) ||
    (!targetIsStaff && canCreateContent(role))
  )
}

// ─── Staffing schedule (Phase 1) ───────────────────────────────────────────

/** Roster membership predicate for scheduling features — staff AND active.
 *  Freelancers (isActive but not isStaff) are excluded from the roster but
 *  remain assignable via PersonPicker/PersonSelect, which filter on isActive
 *  only — unaffected by isStaff. */
export const ROSTER_WHERE = { isStaff: true, isActive: true } as const

/** Roles that can manage the roster (isStaff, WorkSchedule, the newsroom
 *  calendar). Same role set as hasAdminAccess — a semantic alias, same
 *  precedent as canEditPrint. */
export function canManageRoster(role: string): boolean {
  return hasAdminAccess(role)
}

export interface WeekdayOption {
  value: number // 0 = Sunday … 6 = Saturday
  label: string
  abbrev: string
}

export const WEEKDAY_OPTIONS: WeekdayOption[] = [
  { value: 0, label: "Sunday", abbrev: "Su" },
  { value: 1, label: "Monday", abbrev: "Mo" },
  { value: 2, label: "Tuesday", abbrev: "Tu" },
  { value: 3, label: "Wednesday", abbrev: "We" },
  { value: 4, label: "Thursday", abbrev: "Th" },
  { value: 5, label: "Friday", abbrev: "Fr" },
  { value: 6, label: "Saturday", abbrev: "Sa" },
]

export const WORK_SCHEDULE_SEGMENT_LABELS: Record<string, string> = {
  FULL_DAY: "Working",
  OFF: "Off",
}

/** Resolve a person's full 7-day standing pattern for the editor: Mon–Fri
 *  default + any override rows. Shared by the editor UI and the write-back
 *  diff so "show all 7, persist only what differs" lives in one place. */
export function resolveWeekPattern(
  overrides: { weekday: number; segment: string }[]
): { weekday: number; segment: string }[] {
  return WEEKDAY_OPTIONS.map(({ value: weekday }) => {
    const override = overrides.find((o) => o.weekday === weekday)
    if (override) return { weekday, segment: override.segment }
    const defaultWorking = weekday >= 1 && weekday <= 5
    return { weekday, segment: defaultWorking ? "FULL_DAY" : "OFF" }
  })
}

/** Diff a resolved 7-day pattern back to only the rows differing from the
 *  Mon–Fri default, for PATCH payloads to /api/people/[id]/work-schedule. */
export function diffFromDefaultWeek(
  resolved: { weekday: number; segment: string }[]
): { weekday: number; segment: string }[] {
  return resolved.filter(({ weekday, segment }) => {
    const defaultWorking = weekday >= 1 && weekday <= 5
    const defaultSegment = defaultWorking ? "FULL_DAY" : "OFF"
    return segment !== defaultSegment
  })
}

// ─── Staffing schedule (Phase 2) ───────────────────────────────────────────

export const CALENDAR_MARKER_KIND_LABELS: Record<string, string> = {
  HOLIDAY: "Holiday",
  // Stored kind stays BLACKOUT; time off is still possible in one, just
  // subject to extra scrutiny, so it's shown as "PTO restricted".
  BLACKOUT: "PTO restricted",
  NOTE: "Note",
}

export const AVAILABILITY_STATUS_LABELS: Record<string, string> = {
  OUT: "Out",
  WORKING: "Working",
  UNAVAILABLE: "Unavailable",
}

export const AVAILABILITY_SEGMENT_LABELS: Record<string, string> = {
  FULL_DAY: "Full day",
  MORNING: "Morning",
  AFTERNOON: "Afternoon / evening",
}

const SCHEDULE_EDITOR_ROLES = ["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR", "PRODUCER"] as const

/** Can create/edit availability and shift assignments for anyone on the
 *  roster — everyone except VIEWER. Deliberately not self-only: this
 *  replaces a spreadsheet with equally-open edit rights (issue #19 §7),
 *  not a locked-down permission model. See canManageRoster() above for the
 *  narrower, admin-only calendar/roster surface. */
export function canEditSchedule(role: string): boolean {
  return (SCHEDULE_EDITOR_ROLES as readonly string[]).includes(role)
}

/** "YYYY-MM-DD" → date-only Date at T00:00:00.000Z. Inverse of toDateString(). */
export function dateOnly(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`)
}

/** Date-only Date → "YYYY-MM-DD", reading UTC fields — never local-time
 *  methods (date.toLocaleDateString(), date-fns's format()), which would
 *  shift the day for a browser clock set west of UTC. */
export function toDateString(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

// ─── Staffing schedule (Phase 3) ───────────────────────────────────────────

/** A CalendarMarker's startDate/endDate arrive over the wire (SWR/fetch JSON)
 *  as a full ISO datetime string, not a Date — this is the "YYYY-MM-DD" read
 *  for that case. Prefer toDateString() when you already hold a Date. */
export function isoDateOnly(iso: string): string {
  return toDateString(new Date(iso))
}

// ─── Staffing schedule (Phase 4) ───────────────────────────────────────────

export const SHIFT_ROLE_LABELS: Record<string, string> = {
  EDITOR: "Editor",
  GA_REPORTER: "GA Reporter",
  SOCIAL_VIDEO_PRODUCER: "Social/Video Producer",
  VISUAL_JOURNALIST: "Visual Journalist",
}

export const SHIFT_ROLES = Object.keys(SHIFT_ROLE_LABELS)

/** "YYYY-MM-DD" + a (possibly negative) day offset -> "YYYY-MM-DD". */
export function addDays(dateStr: string, days: number): string {
  return toDateString(new Date(dateOnly(dateStr).getTime() + days * 24 * 60 * 60 * 1000))
}

/** The Monday (UTC) on or before the given date-only string, for snapping a
 *  week-nav view (e.g. /schedule/teams) to its Monday–Sunday boundary. */
export function mondayOf(dateStr: string): string {
  const d = dateOnly(dateStr)
  const weekday = d.getUTCDay() // 0 = Sunday … 6 = Saturday
  const diff = weekday === 0 ? -6 : 1 - weekday
  return toDateString(new Date(d.getTime() + diff * 24 * 60 * 60 * 1000))
}

const WEEKDAY_ABBREV_SUN_FIRST = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** 3-letter weekday label for a date-only string, computed from the date
 *  itself via getUTCDay() rather than a caller's assumed position in some
 *  week array — safe regardless of whether that week starts on Monday or
 *  Sunday, or is a partial (month-boundary) week. The one implementation
 *  shared by WeekEditor and the team schedule grid, replacing two
 *  independent, differently-ordered WEEKDAY_LABELS arrays. */
export function weekdayAbbrev(dateStr: string): string {
  return WEEKDAY_ABBREV_SUN_FIRST[dateOnly(dateStr).getUTCDay()]
}

/** Full weekday name ("Saturday") for a date-only string, via getUTCDay()
 *  against the same WEEKDAY_OPTIONS used by the work-schedule editor —
 *  replaces the identical `date.toLocaleDateString("en-US", { weekday:
 *  "long", timeZone: "UTC" })` Intl call duplicated in
 *  /api/schedule/day and /api/schedule/shifts for the shift-conflict
 *  sentence (describeShiftConflict()'s weekdayLabel argument). */
export function weekdayName(dateStr: string): string {
  return WEEKDAY_OPTIONS[dateOnly(dateStr).getUTCDay()].label
}

/** "YYYY-MM-DD" -> "M/D", no leading zeros — a compact date label (e.g. next
 *  to a weekday abbreviation on the team schedule grid) where the zero-padded
 *  "09-03" reads oddly. Not for anything that needs to sort or round-trip;
 *  use toDateString()/dateOnly() for that. */
export function shortDate(dateStr: string): string {
  const [, month, day] = dateStr.split("-")
  return `${Number(month)}/${Number(day)}`
}
const SLUG_MAX = 40

/** Derive a placeholder slug for a filed pitch from its raw tip text.
 *  Deliberately unreadable — the pool never renders it (pitchText is what's
 *  shown); it exists only to satisfy Story.slug's required, [A-Z0-9 ]-only
 *  column until send-to-budget rewrites it with a real one. */
export function deriveSlug(text: string, now = new Date()): string {
  const cleaned = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // drop combining marks (accents)
    .toUpperCase()
    .replace(/['’]/g, "")            // COUNCIL'S -> COUNCILS, not COUNCIL S
    .replace(/[^A-Z0-9]+/g, " ")     // everything else -> space
    .trim()

  if (!cleaned) return `PITCH ${format(now, "yyyyMMdd")}` // no hyphens — must pass the slug regex
  if (cleaned.length <= SLUG_MAX) return cleaned

  const cut = cleaned.slice(0, SLUG_MAX + 1)
  const lastSpace = cut.lastIndexOf(" ")
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cleaned.slice(0, SLUG_MAX)).trim()
}
