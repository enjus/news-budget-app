import type { Story, Person, StoryAssignment, Visual, Video, VideoAssignment, Team, TeamMember, StoryTag, Prisma } from "@prisma/client";
import type { ROSTER_LIST_SELECT, ROSTER_PROFILE_SELECT } from "@/lib/roster-query";
import type { SourceDetailPayload } from "@/lib/sources-server";

export type { Story, Person, StoryAssignment, Visual, Video, VideoAssignment, Team, TeamMember, StoryTag };

// ─── Story types ─────────────────────────────────────────────────────────────

// Full relations — used by detail pages (story/[id], edit forms, etc.)
export type StoryWithRelations = Prisma.StoryGetPayload<{
  include: {
    assignments: { include: { person: true } };
    visuals: { include: { person: true } };
    videos: true;
    tags: true;
    comments: {
      include: {
        author: { select: { id: true; name: true; email: true } };
        mentions: { include: { person: { select: { id: true; name: true } } } };
      };
    };
    createdByUser: { select: { id: true; name: true } };
  };
}>;

// What /api/stories (list) returns: full relations minus comments, which list
// views never render and which would mean shipping every comment body. Keep in
// sync with storyInclude in src/app/api/stories/route.ts.
export type StoryListRelations = Prisma.StoryGetPayload<{
  include: {
    assignments: { include: { person: true } };
    visuals: { include: { person: true } };
    videos: true;
    tags: true;
  };
}>;

// Lightweight shape for budget list views (cards).
// Omits visuals.person (cards only need visual.type for photo/graphic count).
// Includes a minimal videos relation so cards can display a video count.
export type StoryListItem = Prisma.StoryGetPayload<{
  include: {
    assignments: { include: { person: true } };
    visuals: { select: { id: true; type: true; status: true; person: { select: { name: true } } } };
    videos: { select: { id: true } };
    tags: true;
    _count: { select: { comments: true } };
  };
}>;

// Alias kept for any consumers that referenced EnterpriseStoryItem directly.
export type EnterpriseStoryItem = StoryListItem;

// ─── Pitch types ─────────────────────────────────────────────────────────────

// What /api/budget/pitches returns: an explicit select (not include), deliberately
// excluding notes and budgetLine — contact details have no business in every
// browser's memory for every open pitch. Keep in sync with the select in
// src/app/api/budget/pitches/route.ts.
/** A pool row. `hasNotes` is computed server-side; the notes themselves are
 *  never sent to the pool list (see /api/budget/pitches). */
export type PitchListItem = Prisma.StoryGetPayload<{
  select: {
    id: true;
    pitchText: true;
    expiresAt: true;
    pitchedAt: true;
    updatedAt: true;
    createdByUser: { select: { id: true; name: true } };
    assignments: { include: { person: { select: { id: true; name: true } } } };
  };
}> & { hasNotes: boolean };

// ─── Video types ─────────────────────────────────────────────────────────────

export type VideoWithRelations = Prisma.VideoGetPayload<{
  include: {
    assignments: { include: { person: true } };
    story: { select: { id: true; slug: true; budgetLine: true } };
    _count: { select: { comments: true } };
  };
}>;

// Videos carry comments only on the detail page; list views get just the count.
export type VideoWithComments = Prisma.VideoGetPayload<{
  include: {
    assignments: { include: { person: true } };
    story: { select: { id: true; slug: true; budgetLine: true } };
    _count: { select: { comments: true } };
    comments: {
      include: {
        author: { select: { id: true; name: true; email: true } };
        mentions: { include: { person: { select: { id: true; name: true } } } };
      };
    };
    createdByUser: { select: { id: true; name: true } };
  };
}>;

export type CommentWithAuthor = Prisma.CommentGetPayload<{
  include: {
    author: { select: { id: true; name: true; email: true } };
    mentions: { include: { person: { select: { id: true; name: true } } } };
  };
}>;

// ─── Person types ─────────────────────────────────────────────────────────────

export type PersonWithCounts = Prisma.PersonGetPayload<{
  include: {
    _count: { select: { assignments: true; videoAssignments: true } };
    user: { select: { id: true } };
  };
}>;

/** A row on /roster (GET /api/roster) — public profile fields only. */
export type RosterListItem = Prisma.PersonGetPayload<{ select: typeof ROSTER_LIST_SELECT }>;

/** One profile on /roster/[id] (GET /api/roster/[id]), including personal contact details. */
export type RosterProfile = Prisma.PersonGetPayload<{ select: typeof ROSTER_PROFILE_SELECT }>;

export interface RosterStatus {
  reviewDue: boolean;
  mapResetPending: boolean;
}

/** One dot on /roster/map (GET /api/roster/map), flattened from ROSTER_MAP_SELECT:
 *  a roster row plus its pin. */
export interface RosterMapPin extends RosterListItem {
  latitude: number;
  longitude: number;
}

export type AssignmentWithPerson = Prisma.StoryAssignmentGetPayload<{
  include: { person: true };
}>;

export type VideoAssignmentWithPerson = Prisma.VideoAssignmentGetPayload<{
  include: { person: true };
}>;

export type VisualWithPerson = Prisma.VisualGetPayload<{
  include: { person: true };
}>;

// ─── Budget view types ────────────────────────────────────────────────────────

export type ContentItem =
  | { type: "story"; item: StoryListItem }
  | { type: "video"; item: VideoWithRelations };

export type DailyBudgetSlot = {
  slot: string; // TIME_BUCKETS id
  stories: StoryListItem[];
  videos: VideoWithRelations[];
};

export type EnterpriseDateGroup = {
  date: string; // YYYY-MM-DD or "TBD"
  stories: EnterpriseStoryItem[];
  videos: VideoWithRelations[];
};

export type EditionDateGroup = {
  date: string; // YYYY-MM-DD or "TBD"
  stories: StoryListItem[];
};

// ─── Team types ──────────────────────────────────────────────────────────────

export type TeamWithMembers = Prisma.TeamGetPayload<{
  include: {
    members: { include: { person: true } };
  };
}>;

export type TeamListItem = Prisma.TeamGetPayload<{
  include: {
    _count: { select: { members: true } };
  };
}>;

// ─── Visual requests ──────────────────────────────────────────────────────────

/** GET /api/visuals/[id]: one request in full, for /requests/[id]. Dates arrive as JSON strings. */
export interface VisualRequestDetail {
  id: string;
  storyId: string | null;
  type: string;
  status: string;
  priority: string;
  description: string | null;
  /** Newsroom time encoded as UTC, like pub dates. */
  eventDateTime: string | null;
  location: string | null;
  /** Newsroom time encoded as UTC, like pub dates. */
  deadline: string | null;
  notes: string | null;
  /** Read both through visualLinks(): `links`, falling back to the legacy `dataUrl`. */
  links: string[];
  dataUrl: string | null;
  declineReason: string | null;
  /** The desk's note for the photographer and reporter; separate from the requester's `notes`. */
  deskNote: string | null;
  personId: string | null;
  requestedById: string | null;
  editorId: string | null;
  /** Genuine instants. */
  createdAt: string;
  updatedAt: string;
  person: { id: string; name: string; isActive: boolean } | null;
  requestedBy: { id: string; name: string } | null;
  editor: { id: string; name: string; isActive: boolean } | null;
  story: {
    id: string;
    slug: string;
    budgetLine: string;
    onlinePubDate: string | null;
    onlinePubDateTBD: boolean;
    status: string;
  } | null;
}

/** One row of GET /api/visuals (the /requests dashboard). No notes or links: those load on the request page. */
export interface VisualRequestListItem {
  id: string;
  type: string;
  status: string;
  priority: string;
  description: string | null;
  /** Newsroom time encoded as UTC, like pub dates. */
  eventDateTime: string | null;
  location: string | null;
  /** Newsroom time encoded as UTC, like pub dates. */
  deadline: string | null;
  declineReason: string | null;
  createdAt: string;
  updatedAt: string;
  person: { id: string; name: string } | null;
  requestedBy: { id: string; name: string } | null;
  editor: { id: string; name: string } | null;
  story: { id: string; slug: string; budgetLine: string } | null;
}

export interface VisualRequestList {
  requests: VisualRequestListItem[];
  /** True when more rows matched than GET /api/visuals returns (REQUEST_LIST_CAP). */
  truncated: boolean;
}

// ─── Sources (issue #134) ──────────────────────────────────────────────────

/** GET /api/source-groups: flat; the client builds the tree. */
export interface SourceGroupItem {
  id: string;
  name: string;
  parentId: string | null;
  description: string | null;
  archivedAt: string | null;
  /** Live sources directly in the group. */
  memberCount: number;
  /** Distinct live sources in the group or below it. */
  totalCount: number;
}

export interface SourceMembershipView {
  groupId: string;
  role: string | null;
  path: string;
}

/** A card on /sources (GET /api/sources). */
export interface SourceListItem {
  id: string;
  name: string;
  title: string | null;
  doNotContact: boolean;
  archivedAt: string | null;
  updatedAt: string;
  updatedByName: string | null;
  lastContactAt: string | null;
  lastContactByName: string | null;
  groups: SourceMembershipView[];
}

export interface SourceListPage {
  sources: SourceListItem[];
  hasMore: boolean;
}

/** GET /api/sources/[id]: the source page, contact log included. */
export type SourceDetail = SourceDetailPayload;

/** GET /api/sources/[id]/history, newest first. */
export interface SourceRevisionView {
  id: string;
  kind: string;
  editorName: string;
  createdAt: string;
  note: string | null;
  changes: { field: string; before: string | null; after: string | null }[];
}
