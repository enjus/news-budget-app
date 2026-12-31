# One-time guests

Issue #53. A story or video can credit someone who isn't in the system, such as an infrequent freelancer or a syndicated byline, without adding them as a person. Decided with Elliot, Dec 30, 2026.

## What people see

- In the people picker on a story or video (create and edit), typing a name that isn't exactly an active person's name offers **Add "Jeremy Smith" as guest**, with the role already chosen. Near matches stay listed above it. The picker loads up to 500 active people, the API's maximum; past that, someone could be missing from the list and offered as a guest.
- The guest is labeled "Reporter · Guest" on the story page and in the form. Budget cards and the copied budget line show a guest's **full** name (a person's is shortened to the surname), since a guest may be an organization: "Associated Press" isn't "Press".
- A story with only a guest counts as assigned, so it isn't marked "Unassigned".

## Settled decisions

- **The name belongs to that one item.** Guests never appear in the roster, the picker, author search, or a work page, and crediting the same person again means retyping the name. Someone who files regularly should be a contributor.
- **Guests are never emailed**, and "Post and Notify All" ignores them.
- **Guests can't claim pitches.** An assignment on a pitch is a claim, and claims are for people who can work it. The API returns a 400.
- **Not on photo, graphic or map credits.** `Visual` uses a different picker (`PersonSelect`); add it separately if it's wanted.

## How it's stored

`StoryAssignment` and `VideoAssignment` have a nullable `personId` and a nullable `guestName`. Exactly one is set, enforced by `createAssignmentSchema`, as with `Comment.storyId`/`videoId`.

- **Adding:** `POST /api/(stories|videos)/[id]/assignments` with `{ guestName, role }` instead of `{ personId, role }`. The name is trimmed, inner spaces are collapsed, and the limit is 100 characters. The same name (ignoring case) with the same role on the same item is a 409, checked in the route: a unique index would make `prisma db push` ask for `--accept-data-loss`. The route locks the story or video while it checks, and `/release` ("Return to Pitches") takes the same lock, so a pitch can't end up with a guest claimant.
- **Removing:** `DELETE …/assignments?assignmentId=…`. People are still removed by `personId` and `role`.
- **Reading:** use the helpers in `src/lib/guests.ts`, never `assignment.person.name`.
- **Filtering:** SQL's `NOT IN` is never true for a null `personId`. The Daily view's hide-a-team filter (`reporterTeamExclusionFilter()`) has its own clause so a story with a guest reporter stays visible.

**Rolling back:** versions of the app from before this change crash on an assignment with no person. Delete the guest rows (`DELETE FROM "StoryAssignment" WHERE "personId" IS NULL;` and the same for `"VideoAssignment"`) before running an older build.
