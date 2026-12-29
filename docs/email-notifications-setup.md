# Email Notifications

Story updates trigger email notifications when "Save & Notify Team" is clicked. The implementation uses **Nodemailer** with a **local postfix relay** (no SMTP auth required — the relay trusts the server's IP and forwards to the org mail relay).

## How It Works

```
User clicks "Save & Notify Team"
  → PUT /api/stories/[id] or PUT /api/videos/[id]
    → DB update with notifyTeam: true
    → src/lib/notifications.ts collects recipients from assignments
    → src/lib/email.ts sends via localhost:25
    → notifyTeam reset to false
```

**Recipients**: everyone assigned to the story (StoryAssignment people + Visual people). Excludes the person who clicked "Save & Notify."

**Email format**: Subject is `News Budget story updated: {slug}`. Body leads with the slug as the headline, followed by the budget line and notes.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_HOST` | *(unset — disables email)* | Mail relay hostname (e.g. `localhost`) |
| `SMTP_PORT` | `25` | Mail relay port |
| `MAIL_FROM` | `News Budget <newsbudget-noreply@oregonian.com>` | Sender address |
| `APP_PUBLIC_URL` | `https://ornews-advancelocal.msappproxy.net/news-budget` | Base URL for story links in emails |

If `SMTP_HOST` is not set, `sendEmail()` silently no-ops — the app works fine without email configured.

## Visual Request Emails

Filing a visual request emails the desk for that visual type, whether it's filed on a story (`POST /api/stories/[id]/visuals` with `status: "REQUESTED"`) or standalone (`POST /api/visuals`).

**Where it goes.** An admin can set each type's list at **`/admin/visual-requests`** (Admin → Visual requests), stored in the `VisualDeskRouting` table with who changed it and when. A saved list wins. Otherwise the type falls back to a runtime env var, read at send time, so changing it is a `.env` edit and a restart, not a rebuild:

| Variable | Used for |
|----------|----------|
| `VISUAL_REQUEST_EMAILS_PHOTO` | Photo requests |
| `VISUAL_REQUEST_EMAILS_GRAPHIC` | Graphic requests, and Map requests when neither Map nor Graphic has a saved list |
| `VISUAL_REQUEST_EMAILS_VIDEO` | Video edit requests (the fallback; at the Video edit deploy the saved Video list is set to Teresa only, see `docs/video-edit-requests.md` §11) |

Resolution order, per type: its saved list, if it has any addresses; for Map only, Graphic's saved list; then its env var (Map reads the graphic one). Clearing a saved list returns the type to its fallback; it doesn't turn the email off. To stop a type's email entirely, its env var must also be empty. If reading the table fails, the send logs it and uses the env vars alone.

Each list is comma-separated; whitespace is trimmed and duplicates dropped. The admin page checks each address and names any bad one. If a type resolves to no addresses, the send is logged and skipped and the request is still filed. The email is fire-and-forget: a failure never fails the API call.

**Subject**: `Visuals Request (Photo): {slug}`, or `Visuals Request URGENT (Photo): {slug}` for urgent requests. A standalone request has no slug, so its subject uses the start of the description, cut at a word to 55 characters. **Body**: the requester, the slug and budget line (or a line saying it isn't attached to a story yet), then type, priority (urgent only), what's needed, event time, location, needed-by, the request's links, notes, and the editor if the request has one (blank fields omitted). One link reads `Link: {url}`; several read `Links:` with one per line (`<br>`-separated in HTML). Each link is an `<a href>` in HTML only if it passes `parseDataUrl()` again, plain text otherwise. Links come from `visualLinks()`, so an older request's single `dataUrl` still shows. Every desk email links to the request page (`/requests/{id}`); a story request also links to the story. Event and needed-by times follow the pub-date convention (newsroom time encoded as UTC).

**Video edit requests** (`VIDEO`, `docs/video-edit-requests.md`): every visual-request email labels the type "Video edit" (`Visuals Request (Video edit): {slug}`; the prefix is unchanged, so inbox rules still match). A standalone Video edit with no description takes its subject from the suggested headline instead (`requestDisplayName()`). With no description, the "What's needed" (or "You asked for") row is left out, since the "Suggested headline" row shows the headline; the previous assignee's "reassigned" email, which has no video rows, uses the headline as "What's needed". The desk, assignee, Notify on assignment, requester and editor emails add the Video edit rows after "What's needed": suggested headline and description, shot by (the requester, or "Not the requester. Credit: …" with "Permission: Written permission confirmed" and the online video link), publish with story, evergreen, and the footage folder (`videoEditRows()`). The previous assignee's "reassigned" email doesn't. A VIDEO request filed before these fields existed shows none of them. While footage uploads are on, the same emails end with an uploads line (`footageSummary()` / `footageLine()` in `src/lib/visual-uploads.ts`): `Uploaded footage: 3 files, 12.4 GB` for finished files, or `Footage: being uploaded to the request page` when the request was filed with files queued (the desk email, sent at filing before any upload starts) or only unfinished uploads exist.

Code: `src/lib/visual-desk-routing.ts` (`deskRecipients()`, `validateEmailList()`; pure and mail-free), `src/lib/visual-notifications.ts` (`visualRequestEmail()`), and `src/lib/visual-desk-routing-server.ts` (`notifyVisualDesk()`, which reads the table); specs in `docs/visual-requests-slice-2.md` and `docs/visual-requests-slice-3.md` §14.

### Requester and editor emails: declined and delivered

When a request is **declined** or **delivered** (`PATCH /api/visuals/[id]`), its requester and its editor (if it has one) each get one email, fire-and-forget after the change is saved:

- Declined: `Visuals Request declined (Photo): {slug}`, with who declined it, the reason, and "talk to the visuals desk or file a new request".
- Delivered: `Visuals Request delivered (Photo): {slug}`, with who delivered it, and the link to the finished work when one was given (`Finished work: …`, or `Published video: …` on a Video edit; `deliveredUrl`, added in the Mark delivered dialog). A standalone delivered request adds a nudge to attach it to a story. Adding or fixing the link later sends nothing.

Both list the request's links under what was asked for, in the same format and with the same href rule as the desk email. A standalone request's subject uses the start of its description, like the desk email. Both link to the request page and, for a story request, the story. The editor's copy has the same subject but reads "A photo request you're the editor on was …" and names the requester ("What's needed" and "Requested by" rows in place of "You asked for"). Each recipient must pass `notifiableEmail()`, and nothing is sent to whoever made the change. An editor who is also the requester, or shares their address, gets the requester's email only. Assigning sends its own emails (next section). Nothing is sent on release, start, or cancel. Code: `outcomeNoticeRecipients()` / `requesterNoticeEmail()` in `src/lib/visual-notifications.ts`, sent by `notifyRequesterOfOutcome()` in `src/lib/visual-requester-notify-server.ts`. To test locally, the requester and editor need `isStaff = true` (see below).

**The editor** (`Visual.editorId`, optional) is set in the request form's Editor picker: prefilled with the story's first EDITOR assignment for a story request, blank for a standalone one, and editable later under "Edit details" with the same permission and finished-request lock as the other details. A new editor must exist and be active (`canBeRequestEditor()`).

### Assignment emails: assign, claim, reassign

When a request gets a new assignee (`PATCH /api/visuals/[id]`: the desk assigns it, someone claims it, or the desk reassigns it), up to four people and the Notify on assignment list are emailed, fire-and-forget after the change is saved:

| Who | Subject | Says | Skipped when |
|---|---|---|---|
| New assignee | `Visuals Request assigned to you (Photo): {slug}`, or `Visuals Request URGENT assigned to you (Photo): {slug}` for urgent requests | Who assigned it, the slug and budget line, then type, priority (always shown), what's needed, event, location, needed-by, links, notes and the requester | They assigned it to themselves (a claim) |
| Requester | `Visuals Request assigned (Photo): {slug}` | Who has it ("Sam Okafor assigned your photo request to Beth Nakamura", or "Beth Nakamura picked up your photo request" for a claim) and what they asked for | They made the change, they're the new assignee, or they're the previous assignee (their "reassigned" email already says who has it) |
| Editor | `Visuals Request assigned (Photo): {slug}` | The requester's email, worded for the editor ("Sam Okafor assigned a photo request you're the editor on to Beth Nakamura") and naming the requester | The requester's rules, and also when they're the requester (one email) |
| Previous assignee, on a reassign only | `Visuals Request reassigned (Photo): {slug}` | Who it went to, and that no action is needed | They made the change |
| **Notify on assignment** list (one email to everyone left on it) | `Visuals Request assigned (Photo): {slug}` | Who has it and who assigned or claimed it ("Beth Nakamura claimed a photo request"), what's needed, requester, editor | Per address: it belongs to the person who made the change (their Person email or login email), or it already gets one of the emails above |

All of them link to the request page and, for a story request, the story. The assignee's email also names the editor. **The desk note** (`Visual.deskNote`, set with the assignment on the request page) is the first row of the assignee, requester, editor and Notify on assignment emails, as "Desk note: …", HTML-escaped with newlines as `<br>`, and left out when empty; the previous assignee's email doesn't carry it. The sender re-reads the row, so a note saved in the same PATCH as the assignment is the one sent. Editing the note later sends nothing. A standalone request's subject uses the start of its description, like the others. Every person must pass `notifiableEmail()`, and the person who made the change is never emailed (compared by Person id, so an account with no linked Person never matches). No address gets two emails for one change: each is kept the first time it appears, in the order assignee, previous assignee, requester, editor, list. The sender re-reads the row and sends nothing if the assignee has changed again since. Nothing is sent on start or release; calendar invites are slice 4.

**The Notify on assignment list** is set at `/admin/visual-requests` (the fifth card, below the four desk types). It's stored as the `ASSIGNED` row of `VisualDeskRouting`, with the same validation and "last changed by" as the desk lists, but **no env fallback**: blank means nobody, and clearing it turns the email off. If reading the table fails, the send logs it and the list gets nothing for that change; the people above are still emailed. It covers every visual type.

Code: `assignNoticeRecipients()`, `assigneeNoticeEmail()`, `requesterAssignedEmail()`, `deskAssignedEmail()` and `previousAssigneeEmail()` in `src/lib/visual-notifications.ts`; `assignmentListRecipients()` in `src/lib/visual-desk-routing.ts`; sent by `notifyVisualAssignment()` in `src/lib/visual-assign-notify-server.ts`.

### Story-delete notices to visual assignees

When a story is deleted — by hand (`DELETE /api/stories/[id]`) or by the nightly purge (`/api/cron/purge-shelved`) — each assignee of an ASSIGNED or IN_PROGRESS visual on it gets one email, subject `Visuals Request: story deleted: {slug}`, listing their visuals: an ASSIGNED one was removed with the story; an IN_PROGRESS one was kept as an unplaced visual, and its line links to the request page where it can be attached to another story. Recipients follow the usual rule (active staff with an email, `notifiableEmail()`). The notices are read inside the delete transaction and sent only after it commits. The API route sends fire-and-forget; the cron awaits the sends and reports `notified` in its response, and still emails the assignees of already-deleted batches if a later batch fails.

A request with uploaded footage (not yet deleted) is kept, unplaced, whatever its status, so a mistaken story delete can't destroy the footage (`docs/video-edit-requests.md` decision 8). An ASSIGNED one's line then reads "the request was kept, with its uploaded footage, and is now unplaced" and links to the request page.

Code: `notifyVisualAssigneesOfStoryDelete()` in `src/lib/visual-notifications.ts`, fed by `settleVisualsForStoryDelete()` in `src/lib/story-delete.ts`.

### Footage deletion warning

Footage uploaded to a Video edit request is deleted 60 days after the request is delivered, declined or canceled (`docs/video-edit-requests.md` §8). The nightly cron (`/api/cron/purge-shelved`, only while uploads are on) emails a warning when the delete date is 7 days or less away:

- **Subject**: `Visuals Request footage deleted in 7 days (Video edit): {slug}` (the days left are counted, so a late run says "in 3 days", "in 1 day" or "today"). A standalone request uses its description or suggested headline, like the other emails.
- **Body**: the date (Pacific), the file count and size, and "open the request and choose Keep 30 more days", linking to `/requests/{id}?keep=1`. The link only opens the page, which points at the **Keep 30 more days** button; it never extends anything by itself, because mail scanners (Outlook Safe Links) open every link.
- **To**: the assignee, if they pass `notifiableEmail()`; otherwise the Video desk list (`deskRecipients("VIDEO", …)`, the saved Video card or `VISUAL_REQUEST_EMAILS_VIDEO`).
- `footageWarnedAt` is set only after the send succeeds. A failed send, or a request with nobody to send to, is listed in the cron response's `footage.warnFailed` (with the request id) and logged as `[footage] warning not sent for request …`, and is tried again the next night. The purge doesn't wait for a warning: footage is deleted on its date either way.
- Keep 30 more days (the assignee or an elevated role) moves the date to 30 days past the later of now and the current date and clears `footageWarnedAt`, so the warning goes out again before the new date. No limit on how often.

Code: `footageWarningRecipients()` / `footageWarningEmail()` in `src/lib/visual-notifications.ts`, sent by `runFootageRetention()` in `src/lib/footage-retention-server.ts`.

## Key Files

| File | Purpose |
|------|---------|
| `src/lib/email.ts` | Nodemailer transport; `sendEmail(params)` function |
| `src/lib/notifications.ts` | `notifyStoryUpdated()` — builds and sends story update emails |
| `src/lib/visual-desk-routing.ts` | Desk recipient resolution and list validation (pure) |
| `src/lib/visual-notifications.ts` | Email builders; `notifyVisualAssigneesOfStoryDelete()` — assignee notice when a story with assigned visuals is deleted |
| `src/lib/visual-desk-routing-server.ts` | `notifyVisualDesk()` — desk email when a visual is requested, reading `/admin/visual-requests` routing first |
| `src/lib/visual-requester-notify-server.ts` | `notifyRequesterOfOutcome()` — requester and editor emails when a request is declined or delivered |
| `src/lib/visual-assign-notify-server.ts` | `notifyVisualAssignment()` — assignee, requester, editor, previous-assignee and Notify on assignment emails when a request is assigned, claimed or reassigned |
| `src/lib/footage-retention-server.ts` | `runFootageRetention()` — the cron's footage steps, including the deletion warning |

## Local Testing

Use [Mailpit](https://mailpit.axllent.org/) (`brew install mailpit`, then `mailpit`) or [MailHog](https://github.com/mailhog/MailHog) to capture emails without delivering them. Both listen for SMTP on `localhost:1025` and show the inbox at http://localhost:8025:

```bash
docker run -d -p 1025:1025 -p 8025:8025 mailhog/mailhog
```

```env
SMTP_HOST=localhost
SMTP_PORT=1025
```

Open http://localhost:8025 to view captured emails.

**Seeded people aren't staff.** Every notification recipient must pass `notifiableEmail()` (active, `isStaff: true`, with an email), and `prisma/seed.ts` creates people with `isStaff` false. To test story-update, comment, story-delete, requester or assignment emails locally, set `isStaff = true` (and an email) on the assignee first, e.g. in Prisma Studio or with `UPDATE "Person" SET "isStaff" = true WHERE id = '...'`. The visual-request desk email and the Notify on assignment list are unaffected: their recipients come from `/admin/visual-requests` or the `VISUAL_REQUEST_EMAILS_*` variables, not from people.

## Server Requirements

The server must have a local postfix relay configured and running on `SMTP_HOST:SMTP_PORT`. The relay handles TLS and authentication to the upstream mail server. No credentials are needed in the app — the relay trusts the server's IP.

On the Oregonian deployment, the relay forwards to `relay-aws.advancelocal.net`.
