# Pitches (issue #24)

Moved out of the root `CLAUDE.md` so it only loads when working on Pitches.

A newsroom-wide pool for tips and unassigned stories, built entirely on the `Story` model — a pitch is just `onBudget: false` with `pitchedAt` set (see the field list below); there's no separate Pitch table. Filing (`POST /api/pitches`) takes one field (`text`) and server-derives everything else: a placeholder `slug`/`budgetLine`, `status: DRAFT`, and `expiresAt` (7 days out unless `evergreen` or an explicit date — the same 7-day default applies to "Return to Pitches", unarchiving an expired pitch, and the Extend button). Claiming is deliberately split into two actions of different weight: `POST /api/stories/[id]/claim` just creates a `StoryAssignment` (single-claimant, enforced with a 409 rather than a DB constraint — good enough for this newsroom's concurrency, consistent with the app's optimistic-locking style elsewhere) and `POST /api/stories/[id]/unclaim` removes it; neither touches `onBudget`/`pitchedAt`. `POST /api/stories/[id]/send-to-budget` is the heavier action — it rewrites the placeholder `slug`/`budgetLine` into real ones and flips `onBudget: true`, clearing `pitchedAt`/`expiresAt` (`pitchText` persists as provenance). It deliberately does *not* require an existing claim — an editor can send an unclaimed pitch straight to budget, same as any other unassigned story. The `purge-shelved` cron auto-shelves expired, unclaimed pitches but leaves `pitchedAt` set so they stay recoverable via the story detail page's unarchive flow (a claimed pitch is excluded from that sweep). `GET /api/budget/pitches` uses an explicit `select` rather than `include` — pitch notes may carry a tipster's contact details, which shouldn't sit in every browser's memory for every open pitch.

## Story fields

- `pitchedAt` — non-null → the story is in the Pitches pool; `onBudget` must be false.
- `expiresAt` — pitch shelf-life deadline; null = evergreen.
- `pitchText` — the tip as filed; write-once, never accepted by `updateStorySchema`. Capped at `PITCH_TEXT_MAX` (500): it's the short summary shown in the pool, search and email subjects.
- `notes` — labeled **"Source material & contact"** on pitches: where a whole forwarded email, release or call notes go, plus tipster contact info. `NOTES_MAX` (50,000) applies to story, video and pitch notes alike, since a pitch keeps its notes when sent to budget. The pool endpoint never sends (or even reads) notes; it returns a `hasNotes` flag from a second id-only query instead, shown on the row as "More information provided". On the pitch page, notes over 1,200 characters start collapsed behind "Show all", and anyone who can edit stories can edit them in place ("Edit", or "Add source material" when empty) via the ordinary `PATCH /api/stories/[id]` with `version` — no notification is sent, and there's no edit history, same as any story's notes. Team-notification emails include at most `NOTES_EMAIL_MAX` (3,000) characters of notes (`notesForEmail()` in `src/lib/notifications.ts`).

## Filing dialog

A paste into **Pitch** longer than `PITCH_TEXT_MAX` by itself is redirected (shorter pastes are left to the textarea's `maxLength`): the pasted text is appended to Source material instead (refused with a toast if that would pass `NOTES_MAX`), and a notice asks for a short pitch, offering "Use the subject line as the pitch" (when the paste has a `Subject:` line) and Undo, which removes just the appended paste and keeps anything typed in Source material since.

## Where the code lives

| Route / file | Purpose |
|---|---|
| `POST /api/pitches` | File a pitch |
| `GET /api/budget/pitches` | List the active pool (any authenticated user) |
| `POST /api/stories/[id]/claim`, `/unclaim` | Claim / drop a claim (unclaim: self, or anyone with elevated access removing someone else's) |
| `POST /api/stories/[id]/send-to-budget` | Promote a pitch onto the real budget |
| `/budget/pitches` | Pool page (the Pitches top-nav entry) |
| `usePitches()` | SWR hook for the pool (30s refresh; callers can pass a slower `refreshInterval`) |
| `PitchRow.tsx`, `PitchExpiryBadge.tsx`, `PitchDetail.tsx`, `FilePitchDialog.tsx` | UI components (`FilePitchDialog` is shared by the pool page and the homepage rail, each showing it only for `canCreateContent`) |
| `src/app/homepage/HomepageRail.tsx` | Homepage rail: the three newest unclaimed pitches (issue #92), polled every 3 minutes |
