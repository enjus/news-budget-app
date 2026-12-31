import { z } from "zod";
import { isBeforeScheduleStart, SCHEDULE_START_LABEL } from "@/lib/schedule";
import { TAG_COLOR_KEYS, TAG_ICON_KEYS, TAG_KEY_PATTERN, RESERVED_TAG_KEYS, labelToTagKey } from "@/lib/tags";
import { PUB_TIME_REQUIRED_MESSAGE, statusNeedsPubTime } from "@/lib/utils";
import { normalizeHandle, normalizePhone, SOCIAL_PLATFORM_LABELS, type SocialPlatform } from "@/lib/roster";
import { ROSTER_LANGUAGE_CODES } from "@/lib/languages";
import {
  DESK_NOTE_MAX,
  VIDEO_CREDIT_MAX,
  VIDEO_DESCRIPTION_MAX,
  VIDEO_HEADLINE_MAX,
  VISUAL_STATUSES,
  parseDataUrl,
  parseVisualLinks,
  videoEditProblems,
} from "@/lib/visual-requests";
import { GUEST_NAME_MAX, normalizeGuestName } from "@/lib/guests";

// ─── Shared length limits ──────────────────────────────────────────────────────
// Story/video notes double as a pitch's "Source material & contact" field, where
// a whole forwarded email gets pasted, so the cap is generous. It's applied to
// all three schemas alike: a pitch keeps its notes when sent to budget, and the
// story PATCH must accept what the pitch was filed with.
export const NOTES_MAX = 50_000;
// The pitch itself is the short, scannable summary shown in the pool list,
// search results and email subjects — and it's write-once.
export const PITCH_TEXT_MAX = 500;

// ─── Slug ──────────────────────────────────────────────────────────────────────
// Uppercase letters, numbers, spaces, and a fixed punctuation allowlist.
// No slash — slug values are never used as URL path segments (routing uses id),
// but keeping it out avoids confusion with path-like strings.
const SLUG_PATTERN = /^[A-Z0-9 '".,:&?!()$%-]+$/;
const SLUG_MESSAGE =
  "Slug must be uppercase letters, numbers, spaces, and punctuation (- ' \" . , : & ? ! ( ) $ %) only";

// ─── Enum-like string literals (validated here; stored as String in SQLite) ──

export const PersonRoleEnum = z.enum([
  "REPORTER",
  "EDITOR",
  "PHOTOGRAPHER",
  "VIDEOGRAPHER",
  "GRAPHIC_DESIGNER",
  "PUBLICATION_DESIGNER",
  "OTHER",
]);

export const AssignmentRoleEnum = z.enum(["REPORTER", "EDITOR", "VIDEOGRAPHER", "OTHER"]);

export const VisualTypeEnum = z.enum(["PHOTO", "GRAPHIC", "MAP", "VIDEO"]);

export const StoryStatusEnum = z.enum([
  "DRAFT",
  "SCHEDULED",
  "PUBLISHED_ITERATING",
  "PUBLISHED_FINAL",
  "SHELVED",
]);


// Empty string → null before URL validation so blank inputs don't error
const optionalUrl = z.preprocess(
  (v) => (v === "" ? null : v),
  z.string().url("Must be a valid URL").nullable().optional()
);

// Optional free-text/URL/date fields: a blank or whitespace-only string from a
// cleared form input is stored as null rather than "". Shared by the roster
// profile and newsroom-links schemas below.
const blankToNull = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), schema.nullable().optional());

const optionalText = (max: number) => blankToNull(z.string().trim().max(max));

// ─── Person ───────────────────────────────────────────────────────────────────

// Blank string (from a form) becomes null, not undefined, so clearing an
// existing email on PATCH actually clears it instead of being dropped as
// "field not present" by JSON.stringify.
// Trimmed first, so a pasted address with stray spaces validates the same on
// edit as on create (createStaffSchema trims too).
const personEmail = z.preprocess(
  (val) => (typeof val === "string" ? (val.trim() === "" ? null : val.trim()) : val),
  z.string().email("Invalid email address").nullable().optional()
);

const personName = z.string().min(1, "Name is required").max(100);

// Two kinds of Person, created by different people (see POST /api/people).
// Both can have a work email (Person.email), shown on the roster beside the
// work phone:
//  - staff: admin-only; the work email is required — it's their company
//    address and where notifications go.
//  - contributor: any content creator; the work email is optional and is
//    their own professional address, never a company one. It is never
//    notified: notifiableEmail() requires isStaff, server-side.
// .strict() rejects unknown fields rather than silently dropping them.
export const createStaffSchema = z.object({
  kind: z.literal("staff"),
  name: personName,
  email: z.string().trim().min(1, "A work email is required").email("Invalid email address"),
  defaultRole: PersonRoleEnum.default("OTHER"),
});

export const createContributorSchema = z
  .object({
    kind: z.literal("contributor"),
    name: personName,
    email: personEmail,
    defaultRole: PersonRoleEnum.default("OTHER"),
  })
  .strict();

export const createPersonSchema = z.discriminatedUnion("kind", [
  createStaffSchema,
  createContributorSchema,
]);

// Its own object, not createPersonSchema.partial(): Zod v4's .partial() keeps
// defaults, so a status-only PATCH ({ isActive: false }) used to parse to
// { defaultRole: "OTHER", ... } and silently reset the person's role. Absent
// must mean "unchanged".
export const updatePersonSchema = z.object({
  name: personName.optional(),
  email: personEmail,
  defaultRole: PersonRoleEnum.optional(),
  // Not settable at creation — people start active. Gated to admins at the API layer.
  isActive: z.boolean().optional(),
  // Set by the kind at creation. Gated to canManageRoster at the API layer.
  isStaff: z.boolean().optional(),
});

// ─── Roster profile (/roster) ──────────────────────────────────────────────
// Deliberately separate from createPersonSchema/updatePersonSchema: those feed
// PATCH /api/people/[id], which any content creator can call for anyone. The
// roster fields are self-or-admin only, enforced by PATCH /api/roster/[id].
// Every field is optional (PATCH semantics); blank strings become null so a
// cleared input actually clears the stored value.

const socialHandleField = (platform: SocialPlatform) =>
  z
    .string()
    .max(300)
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const handle = normalizeHandle(platform, v);
      if (handle === undefined) {
        ctx.addIssue({
          code: "custom",
          message: `Not a valid ${SOCIAL_PLATFORM_LABELS[platform]} handle or profile URL`,
        });
        return z.NEVER;
      }
      return handle;
    });

const phoneField = () =>
  z
    .string()
    .max(40)
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const phone = normalizePhone(v);
      if (phone === undefined) {
        ctx.addIssue({ code: "custom", message: "Not a valid phone number" });
        return z.NEVER;
      }
      return phone;
    });

export const personPrivateSchema = z.object({
  personalPhone: phoneField(),
  personalEmail: blankToNull(z.string().trim().email("Invalid email address").max(200)),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: optionalText(100),
});

export const updateRosterProfileSchema = z.object({
  // Contributors only: their record fields, edited in the same form since
  // most contributors have no login and no admin page is involved. PATCH
  // /api/roster/[id] rejects these for staff, whose name, company email and
  // role are admin-managed in /admin/people.
  name: personName.optional(),
  email: personEmail,
  defaultRole: PersonRoleEnum.optional(),
  title: optionalText(100),
  workPhone: phoneField(),
  pronouns: optionalText(40),
  xHandle: socialHandleField("x"),
  blueskyHandle: socialHandleField("bluesky"),
  linkedinSlug: socialHandleField("linkedin"),
  instagramHandle: socialHandleField("instagram"),
  languages: z
    .array(z.enum(ROSTER_LANGUAGE_CODES))
    .max(30)
    .transform((codes) => Array.from(new Set(codes)))
    .optional(),
  private: personPrivateSchema.optional(),
});

// Body for PUT /api/roster/[id]/location — a hand-placed map pin. Separate from
// updateRosterProfileSchema so the profile form never touches coordinates.
export const rosterLocationSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});

// ─── Staffing schedule (Phase 1) ───────────────────────────────────────────
export const WorkScheduleSegmentEnum = z.enum(["FULL_DAY", "OFF"]);
export const CalendarMarkerKindEnum = z.enum(["HOLIDAY", "BLACKOUT", "NOTE"]);

export const workScheduleDaySchema = z.object({
  weekday: z.number().int().min(0).max(6),
  segment: WorkScheduleSegmentEnum,
});

// Body for the work-schedule PATCH — only rows differing from the Mon–Fri
// default are sent; the route replaces the person's whole WorkSchedule set
// with exactly what's sent, so "no rows" means "back to Mon–Fri default."
export const replaceWorkScheduleSchema = z.object({
  days: z.array(workScheduleDaySchema).max(7),
}).refine(
  (data) => new Set(data.days.map((d) => d.weekday)).size === data.days.length,
  { message: "Duplicate weekday in days", path: ["days"] }
);

// ─── Staffing schedule (Phase 2) ────────────────────────────────────────────
// Every schedule API takes and returns "YYYY-MM-DD" strings — Date objects
// never cross the wire (src/lib/schedule.ts, dateOnly()/toDateString()).
const dateOnlyString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD");
// Dates the app writes availability/shifts for must be on or after the
// cutover (issue #85) — earlier dates live in the PTO spreadsheet only.
const scheduleDateString = dateOnlyString.refine((d) => !isBeforeScheduleStart(d), {
  message: `Schedule starts ${SCHEDULE_START_LABEL}`,
});

export const AvailabilitySegmentEnum = z.enum(["FULL_DAY", "MORNING", "AFTERNOON"]);
export const AvailabilityStatusEnum = z.enum(["OUT", "WORKING", "UNAVAILABLE"]);

// POST /api/schedule/availability — one call expands to a date range (cap:
// 180 days, enforced in the route since it depends on holiday/pattern lookups).
// `rows` (not a single segment/status) so a half-day preset that writes both
// MORNING and AFTERNOON in one shot arrives as one atomic write — the route
// clears every segment NOT present in `rows` for each date, so a stale
// opposite-half row from an earlier preset can't survive a switch. A
// single-row half-day write (e.g. "here in the morning") still correctly
// clears the other half, since that segment is simply absent from `rows`.
const availabilityRowSchema = z.object({
  segment: AvailabilitySegmentEnum,
  status: AvailabilityStatusEnum,
});

export const createAvailabilitySchema = z.object({
  personId: z.string().cuid(),
  startDate: scheduleDateString,
  endDate: scheduleDateString,
  rows: z.array(availabilityRowSchema).min(1).max(2),
  note: z.string().max(500).nullable().optional(),
  // Resolves against the person's WorkSchedule pattern AND observed holidays —
  // so a range doesn't burn a day on a standing day off or a holiday.
  skipNonWorkingDays: z.boolean().default(false),
}).refine((data) => data.endDate >= data.startDate, {
  message: "End date must be on or after start date",
  path: ["endDate"],
}).refine((data) => new Set(data.rows.map((r) => r.segment)).size === data.rows.length, {
  message: "Duplicate segment in rows",
  path: ["rows"],
}).refine((data) => data.rows.length === 1 || !data.rows.some((r) => r.segment === "FULL_DAY"), {
  message: "FULL_DAY cannot be combined with another segment",
  path: ["rows"],
});

// PATCH /api/schedule/availability/[id] — personId/date/segment are the row's
// identity and aren't editable here; only status/note can change in place.
export const updateAvailabilitySchema = z.object({
  status: AvailabilityStatusEnum.optional(),
  note: z.string().max(500).nullable().optional(),
});

// POST /api/schedule/availability/clear — deletes a person's explicit
// availability entries (whole and half day) across a range, so each day
// falls back to its shift, standing pattern or holiday. Shifts are never
// touched; they're changed only on /schedule/shifts. Same 180-day cap as
// the range write, enforced in the route.
export const clearAvailabilitySchema = z.object({
  personId: z.string().cuid(),
  startDate: scheduleDateString,
  endDate: scheduleDateString,
}).refine((data) => data.endDate >= data.startDate, {
  message: "End date must be on or after start date",
  path: ["endDate"],
});

// One day's desired resolved value, for the one-off week editor's diff. A
// `revert` row means "delete whatever override exists for this date and let
// it fall back to the standing pattern/holiday baseline" — used instead of
// guessing a FULL_DAY status client-side, which can't correctly express
// reverting a split (AM/PM) day back to its true baseline.
export const weekAvailabilityDaySchema = z.union([
  z.object({ date: scheduleDateString, revert: z.literal(true) }),
  z.object({
    date: scheduleDateString,
    segment: AvailabilitySegmentEnum,
    status: AvailabilityStatusEnum,
    note: z.string().max(500).nullable().optional(),
  }),
]);

// PUT /api/schedule/availability/week — up to 14 rows to allow independent
// AM/PM entries across a 7-day week.
export const putWeekAvailabilitySchema = z.object({
  personId: z.string().cuid(),
  days: z.array(weekAvailabilityDaySchema).max(14),
});

// ─── Staffing schedule (Phase 4) ───────────────────────────────────────────

export const ShiftRoleEnum = z.enum(["GA_REPORTER", "EDITOR", "SOCIAL_VIDEO_PRODUCER", "VISUAL_JOURNALIST"]);

// POST /api/schedule/shifts — assigns one person to one role slot on one
// date. It writes no Availability row (shifts are read directly by
// resolveDay()); an older client's `writeWorkingRow` is stripped by Zod and
// ignored.
export const createShiftAssignmentSchema = z.object({
  date: scheduleDateString,
  shiftRole: ShiftRoleEnum,
  personId: z.string().cuid(),
  note: z.string().max(500).nullable().optional(),
});

// PATCH /api/schedule/shifts/[id] — date/shiftRole/personId are the row's
// identity and aren't editable here; only note can change in place.
export const updateShiftAssignmentSchema = z.object({
  note: z.string().max(500).nullable(),
});

// POST/PATCH /api/schedule/markers — reuses CalendarMarkerKindEnum from
// Phase 1 above; there is no separate MarkerKindEnum. The base object is
// split out from createMarkerSchema's refinement so updateMarkerSchema can
// call .partial() — Zod doesn't allow .partial() on a schema that already
// carries a .refine().
const markerFieldsSchema = z.object({
  kind: CalendarMarkerKindEnum,
  label: z.string().min(1, "Label is required").max(100),
  startDate: dateOnlyString,
  endDate: dateOnlyString,
  note: z.string().max(500).nullable().optional(),
  observed: z.boolean().default(true), // HOLIDAY only
});

export const createMarkerSchema = markerFieldsSchema.refine((data) => data.endDate >= data.startDate, {
  message: "End date must be on or after start date",
  path: ["endDate"],
});

// This refine only catches an out-of-order pair when BOTH dates are sent in
// the same PATCH — it can't see the row's stored other date, so a
// single-field PATCH (e.g. only startDate) that would put the range out of
// order against the *stored* endDate is validated in the route instead,
// after loading the current row.
export const updateMarkerSchema = markerFieldsSchema.partial().refine(
  (data) => !data.startDate || !data.endDate || data.endDate >= data.startDate,
  { message: "End date must be on or after start date", path: ["endDate"] }
);

// POST /api/schedule/markers/seed-holidays — seeds the standard US federal
// holiday set for a year as editable/deletable CalendarMarker rows.
export const seedHolidaysSchema = z.object({
  year: z.number().int().min(2000).max(2100),
});

// ─── Pub date / TBD cross-field validation ────────────────────────────────────
// Shared by create/update Story and Video schemas: if a *PubDateTBD flag is
// explicitly false, the matching *PubDate must be present. Without this, the
// date-time picker UI lets a user uncheck TBD, never pick a date, and have the
// story/video silently revert to TBD on save with no feedback.
// On update schemas, both fields are independently optional (partial PATCH) —
// this only fires when TBD is explicitly sent as false in the same payload; a
// PATCH that omits the TBD field entirely is untouched. No route in this repo
// currently sends TBD:false without also sending the date, so this is safe today,
// but keep that pairing intact if a future partial-PATCH path is added.
function requirePubDateField(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
  tbdField: string,
  dateField: string
) {
  if (data[tbdField] === false && !data[dateField]) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [dateField],
      message: "Please choose time and date",
    });
  }
}

// A Scheduled/Updating/Published item can't have a TBD online date. Like the
// rule above, it only sees one payload: it covers creates and full form saves.
// The PATCH routes check a status-only or date-only update against the saved
// item with breaksPubTimeRule().
function requirePubTimeForStatus(data: Record<string, unknown>, ctx: z.RefinementCtx) {
  if (data.onlinePubDateTBD === true && statusNeedsPubTime(data.status)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["onlinePubDate"],
      message: PUB_TIME_REQUIRED_MESSAGE,
    });
  }
}

function requirePubDatesWhenNotTBD(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx
) {
  requirePubDateField(data, ctx, "onlinePubDateTBD", "onlinePubDate");
  requirePubTimeForStatus(data, ctx);
  requirePubDateField(data, ctx, "printPubDateTBD", "printPubDate");
}

function requireOnlinePubDateWhenNotTBD(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx
) {
  requirePubDateField(data, ctx, "onlinePubDateTBD", "onlinePubDate");
  requirePubTimeForStatus(data, ctx);
}

// ─── Story ────────────────────────────────────────────────────────────────────

export const createStorySchema = z.object({
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(60)
    .regex(SLUG_PATTERN, SLUG_MESSAGE),
  budgetLine: z.string().min(1, "Budget line is required"),
  isEnterprise: z.boolean().default(false),
  status: StoryStatusEnum.default("DRAFT"),
  onlinePubDate: z.string().datetime({ offset: true }).nullable().optional(),
  onlinePubDateTBD: z.boolean().default(true),
  printPubDate: z.string().datetime({ offset: true }).nullable().optional(),
  printPubDateTBD: z.boolean().default(true),
  notes: z.string().max(NOTES_MAX).nullable().optional(),
  wordCount: z.number().int().min(0).nullable().optional(),
  notifyTeam: z.boolean().default(false),
  aiContributed: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  postUrl: optionalUrl,
  workingDraftUrl: optionalUrl,
  onBudget: z.boolean().default(true),
  // expiresAt is deliberately absent here — it's pitch-pool shelf-life and has
  // no meaning on an ordinary story creation; the pitch-only concept is
  // validated by createPitchSchema instead. updateStorySchemaBase still
  // accepts it, since PATCH is also how an existing pitch's expiry is edited.
}).superRefine(requirePubDatesWhenNotTBD);

export const updateStorySchemaBase = z.object({
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(60)
    .regex(SLUG_PATTERN, SLUG_MESSAGE)
    .optional(),
  budgetLine: z.string().min(1, "Budget line is required").optional(),
  isEnterprise: z.boolean().optional(),
  status: StoryStatusEnum.optional(),
  onlinePubDate: z.string().datetime({ offset: true }).nullable().optional(),
  onlinePubDateTBD: z.boolean().optional(),
  printPubDate: z.string().datetime({ offset: true }).nullable().optional(),
  printPubDateTBD: z.boolean().optional(),
  notes: z.string().max(NOTES_MAX).nullable().optional(),
  wordCount: z.number().int().min(0).nullable().optional(),
  notifyTeam: z.boolean().optional(),
  aiContributed: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  postUrl: optionalUrl,
  workingDraftUrl: optionalUrl,
  onBudget: z.boolean().optional(),
  version: z.number().int().optional(), // optimistic locking
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  // pitchText is deliberately absent — write-once at filing, never client-editable after.
});

// ─── Pitch ────────────────────────────────────────────────────────────────────

export const createPitchSchema = z.object({
  text: z.string().trim().min(1, "Pitch text is required").max(PITCH_TEXT_MAX),
  notes: z.string().max(NOTES_MAX).nullable().optional(),
  evergreen: z.boolean().default(false),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

export const updateStorySchema = updateStorySchemaBase.superRefine(requirePubDatesWhenNotTBD);

// ─── Assignment ───────────────────────────────────────────────────────────────

const guestNameSchema = z
  .string()
  .transform(normalizeGuestName)
  .pipe(z.string().min(1, "Name is required").max(GUEST_NAME_MAX));

/** Claiming a pitch: always a Person, never a one-time guest. */
export const claimPitchSchema = z.object({
  personId: z.string().cuid(),
  role: AssignmentRoleEnum,
});

/** An assignee is a Person or a one-time guest (a name kept on this item only), never both. */
export const createAssignmentSchema = z
  .object({
    personId: z.string().cuid().optional(),
    guestName: guestNameSchema.optional(),
    role: AssignmentRoleEnum,
  })
  .refine((a) => (a.personId === undefined) !== (a.guestName === undefined), {
    message: "Send either personId or guestName",
    path: ["personId"],
  });

// ─── Story Tag ────────────────────────────────────────────────────────────────

// Tag keys are admin-managed (Tag table) — the route checks the key exists
// and isn't archived; this only bounds the shape.
export const createStoryTagSchema = z.object({
  tag: z.string().regex(TAG_KEY_PATTERN, "Invalid tag"),
});

// ─── Tag (admin) ──────────────────────────────────────────────────────────────

// Field-level refines (not object-level) so updateTagSchema's .partial() works.
const tagLabelSchema = z
  .string()
  .trim()
  .min(1, "Label is required")
  .max(40)
  .refine((l) => labelToTagKey(l) !== "", "Label must contain at least one letter or number")
  .refine(
    (l) => !(RESERVED_TAG_KEYS as readonly string[]).includes(labelToTagKey(l)),
    "That name belongs to a built-in indicator (Enterprise / AI Contributed)"
  );

const tagFieldsSchema = z.object({
  label: tagLabelSchema,
  abbrev: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z.string().trim().max(12).nullable().optional()
  ),
  color: z.enum(TAG_COLOR_KEYS),
  icon: z.enum(TAG_ICON_KEYS).nullable().optional(),
});

export const createTagSchema = tagFieldsSchema;

// The key is immutable, so it's never accepted here. `archived` toggles
// archivedAt rather than exposing the timestamp.
export const updateTagSchema = tagFieldsSchema.partial().extend({
  archived: z.boolean().optional(),
});

// ─── Newsroom Links (admin) ──────────────────────────────────────────────────

// Admin-entered hrefs render for every user, so only http(s) is accepted —
// never javascript:/data: URLs.
const linkUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => {
    try {
      const parsed = new URL(u);
      return /^https?:$/.test(parsed.protocol) && !!parsed.hostname;
    } catch {
      return false;
    }
  }, "Enter a full web address starting with https://");

const linkFieldsSchema = z.object({
  title: z.string().trim().min(1, "Link text is required").max(80),
  url: linkUrlSchema,
  note: optionalText(80),
  categoryId: z.string().cuid(),
});

export const createLinkSchema = linkFieldsSchema;
export const updateLinkSchema = linkFieldsSchema.partial();

export const linkCategorySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(40),
});

// Full ordered id lists; the routes rewrite sortOrder to match.
export const reorderLinkCategoriesSchema = z.object({
  ids: z.array(z.string().cuid()).min(1).max(500),
});

export const reorderLinksSchema = reorderLinkCategoriesSchema.extend({
  categoryId: z.string().cuid(),
});

// ─── Announcements (admin) ───────────────────────────────────────────────────

// dateOnlyString only checks the shape, so "2026-02-30" would pass and become
// an Invalid Date at the DB. Round-tripping through UTC rejects it.
const calendarDateString = dateOnlyString.refine((d) => {
  const parsed = new Date(`${d}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
}, "Not a real date");

const announcementFieldsSchema = z.object({
  title: z.string().trim().min(1, "Headline is required").max(120),
  body: optionalText(1000),
  url: blankToNull(linkUrlSchema),
  // Last day shown, newsroom (Pacific) date. Null = until deleted.
  endDate: blankToNull(calendarDateString),
});

export const createAnnouncementSchema = announcementFieldsSchema;
export const updateAnnouncementSchema = announcementFieldsSchema.partial();

// ─── Visual ───────────────────────────────────────────────────────────────────

export const createVisualSchema = z.object({
  type: VisualTypeEnum,
  description: z.string().max(500).nullable().optional(),
  personId: z.string().cuid().nullable().optional(),
});

export const VisualStatusEnum = z.enum(VISUAL_STATUSES);
export const VisualPriorityEnum = z.enum(["NORMAL", "URGENT"]);

// One https link (parseDataUrl). Absent stays undefined (so a PATCH leaves it
// alone); blank becomes null (clears it); anything else must pass parseDataUrl()
// and is stored normalized.
const httpsLinkField = () =>
  z
    .string()
    .nullable()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const parsed = parseDataUrl(value);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.error });
        return z.NEVER;
      }
      return parsed.value;
    });

// Legacy single "Link to data", still accepted from older clients and mapped
// into `links` by linksFromInput().
const dataUrlField = httpsLinkField();

// "Links": the whole list, replacing what's stored ([] clears it). Blanks are
// dropped and each entry must pass parseDataUrl(), via parseVisualLinks(); a
// bad one's message names its position. The raw cap only bounds the payload;
// the real limit (VISUAL_LINKS_MAX non-blank links) is parseVisualLinks()'s.
const linksField = z
  .array(z.string())
  .max(20)
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) return undefined;
    const parsed = parseVisualLinks(value);
    if (!parsed.ok) {
      for (const e of parsed.errors) {
        ctx.addIssue({ code: "custom", message: e.message, path: e.index === null ? [] : [e.index] });
      }
      return z.NEVER;
    }
    return parsed.value;
  });

// Request details. eventDateTime/deadline follow the pub-date convention
// (newsroom time encoded as UTC): the deadline is prefilled from onlinePubDate.
const visualRequestDetails = {
  eventDateTime: z.string().datetime({ offset: true }).nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  deadline: z.string().datetime({ offset: true }).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  links: linksField,
  dataUrl: dataUrlField,
  // The request's editor (optional); null clears it on a PATCH.
  editorId: z.string().cuid().nullable().optional(),
  // Video edit fields (docs/video-edit-requests.md §2). Lengths are checked
  // here per field; which are required, and the "not shot by the requester"
  // and footage rules, are videoEditProblems()'s: on filing (below) and, for a
  // PATCH, by the route against the merged row. Other types store them as null.
  videoHeadline: z.string().trim().max(VIDEO_HEADLINE_MAX, `The suggested headline must be ${VIDEO_HEADLINE_MAX} characters or fewer`).nullable().optional(),
  videoDescription: z
    .string()
    .trim()
    .max(VIDEO_DESCRIPTION_MAX, `The suggested description must be ${VIDEO_DESCRIPTION_MAX.toLocaleString("en-US")} characters or fewer`)
    .nullable()
    .optional(),
  videoShotByRequester: z.boolean().nullable().optional(),
  videoCredit: z.string().trim().max(VIDEO_CREDIT_MAX, `The credit must be ${VIDEO_CREDIT_MAX} characters or fewer`).nullable().optional(),
  videoSourceUrl: httpsLinkField(),
  videoPermission: z.boolean().nullable().optional(),
  videoWithStory: z.boolean().nullable().optional(),
  videoEvergreen: z.boolean().nullable().optional(),
  footageUrl: httpsLinkField(),
};

/**
 * POST body for filing a request: `status: "REQUESTED"`. No personId — the
 * assignee is chosen later. Unlike a plain "Add" visual (createVisualSchema),
 * a request must say what's needed: the description is the one thing the
 * visuals desk reads before anything else, so it can't be blank. A Video edit
 * is the exception: its suggested headline stands in (decision 2, Dec 22).
 * That rule and the Video edit rules are videoEditProblems()'s.
 *
 * `uploadsEnabled` is the server's upload setting at request time
 * (docs/video-edit-requests.md §5), so this is built per request:
 * `filesQueued` ("files will be uploaded right after filing") counts as
 * footage for a Video edit only when uploads are on, and is refused otherwise
 * or on any other type.
 */
export function makeRequestVisualSchema({ uploadsEnabled }: { uploadsEnabled: boolean }) {
  return z
    .object({
      status: z.literal("REQUESTED"),
      type: VisualTypeEnum,
      description: z.string().trim().max(500).nullable().optional(),
      priority: VisualPriorityEnum.default("NORMAL"),
      filesQueued: z.boolean().optional(),
      ...visualRequestDetails,
    })
    .superRefine((v, ctx) => {
      let queued = v.filesQueued === true
      if (queued && v.type !== "VIDEO") {
        ctx.addIssue({ code: "custom", path: ["filesQueued"], message: "Footage uploads are only for Video edit requests" });
        queued = false;
      } else if (queued && !uploadsEnabled) {
        ctx.addIssue({ code: "custom", path: ["filesQueued"], message: "Footage uploads aren't available right now" });
        queued = false;
      }
      // Refused queued files don't count, so the footage rule still applies.
      for (const p of videoEditProblems({ ...v, filesQueued: queued })) {
        ctx.addIssue({ code: "custom", path: [p.field], message: p.message });
      }
    });
}

/** The filing schema with uploads off. The routes use this until they read the upload setting (PR B, stage 6). */
export const requestVisualSchema = makeRequestVisualSchema({ uploadsEnabled: false });

/**
 * PATCH body. Spelled out rather than `createVisualSchema.partial()`: Zod v4's
 * `.partial()` keeps defaults, which would reset `priority` on every edit.
 */
export const updateVisualSchema = z
  .object({
    type: VisualTypeEnum.optional(),
    description: z.string().max(500).nullable().optional(),
    personId: z.string().cuid().nullable().optional(),
    status: VisualStatusEnum.optional(),
    declineReason: z.string().max(500).nullable().optional(),
    priority: VisualPriorityEnum.optional(),
    // Attach a request to a story, move it to another, or null to unattach it
    // (Dec 16, reversing slice 3 decision 4). PLANNED credits are refused by the route.
    storyId: z.string().cuid().nullable().optional(),
    // The desk's note for the photographer and reporter (Ryan, Dec 2), separate
    // from the requester's notes. Trimmed; the route stores blank as null.
    deskNote: z.string().trim().max(DESK_NOTE_MAX, `The desk note must be ${DESK_NOTE_MAX.toLocaleString("en-US")} characters or fewer`).nullable().optional(),
    // "Link to the finished work" (any type), sent with `status: "DELIVERED"`
    // or, on a request already DELIVERED, alone (the route checks the row).
    deliveredUrl: httpsLinkField(),
    ...visualRequestDetails,
  })
  .refine((v) => v.status !== "DECLINED" || (v.declineReason ?? "").trim() !== "", {
    path: ["declineReason"],
    message: "A reason is required to decline a request",
  })
  .refine((v) => v.declineReason === undefined || v.status === "DECLINED", {
    path: ["declineReason"],
    message: "A decline reason can only be set when declining",
  })
  .refine((v) => v.deliveredUrl === undefined || v.status === undefined || v.status === "DELIVERED", {
    path: ["deliveredUrl"],
    message: "A finished-work link can only be set when delivering",
  });

// ─── Comment ──────────────────────────────────────────────────────────────────

export const createCommentSchema = z.object({
  body: z.string().trim().min(1, "Comment can't be empty").max(5000),
  // Person ids @-mentioned in the body. The body keeps the literal "@Name" text;
  // these are the authoritative records used for notifications and highlighting.
  mentionIds: z.array(z.string().cuid()).max(20).optional(),
  // true = "Post and Notify All" (email everyone assigned to the story/video)
  notifyAll: z.boolean().optional(),
});

export const updateCommentSchema = z.object({
  body: z.string().trim().min(1, "Comment can't be empty").max(5000),
  mentionIds: z.array(z.string().cuid()).max(20).optional(),
});

// ─── Video ────────────────────────────────────────────────────────────────────

export const createVideoSchema = z.object({
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(60)
    .regex(SLUG_PATTERN, SLUG_MESSAGE),
  budgetLine: z.string().min(1, "Budget line is required"),
  isEnterprise: z.boolean().default(false),
  status: StoryStatusEnum.default("DRAFT"),
  storyId: z.string().cuid().nullable().optional(), // null = standalone
  onlinePubDate: z.string().datetime({ offset: true }).nullable().optional(),
  onlinePubDateTBD: z.boolean().default(true),
  notes: z.string().max(NOTES_MAX).nullable().optional(),
  notifyTeam: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  youtubeUrl: optionalUrl,
  reelsUrl: optionalUrl,
  tiktokUrl: optionalUrl,
  otherUrl: optionalUrl,
  onBudget: z.boolean().default(true),
}).superRefine(requireOnlinePubDateWhenNotTBD);

const updateVideoSchemaBase = z.object({
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(60)
    .regex(SLUG_PATTERN, SLUG_MESSAGE)
    .optional(),
  budgetLine: z.string().min(1, "Budget line is required").optional(),
  isEnterprise: z.boolean().optional(),
  status: StoryStatusEnum.optional(),
  storyId: z.string().cuid().nullable().optional(),
  onlinePubDate: z.string().datetime({ offset: true }).nullable().optional(),
  onlinePubDateTBD: z.boolean().optional(),
  notes: z.string().max(NOTES_MAX).nullable().optional(),
  notifyTeam: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  youtubeUrl: optionalUrl,
  reelsUrl: optionalUrl,
  tiktokUrl: optionalUrl,
  otherUrl: optionalUrl,
  onBudget: z.boolean().optional(),
  version: z.number().int().optional(), // optimistic locking
});

export const updateVideoSchema = updateVideoSchemaBase.superRefine(requireOnlinePubDateWhenNotTBD);

export const createVideoAssignmentSchema = createAssignmentSchema;

// ─── Team ─────────────────────────────────────────────────────────────────────

export const TeamMemberRoleEnum = z.enum(["LEAD", "EDITOR", "MEMBER"]);

export const createTeamSchema = z.object({
  name: z.string().min(1, "Name is required").max(100),
  description: z.string().max(500).nullable().optional(),
});

export const updateTeamSchema = createTeamSchema.partial();

export const addTeamMemberSchema = z.object({
  personId: z.string().cuid(),
  role: TeamMemberRoleEnum.default("MEMBER"),
});

export const updateTeamMemberSchema = z.object({
  role: TeamMemberRoleEnum,
});

// ─── User (admin) ────────────────────────────────────────────────────────────

export const AppRoleEnum = z.enum(["ADMIN", "LEADERSHIP", "MANAGING_PRODUCER", "SUPERVISOR", "PRODUCER", "VIEWER"])

export const createUserSchema = z.object({
  email: z.string().email("Invalid email address"),
  name: z.string().min(1, "Name is required").max(100),
  password: z.string().min(8, "Password must be at least 8 characters").optional(),
  appRole: AppRoleEnum.default("PRODUCER"),
  personId: z.string().cuid().nullable().optional(),
})

export const updateUserSchema = z.object({
  email: z.string().email("Invalid email address").optional(),
  name: z.string().min(1).max(100).optional(),
  password: z.string().min(8, "Password must be at least 8 characters").optional(),
  appRole: AppRoleEnum.optional(),
  personId: z.string().cuid().nullable().optional(),
})

// ─── Inferred types ───────────────────────────────────────────────────────────

export type CreatePersonInput = z.infer<typeof createPersonSchema>;
export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;
export type UpdateRosterProfileInput = z.input<typeof updateRosterProfileSchema>;
export type ReplaceWorkScheduleInput = z.infer<typeof replaceWorkScheduleSchema>;
export type CreateAvailabilityInput = z.infer<typeof createAvailabilitySchema>;
export type UpdateAvailabilityInput = z.infer<typeof updateAvailabilitySchema>;
export type PutWeekAvailabilityInput = z.infer<typeof putWeekAvailabilitySchema>;
export type CreateMarkerInput = z.infer<typeof createMarkerSchema>;
export type UpdateMarkerInput = z.infer<typeof updateMarkerSchema>;
export type SeedHolidaysInput = z.infer<typeof seedHolidaysSchema>;
export type CreateShiftAssignmentInput = z.infer<typeof createShiftAssignmentSchema>;
export type UpdateShiftAssignmentInput = z.infer<typeof updateShiftAssignmentSchema>;
export type CreateStoryInput = z.infer<typeof createStorySchema>;
export type UpdateStoryInput = z.infer<typeof updateStorySchema>;
export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>;
export type CreateStoryTagInput = z.infer<typeof createStoryTagSchema>;
export type CreateVisualInput = z.infer<typeof createVisualSchema>;
export type UpdateVisualInput = z.infer<typeof updateVisualSchema>;
export type RequestVisualInput = z.infer<typeof requestVisualSchema>;
export type CreateVideoInput = z.infer<typeof createVideoSchema>;
export type UpdateVideoInput = z.infer<typeof updateVideoSchema>;
export type CreateVideoAssignmentInput = z.infer<typeof createVideoAssignmentSchema>;
export type CreateTagInput = z.infer<typeof createTagSchema>;
export type UpdateTagInput = z.infer<typeof updateTagSchema>;
export type CreateTeamInput = z.infer<typeof createTeamSchema>;
export type UpdateTeamInput = z.infer<typeof updateTeamSchema>;
export type AddTeamMemberInput = z.infer<typeof addTeamMemberSchema>;
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;
export type CreatePitchInput = z.infer<typeof createPitchSchema>;
