# Video edit requests and footage uploads

Source: Teresa (video editor) and Elliot, Dec 7–10. Builds on [`visual-requests-slice-3.md`](visual-requests-slice-3.md). Replaces the video team's SharePoint intake list. Status: approved Dec 22 (decisions recorded in §12). PR A (stages 1–4) merged and deployed. PR B (uploads): stages 5–6 (schema, pure core, permissions, server routes) merged and deployed with uploads off; the stage 6b App Proxy smoke test passed in production Dec 29 (§11); stage 7 (upload UI) approved Dec 29; stage 8 (retention, go-live) built, in review.

## Goal

1. **Shooting video stays a normal request.** "Request a visual" is the catch-all, and photographers shoot video too. A hint under Type says so. Photo is not relabeled.
2. **`VIDEO` becomes "Video edit"** in request contexts (the enum value stays `VIDEO`). Footage already exists, and the reporter wants the video team to edit it.
3. **Video edit fields** on the request form, request page and emails (§2).
4. **A delivery link for every type**: "Link to the finished work" when a request is marked delivered (§4).
5. **Footage uploads** (§5–§8): resumable, large, authenticated download only, deleted 60 days after the request closes. They're behind a server setting (`VISUAL_UPLOAD_DIR`), so items 1–4 can ship first.

## Reverses an earlier decision

Slice 1 (Out of scope, and decision 4) and the decision log recorded **"File uploads — decided against"**: data was attached by link only. **Reversed Dec 22.** The video team needs footage uploads: reporters' phone and camera files often aren't anywhere shareable, and the SharePoint list asked them to upload too. Advance added dedicated storage for it (§5). Links stay for everything else, `links` keeps its "never file uploads" rule, and uploads attach only to Video edit requests (decision 3).

## Out of scope

Archiving footage to S3 (described in §8 as a later option, not built); uploads on Photo, Graphic or Map requests; transcoding, previews or thumbnails; YouTube publishing; virus scanning (§7, Security); slice 4 items (calendar invites, filing confirmation).

## Repo conventions (unchanged)

Pure-function vitest tests only. Mutating routes call `checkWriteLimit()` and `requireJSON()` (except tus chunk requests, §6). Client fetches go through `apiPath()`. Every route sets `dynamic = 'force-dynamic'`. Status rules live in `visual-statuses.ts`, permissions in `visual-requests.ts`. Schema changes are additive: nullable columns plus one new table, applied with `npx prisma db push`.

## 1. "Video edit" label and the Type hint

- `src/lib/visual-types.ts` gains `REQUEST_TYPE_LABELS` (`VIDEO: "Video edit"`, the others unchanged) and `visualTypeLabel(type, status)`. A PLANNED credit keeps `VISUAL_TYPE_LABELS` ("Video"); any other status gets the request label.
- **Why two labels:** "Add Visual" (PLANNED credits on the story page and the New Story form) still uses `VIDEO` to note that video coverage exists, which is the `VIDEOS_ENABLED=false` substitute in CLAUDE.md. "Video edit" would be wrong there.
- Request contexts switch to the request label: the `VisualRequestForm` Type select, dashboard chips and rows (`RequestsView`, `RequestRow`), `RequestDetail`, request rows in `VisualSection`, the `/admin/visual-requests` card title, and every visual-request email via `typeLabel()` in `visual-notifications.ts`.
- Subjects become `Visuals Request (Video edit): SLUG`. The "Visuals Request" prefix is unchanged, so the desk's inbox rules still match, and the prefix test covers the new label.
- Under the Type select, for every type: muted hint "Photographers shoot video too when it makes sense."

## 2. Video edit fields

Shown only when Type is Video edit. All are new nullable columns on `Visual`; other types leave them null.

| Field (form label) | Column | Rule |
|---|---|---|
| Suggested headline | `videoHeadline String?` | required, trimmed, max 100 (YouTube's title limit) |
| Suggested description | `videoDescription String?` | required, trimmed, max 5,000 (YouTube's limit) |
| Did you shoot the video? | `videoShotByRequester Boolean?` | required yes/no |
| Who should we credit? (person or organization) | `videoCredit String?` | required when No, max 200 |
| Where is the video? | `videoSourceUrl String?` | optional when No, `parseDataUrl` (https). Hint: "If it's online, paste the link and we'll download it." Example in the hint: YouTube or Facebook |
| We have written permission to use this video. (checkbox) | `videoPermission Boolean?` | must be checked when No |
| Publish with the story? | `videoWithStory Boolean?` | required yes/no |
| Evergreen? | `videoEvergreen Boolean?` | required yes/no |
| Footage folder link | `footageUrl String?` | optional, `parseDataUrl`. Hint: "A OneDrive or SharePoint folder. You can use the FOOTAGE TO EDIT folder." The folder name links to the FOOTAGE TO EDIT SharePoint URL from the brief, rendered only after `linkHref()` passes |
| Upload footage | `VisualFile` rows (§5) | only when uploads are enabled |

**Footage rule:** at least one of a footage folder link, uploaded files (or files queued to upload, see below), or "Where is the video?" (No branch only).

**Answering Yes** clears the No-branch columns (credit, source link, permission) to null, so stale values can't linger.

**Existing fields, relabeled by hints only when Type is Video edit** (no new columns):

- Editor: the words editor. Hint "Words editor."
- Assignee: the video editor. No form change, since the desk assigns.
- Needed by: "Expected publish date" as the hint.
- Notes: the prioritization timeline. Hint "Timeline and priority: when should it run, and how urgent is it?"
- "What do you need?" is **optional for Video edit** (decision 2). It's still required for every other type.
  - Hint: "Optional: anything about the edit itself, such as length or vertical for social."
  - When it's blank, everything that names a request falls back to the suggested headline: the standalone subject, the dashboard row, and the request page title line.
  - Emails leave out the "What's needed" row when it's blank, since the "Suggested headline" row already shows the headline (changed at stage 4 review, Dec 22). The exception is the previous assignee's "reassigned" email, which has no Video edit rows, so its "What's needed" falls back to the headline.
  - One pure helper, `requestDisplayName(v)` in `visual-requests.ts`, returns the description, else the headline, else "Video edit request". `requestName()` and `visualRequestEmail()` in `visual-notifications.ts`, plus `RequestRow` and `RequestDetail`, use it.
  - A Video edit can't end up with neither, because the headline is required.
- Links stay available for every type (decision 4).

**One pure validator**, `videoEditProblems(input)` in `visual-requests.ts`. It returns per-field errors and is used in three places:

- `requestVisualSchema`'s `superRefine` (on filing).
  - `description` becomes `z.string().trim().max(500).optional()` at the field level.
  - The refine requires it (message "Describe what you need") for every type except VIDEO.
  - A blank description on a VIDEO request is stored as null.
- The PATCH route, against the merged state (existing row + body), so an edit can't break the rule.
- The form, for inline errors before submit.

It takes `{ type, videoHeadline, …, footageUrl, fileCount, filesQueued }`. `fileCount` is the number of completed or uploading `VisualFile` rows (PATCH). `filesQueued` is a filing-body boolean meaning "the form will upload files after this POST". The server accepts it only when uploads are enabled.

**Older VIDEO requests** (filed before this change) have none of the fields. The PATCH runs the validator only when the body changes `type` to VIDEO or sends any video field. A legacy VIDEO request can therefore still be assigned, started and delivered, but saving "Edit details" on one asks for the fields. On deploy, count them first (§11).

**Type changes:**

- Changing away from VIDEO nulls the video columns. It also requires a description if there isn't one: the merged-state check gives 400 "Describe what you need".
- That change is refused with 409 "Remove the uploaded footage first" while non-deleted files exist.
- Changing *to* VIDEO requires the fields.

**Schema and API:**

- Fields go in `visualRequestDetails` (`validations.ts`), so both POST routes and the PATCH accept them.
- `visualRequestCreateData()` maps them.
- `GET /api/visuals/[id]` returns them.
- `GET /api/visuals` (the dashboard list) adds only `videoHeadline`, shown on the row's second line for Video edit. The credit and permission stay off the list, like `notes`.

**Request page:** a "Video edit" block after the description, with these rows:

- Suggested headline
- Suggested description (keeps its line breaks)
- Shot by: "the requester", or "Not by the requester: credit X", plus "Written permission confirmed"
- Video link (re-checked with `linkHref`)
- Publish with story: Yes/No
- Evergreen: Yes/No
- Footage folder

"Edit details" reuses the form, with the fields prefilled.

## 3. Emails

All builders in `visual-notifications.ts` stay pure and tested.

- **New `videoEditRows(v)`**: the §2 rows, in the order above, plus "Uploaded footage: N files, 12.4 GB" when files exist, or "Footage: being uploaded to the request page" when the request was filed with `filesQueued` and none have finished. Empty for other types.
- Added to `requestDetailRows()`. That covers the **desk** email, the **assignee** email and the **Notify on assignment** email, since all three share it.
- Added to the **requester and editor** emails ("assigned", "declined", "delivered") after their existing rows.
- The previous-assignee "reassigned" email doesn't include them, matching how it already leaves out the desk note.
- The desk email is still sent at filing. It does not wait for uploads (decision 6).
- Routing: Video edit uses the `VIDEO` desk list (`deskRecipients("VIDEO", …)`).
  - On PR A's deploy, an admin saves the Video card at `/admin/visual-requests` as **Teresa only**, removing `visualrequests@oregonian.com` from it (decision 11). Her new distribution list replaces her address later, from the same card.
  - Saving the card overrides `VISUAL_REQUEST_EMAILS_VIDEO`. The env var stays as the fallback only; clearing the card would send to it again.

## 4. Delivery link, all types

- Column `deliveredUrl String?`, validated with `parseDataUrl`.
- **Mark delivered** on `RequestDetail` opens a small dialog with an optional field. The label is "Link to the finished work", or "YouTube or published video link" for Video edit (`deliveredLinkLabel(type)`). The PATCH sends `{ status: "DELIVERED", deliveredUrl }`.
- `updateVisualSchema` accepts `deliveredUrl` only with `status: "DELIVERED"` or on a DELIVERED row (a refine, like `declineReason`).
- **Adding or fixing it later** (decision 7): an "Add/Edit finished link" button on a DELIVERED request for the assignee or an elevated role. It's a new `deliveredLink` action in `canActOnVisual` and a button in `availableVisualActions`. It's exempt from the finished-request lock, like attach. It sends no email.
- **Shown** on the request page as "Finished work" (or "Published video"), re-checked with `linkHref`.
- **In the delivered email** to the requester and editor, as a row with the same label. Left out when blank.

## 5. Uploads: storage, settings and schema

**Storage:**

- Advance's dedicated 74 GB ext4 volume (LVM, can be grown), mounted at `/srv/newsbudget`, owned by `apache`, persistent in fstab.
- `VISUAL_UPLOAD_DIR=/srv/newsbudget/uploads`. Files live under `<dir>/<visual id>/<file id>`, plus the tus store's small `.json` sidecar per file.
- **It is not part of any app backup.** `pg_dump` covers the database only. The request page says "Keep your originals until the request is delivered."
- **The app never creates `VISUAL_UPLOAD_DIR` itself**, only the per-request subfolders. The `uploads` folder lives *on* the volume, so if the volume isn't mounted, the folder doesn't exist and uploads refuse. Without this, an unmounted volume would let uploads silently fill the root disk.

**Settings** (runtime env, never `NEXT_PUBLIC_`, read by `uploadConfig(env)` in a new pure `src/lib/visual-uploads.ts`):

| Variable | Default | Meaning |
|---|---|---|
| `VISUAL_UPLOAD_DIR` | unset | Unset, or a folder that's missing or unwritable: uploads off (logged once) |
| `VISUAL_UPLOAD_MAX_FILE_GB` | 5 | per file |
| `VISUAL_UPLOAD_MAX_REQUEST_GB` | 20 | per request, counting files still uploading at their declared size |
| `VISUAL_UPLOAD_MIN_FREE_GB` | 10 | refuse a new upload if free space minus its size would fall below this |
| `VISUAL_UPLOAD_MAX_FILES` | 50 | per request (the brief says up to about 40) |
| `VISUAL_UPLOAD_CHUNK_MB` | 16 | client chunk size (§6) |

- Being a server setting, uploads can be turned on with a restart, no rebuild.
- The client learns the setting from `GET /api/visuals/uploads/config`: `{ enabled, maxFileBytes, maxRequestBytes, maxFiles, chunkBytes }`. The new `useUploadConfig()` hook reads it.
- Vercel previews never set the folder, so uploads are off there.

**Table** (additive):

```prisma
// Footage uploaded to a Video edit request. The file is on disk at
// <VISUAL_UPLOAD_DIR>/<visualId>/<id>; `filename` is display-only, never a path.
model VisualFile {
  id           String    @id @default(cuid())   // also the tus upload id's last segment
  visual       Visual    @relation(fields: [visualId], references: [id], onDelete: Cascade)
  visualId     String
  filename     String                            // original name, sanitized for display/download
  contentType  String?                           // as the browser reported; never used when serving
  size         BigInt                            // declared Upload-Length (files exceed 2^31)
  status       String    @default("UPLOADING")   // UPLOADING | COMPLETE
  uploadedBy   Person?   @relation("visualFilesUploaded", fields: [uploadedById], references: [id], onDelete: SetNull)
  uploadedById String?
  createdAt    DateTime  @default(now())
  completedAt  DateTime?
  deletedAt    DateTime?                         // set by the retention purge; the row stays as a record
  @@index([visualId])
}
```

- `BigInt` doesn't serialize to JSON. API selects convert it with `Number()`, which is safe far beyond 20 GB.
- **Retention columns on `Visual`:**
  - `footageDeleteAfter DateTime?`: set on the transition to DELIVERED, DECLINED or CANCELED when the request has files.
  - `footageWarnedAt DateTime?`
  - `footageDeletedAt DateTime?`
- All three are genuine instants and are shown with `formatTimestampPacific`, not `formatPubDate`.

**Permissions** (pure, in `visual-requests.ts`, tested):

| Action | Who | When |
|---|---|---|
| `upload` | requester, editor, assignee, elevated | Video edit, status REQUESTED, ASSIGNED or IN_PROGRESS, uploads enabled |
| `downloadFootage` (one file, or Download all) | requester, editor, assignee, elevated (decision 5) | files not yet deleted |
| `deleteFile` | the uploader, the assignee, elevated | while not terminal |
| `extendFootage` | the assignee, elevated | terminal with `footageDeleteAfter` set and footage not yet deleted |

**Footage is narrower than the request.** The request itself stays readable by any signed-in user, but only the four roles above can download its footage.

- **Video team members need an elevated role, or to be the assignee, to download footage.** Before PR B goes live, check that every video editor's account is elevated (`/admin/users`). Otherwise an unassigned request's footage can't be opened by the team until someone is assigned.
- Everyone else sees the file list (names, sizes, who uploaded each) without download links, and the note "Footage can be downloaded by the requester, editor, assignee and the desk."
- The download and zip routes return 403 for anyone else.
- `canActOnVisual(..., "downloadFootage")` follows the same pure pattern as the other actions, and the request page's buttons come from `availableVisualActions`.

## 6. Resumable chunked uploads

**Library: tus** ([tus.io](https://tus.io), an open resumable-upload protocol). The client is `tus-js-client`. The server is `@tus/server` plus `@tus/file-store`. Zip downloads use `archiver` (§7).

Why tus:

- **Chunk size is a client setting** (`chunkSize`), which is exactly what the unknown App Proxy limit calls for. Each chunk is its own HTTP request.
- **A cut-off request loses little.** `@tus/file-store` streams each chunk to disk as it arrives. If App Proxy kills a request at 80 seconds, the bytes already received are kept. The client asks the server for the offset (HEAD) and resumes from there, with retry and backoff (`retryDelays`).
- **It survives reloads.** `tus-js-client` stores a fingerprint per file in `localStorage`. Re-adding the same file on the request page resumes it instead of starting over.
- **It works with the App Router:** `@tus/server` 2.x has `handleWeb(Request) → Response`, so it runs in a route handler with no custom server.
- **It streams to disk**, never buffering a whole file in memory.
- **S3 is an option later:** `@tus/s3-store` exists, which keeps §8's S3 idea open.

Alternatives:

- **Uppy:** a full UI kit on top of tus. Heavy, and it brings its own look. We only need tus-js-client and our own small list UI.
- **Resumable.js / flow.js:** unmaintained.
- **Hand-rolled chunked PUTs:** we would reimplement offset negotiation, resume and retries that tus already has.

**Chunk size:** 16 MiB by default (`VISUAL_UPLOAD_CHUNK_MB`).

- At 2 Mbps upstream (a weak phone hotspot), a 16 MiB chunk takes about 67 seconds, inside the assumed ~80-second cutoff.
- On office networks it takes a second or two.
- A 5 GB file is about 320 requests, a negligible overhead.
- If App Proxy turns out to allow more, raise the setting. No code change.

**Route:** `src/app/api/visuals/uploads/[[...path]]/route.ts` (POST, HEAD, PATCH, DELETE, OPTIONS) delegates to one `@tus/server` instance after our own checks.

- **It must be excluded from the auth proxy matcher** (`src/proxy.ts`). Next 16's proxy buffers request bodies and **silently truncates them at 10 MB** (`proxyClientMaxBodySize`, checked in `node_modules/next/dist/server/body-streams.js`), which would corrupt every chunk above that size. Raising the limit instead would buffer every chunk in memory.
- So the route does its own auth: a session via `getServerSession`, rejecting a `revoked` token the same way `proxy.ts` does, and returns 401 otherwise.
- **POST (create):**
  - Parse `Upload-Metadata` with a pure `parseTusMetadata()`: `visualId`, `filename`, `filetype`.
  - Require `Upload-Length`. Deferred length is refused.
  - Check `upload` permission, the file and request limits, the file count, and free space (`fs.statfs`).
  - The limit math is one pure `uploadAllowed({ size, requestBytes, fileCount, freeBytes, reservedBytes, limits })`, where `reservedBytes` is the unfinished remainder of other in-progress uploads.
  - Then the tus `namingFunction` returns `<visualId>/<cuid>`, and `onUploadCreate` inserts the `VisualFile` row.
  - `checkWriteLimit()` applies to creates only.
- **PATCH and HEAD (chunks):**
  - Look up the `VisualFile` row by id. Only its uploader may continue it.
  - Refuse if the request has since reached a terminal status.
  - No write limit: a 5 GB file is hundreds of PATCHes.
- **`onUploadFinish`** sets `status: COMPLETE` and `completedAt`.
- **DELETE** (tus termination) cancels an unfinished upload and removes its row.
- **URL ids:** the upload id contains a `/`, so `generateUrl` / `getFileIdFromRequest` base64url-encode it, following the tus docs' nested-folder pattern.

**Client:**

- **On the request page**, a "Footage" section has:
  - an uploader (file picker plus drag-and-drop, multiple files)
  - per-file progress, speed and a cancel button
  - three files uploading at a time
  - a `beforeunload` warning while uploads are running
- **On the filing form**, Video edit with uploads enabled shows "Upload footage" (pick files).
  - Files are queued.
  - "Request visual" POSTs with `filesQueued: true`, then uploads the queue in the form, with progress, before navigating to the request page.
  - If the tab closes mid-upload, the request exists. Its page shows "Some footage didn't finish uploading. Add the same files here to resume."
- **Unfinished uploads are cleaned up** after 7 days without progress by the nightly cron (§8).

## 7. Downloads

- **Only through authenticated routes. Never a public URL**, and nothing is served from `public/` or by Apache directly.
- Both download routes require `downloadFootage` (§5) and return 403 otherwise.
- **`GET /api/visuals/[id]/files/[fileId]`**: one completed file.
  - Sent as `Content-Type: application/octet-stream` and `Content-Disposition: attachment` with an RFC 5987 `filename*` from a pure `contentDisposition(filename)`.
  - Never inline, so an uploaded `.html` or `.svg` can't run in the app's origin. `nosniff` is already set globally.
  - **Supports `Range`**, so browsers and download managers can resume a large download that gets cut.
  - **No `Content-Length`** (accepted at stage 6 review, Dec 29). Next 16 strips it from every route handler's response and sends the body chunked, so browsers show the download without a total size or time left. Range, `Content-Range` and resuming still work (tested with `curl -C -`).
    - *Later option, not built:* Apache `mod_xsendfile`. The route would check `downloadFootage` as now, then answer with an `X-Sendfile` header naming the file, and Apache would send it itself with `Content-Length` and Range. Needs the module installed and `XSendFilePath /srv/newsbudget/uploads` set on or-newsutil2.
  - The file is read from `<dir>/<visualId>/<fileId>`, built only from database ids, never from the filename.
- **`GET /api/visuals/[id]/files/zip`**: "Download all", a streamed zip.
  - Uses `archiver` in **store mode** (no compression: video doesn't compress, and store mode keeps the server's CPU idle).
  - **ZIP64 is automatic, not forced** (stage 6 review, Dec 29): archiver adds it where an entry's size or the archive's offsets pass 4 GB. Forcing it broke macOS's Archive Utility for any archive with an entry of 2 GB or more; with automatic ZIP64, Archive Utility, `ditto` and `unzip` all open archives over 4 GB.
  - **Known edge case, accepted:** a single file between 4 and 5 GB makes an archive Archive Utility (double-click on a Mac) won't open, because a streamed entry that size records its size only after the data. `unzip`, 7-Zip and The Unarchiver open it, and per-file download always works. Setting `VISUAL_UPLOAD_MAX_FILE_GB` below 4 would remove the case.
  - Entry names come from a pure `zipEntryNames(files)`: strips paths, and turns duplicates into "clip (2).mp4".
  - A streamed zip has no `Content-Length` and can't be resumed. Decision 9 covers the risk.
- **`DELETE /api/visuals/[id]/files/[fileId]`**: removes a completed file (`deleteFile` permission).
- **Security notes:**
  - Any file type is accepted, since footage arrives as `.mov`, `.mp4`, `.MTS`, `.insv`, `.braw` and more. That's safe because files are only ever downloaded, never rendered.
  - No virus scanning. The video team opens files in editing software, the same as from SharePoint today.

## 8. Retention

All dates come from pure, tested helpers in `visual-uploads.ts`:

- `FOOTAGE_RETENTION_DAYS = 60`, `FOOTAGE_WARNING_DAYS = 7`, `FOOTAGE_EXTENSION_DAYS = 30`.
- `footageDeleteAfter(closedAt)` is `closedAt + 60 days`.
- `extendedDeleteAfter(current, now)` is `max(current, now) + 30 days`.
- `footageWarningDue(row, now)` and `footagePurgeDue(row, now)` decide the selections below.

**Set on close:** the PATCH that moves a request to DELIVERED, DECLINED or CANCELED sets `footageDeleteAfter` in the same guarded write, when the request has any non-deleted files. Uploads are already refused from then on, so no file can arrive later without a date.

**Nightly cron**, added to the existing `/api/cron/purge-shelved` after its current steps. It's skipped entirely when uploads are off.

1. **Warn:** `footageDeleteAfter ≤ now + 7 days`, `footageWarnedAt` null, `footageDeletedAt` null.
   - Email the assignee, or the Video desk list (`deskRecipients("VIDEO", …)`) if unassigned.
   - Subject `Visuals Request footage deleted in 7 days (Video edit): SLUG`. The body gives the date, the file count and size, and a link to the request page.
   - Set `footageWarnedAt` only after the send.
   - A failed send is listed in the cron's response (`footage.warnFailed`, with the request id) and logged, so email trouble is visible. The purge doesn't wait for a warning: if email keeps failing, footage is still deleted on its date rather than filling the volume (stage 5 review, Dec 29).
2. **Purge:** `footageDeleteAfter ≤ now`, `footageDeletedAt` null.
   - Remove `<dir>/<visualId>/` from disk.
   - **Then** set `deletedAt` on its file rows and `footageDeletedAt` on the request.
   - If the disk removal fails, nothing is marked, so the next night retries.
   - The request record and the file list stay: the page shows "12 files, deleted Feb 21".
3. **Stale uploads:** `UPLOADING` rows with no progress for 7 days. Remove the partial file and the row.
4. **Orphans:** folders under `VISUAL_UPLOAD_DIR` whose request no longer exists, which happens after an admin delete or a story delete. Remove them.
   - Only folder names that are valid cuids are touched.
   - Nothing outside `VISUAL_UPLOAD_DIR` is touched.

The response gains `footage: { warned, warnFailed, purged, staleUploads, orphans }`. The sends are awaited, as the cron already does.

**"Keep 30 more days":**

- The warning email links to the request page with `?keep=1`, which scrolls to the footage block and highlights the **Keep 30 more days** button.
- **The link never extends anything by itself.** Outlook's Safe Links and other mail scanners open every link in an email, so a GET that changed data would extend every request automatically.
- The button POSTs to `/api/visuals/[id]/footage/extend` (`extendFootage` permission, `checkWriteLimit`, `requireJSON`). That sets the new date and clears `footageWarnedAt`, so the warning goes out again 7 days before the new date.
- There's no limit on how many times it can be extended (decision 10).

**Request page:**

- Before close: "Footage is kept for 60 days after this request is delivered, declined or canceled."
- After close: "Footage will be deleted on Feb 21, 2027," plus the Keep button for those allowed.
- After the purge: "Footage was deleted on Feb 21, 2027."

**Story delete** (decision 8): REQUESTED and ASSIGNED requests are deleted with their story today. A request with uploaded footage is **unplaced instead**, like IN_PROGRESS, so a mistaken story delete can't destroy 20 GB of someone's footage. `partitionVisualsForStoryDelete` takes a `hasFiles` flag per row, and `settleVisualsForStoryDelete` selects it.

**Later option, not built: archive to S3 instead of deleting.**

- At the purge step, files would be copied to an S3 bucket (for example Glacier Instant Retrieval or Deep Archive) and `VisualFile` would gain `archivedKey`.
- The request page would offer "Restore" or a signed time-limited download, still behind the app's auth.
- `@tus/s3-store` would also allow uploading straight to S3 later, retiring the local volume.
- Needs: a bucket and IAM credentials from Advance, a lifecycle policy, and a decision on how long archives live.
- Nothing in this spec blocks it: the purge step is the one place to change.

## 9. Tests (pure only)

- **`visual-requests.test.ts`:**
  - `videoEditProblems`, Yes branch: headline, description and the yes/no answers required; No-branch columns ignored and cleared.
  - **No branch:** credit required; permission checkbox must be true (false and missing both rejected); source link optional but must pass `parseDataUrl`.
  - Footage rule: folder link alone, files alone, `filesQueued` alone, source link alone (No only), and none of them, which fails.
  - Length limits.
  - Description: optional for VIDEO (blank and missing both pass), required for every other type.
  - `requestDisplayName`: description, then headline, then the fallback text.
  - Other types ignore every video field.
  - PATCH merge cases: a legacy VIDEO row edited without video fields passes; changing type to VIDEO requires the fields; changing away is blocked by files.
  - The `upload`, `deleteFile`, `extendFootage`, `deliveredLink` and `downloadFootage` permission matrices by role and status. For `downloadFootage`, the requester, editor, assignee and an elevated role are allowed; another producer, a VIEWER and an unlinked account are refused; and a deleted file is refused for everyone.
  - `availableVisualActions` gains the delivered-link button.
  - `partitionVisualsForStoryDelete` with `hasFiles`.
- **`validations.test.ts`:**
  - The schema with video fields, and `filesQueued` refused when uploads are off.
  - `requestVisualSchema`: a VIDEO request with no description is accepted and stores null; a PHOTO request with no description is rejected with "Describe what you need".
  - `deliveredUrl` only with DELIVERED, and https only.
- **`visual-types` (new test file, or inside `visual-requests.test.ts`):** `visualTypeLabel` for PLANNED vs request statuses.
- **`visual-notifications.test.ts`:**
  - Video rows in the desk, assignee, Notify on assignment, requester and editor emails, and absent from "reassigned" and from other types.
  - Both branches of "Shot by", with escaping.
  - The uploads line in both states.
  - The delivered email's finished-work row: present, absent, and the Video edit label.
  - The footage warning email: recipient fallback to the desk list, date, size.
  - The subject prefix, including "Video edit".
  - The headline fallback when the description is blank: the standalone subject. "What's needed" is left out of the emails with Video edit rows and falls back to the headline only in the "reassigned" email.
- **New `visual-uploads.test.ts`:**
  - `uploadConfig` defaults, overrides, and bad values ignored.
  - `uploadAllowed`: each limit at the boundary, free space with reservations, the file count.
  - `parseTusMetadata`.
  - `contentDisposition`: quotes, non-ASCII, path separators.
  - `zipEntryNames`: duplicates, paths stripped.
  - Retention dates: delete-after, extension from before and after the current date, warning due, purge due, and already-warned or deleted rows excluded.
  - Orphan folder selection: cuids only.

## 10. Proposed stages

Each stage ends with `npx tsc --noEmit`, `npm test`, `npm run lint` and `npm run build` green, and **a stop for review**. Nothing is committed without a go-ahead. `gh pr list --state open` is run before each stage, because of the shared files.

**PR A: Video edit fields and the delivery link (stages 1–4).** No uploads code. It can deploy and go live on its own.

- **Stage 1: pure core and schema.**
  - The `Visual` video columns and `deliveredUrl`, applied with a local `db push`.
  - `REQUEST_TYPE_LABELS` and `visualTypeLabel`.
  - `videoEditProblems` (description optional for Video edit), `requestDisplayName`, and the `deliveredLink` permission and button.
  - Schema fields and refines.
  - Tests.
  - Review point: the validation rules and the permission matrix.
- **Stage 2: API.**
  - Both POST routes and the PATCH: video fields, the merged-state check, type-change rules, `deliveredUrl`.
  - GET detail and list selects.
  - Review point: route diffs. Manual: curl both branches and the delivered link.
- **Stage 3: UI.**
  - Conditional fields in `VisualRequestForm`, the Type hint, the FOOTAGE TO EDIT link.
  - The request page's Video edit block, the Mark delivered dialog, the finished-link button.
  - "Video edit" labels across the dashboard, story rows and the admin card.
  - Review point: the form and page in a browser, both branches.
- **Stage 4: emails and wrap-up.**
  - `videoEditRows`, the delivered-link row, tests.
  - Docs: CLAUDE.md Visual bullet, `email-notifications-setup.md`.
  - PR description draft.
  - Review point: Mailpit for each email.

**PR B: footage uploads (stages 5–8, with the 6b smoke test).** It deploys dark: nothing changes until `VISUAL_UPLOAD_DIR` is set. Stages 5–6 are deployed early for the smoke test, either as their own PR (B1) or as a deploy of the branch, to be decided then.

- **Stage 5: pure upload core and schema.**
  - The `VisualFile` table and retention columns.
  - `visual-uploads.ts` (config, limits, metadata, disposition, zip names, retention dates, purge and orphan selection).
  - The upload, deleteFile, downloadFootage and extendFootage permissions, `filesQueued` in the validator, `hasFiles` in the story-delete partition.
  - Tests.
  - Review point: limits and retention math.
- **Stage 6: server routes.**
  - Install `tus-js-client`, `@tus/server`, `@tus/file-store` and `archiver`.
  - The tus route, the proxy matcher exclusion, the config endpoint, the file download (with Range), zip and delete routes.
  - Manual, locally: a 6 GB file refused, a 2 GB file uploaded, interrupted (kill the connection mid-chunk) and resumed; downloaded with Range; zipped with 3 files including a duplicate name.
  - Review point: the auth path outside the proxy.
- **Stage 6b: App Proxy smoke test, before stage 7.** PR B goes to production with stages 5–6 only, uploads off. There's no UI yet, so the routes are exercised with a script.
  - **The script:** `scripts/tus-smoke-test.mjs`. It uploads a test file through the App Proxy URL with tus, printing each chunk's time and status, can cut the upload off and resume it, and downloads the file back to compare SHA-256 hashes. Production has Microsoft pre-authentication in front, so a script can't sign in: it borrows a signed-in browser's cookies, passed in an environment variable (`SMOKE_COOKIE_HEADER`), never a password or a command-line argument.
  - **The steps, the cookie instructions and the questions for Luke** are in §11, "PR B, stage 6b: App Proxy smoke test".
  - Review point: the chunk timings and Luke's answers. Stage 7 starts only after this.
  - **Result (Dec 29): passed in production.** A 645 MB file in 16 MiB chunks: 34 PATCHes, the slowest 9.3 s. Interrupted at 80 MiB and resumed from the server's offset; the download's SHA-256 matched. No Apache changes were needed. Details in §11.
- **Stage 7: upload UI.**
  - The Footage section on the request page (upload, progress, resume, list, download, Download all, delete).
  - The filing form's queued uploads, the incomplete-upload message, the email uploads line.
  - Review point: the full flow in a browser, including reload-and-resume.
  - **As built (Dec 29, in review):**
    - `availableVisualActions` gains `upload` and `downloadAll`, on Video edit requests only. Per-file Download and Delete come from a pure `footageFileActions()`. Download all shows with two or more finished files.
    - `GET /api/visuals/[id]` returns `files` (deleted rows included) and the retention dates. An unfinished file also reports `receivedBytes` and `lastProgressAt`, read from the partial file on disk.
    - The resume fingerprint (`uploadFingerprint()`) includes the request id, so the same clip added to two requests isn't continued from the other request's upload.
    - "Some footage didn't finish uploading. Add the same files here to resume." is shown only to the uploader (only they can resume), for uploads not running in this tab that haven't moved for 2 minutes (`stalledOwnUploads()`), so an upload still going in another tab isn't called stopped.
    - Retries (`shouldRetryUpload()`): dropped connections (even when the browser reports offline), server errors, 423 and 429, for about 5 minutes. Not 503, 507 or other 4xx. A PATCH 409 (offset mismatch) is retried unless the request has finished.
    - Filing form: picked files are checked against the limits at once (`checkPickedFiles()`), filed with `filesQueued`, then uploaded in the form. When all finish, the form carries on as before: the standalone form opens the request page, and the story form closes on the story page with a "Footage uploaded" toast whose "View request" action opens the request page (stage 7 review). If any file fails or is canceled, the form stops with "Go to the request page".
    - The uploads line in emails counts finished files only (`footageSummary()`).
    - "Edit details" now passes the request's file count to the form, so a request whose only footage is uploads can be edited without a folder link.
    - Someone else's stuck unfinished upload can't be removed from the page: tus termination is uploader-only and file DELETE is finished-only. The stage 8 cron clears it after 7 days.
- **Stage 8: retention and go-live.**
  - The cron steps (warn, purge, stale, orphans), the extend endpoint and button, the dates on the page, the warning email, the story-delete unplacing.
  - Docs: CLAUDE.md, `.env.example`, `email-notifications-setup.md`, deploy notes.
  - The go-live checklist below.
  - Review point: a cron run against seeded dates in Mailpit (warn, extend, warn again, purge).
  - **As built (Dec 29, in review):**
    - `runFootageRetention()` (`src/lib/footage-retention-server.ts`) runs from the cron after its story steps, only while uploads are on (`footage: null` otherwise), and even if the story purge failed. Its failures never turn the cron into a 500. Response: `footage: { warned, warnFailed, purged, purgeFailed, staleUploads, orphans }`. `purgeFailed` is an addition to §8's shape, so a disk error is as visible as a mail error. Both failure lists are also logged (`[footage] …`).
    - **Warn:** to the assignee if `notifiableEmail()` passes, otherwise the Video desk list, so a request whose assignee has left still reaches someone. `footageWarnedAt` is set only after a successful send, and only if the date hasn't changed since it was read. The subject counts the days left ("in 7 days", or fewer after a missed night) instead of always saying 7.
    - **Purge:** per request, under the row lock that Keep also takes, the date is re-checked, then the folder is removed, then the rows are marked. A failed removal rolls back with nothing marked.
    - **Stale uploads:** judged by the partial file's modification time. **Orphans:** cuid-named folders directly under the upload folder whose request is gone.
    - **Setting the date on close:** in the PATCH's guarded write, plus a follow-up that sets it when an upload created between the read and the write would otherwise be left with no date.
    - **Keep:** `POST /api/visuals/[id]/footage/extend` (`extendFootage`: assignee or elevated; `checkWriteLimit`, `requireJSON`, row lock), plus an `extendFootage` button from `availableVisualActions`. `?keep=1` scrolls to the Footage section and highlights the button; opening the link changes nothing.
    - **Page:** `footageRetentionNotice()` shows the 60-day rule while open (when there are files), "Footage will be deleted on Feb 21, 2027" once closed, and "Footage was deleted on …" after the purge, with the rows struck through. Dates are Pacific calendar dates (`footageDateLabel()`). The purge runs on the first nightly run after the instant, so footage can go up to a day after the date shown, never before.
    - **Story delete:** `settleVisualsForStoryDelete()` selects each row's non-deleted file count as `hasFiles`, so any request with footage is unplaced. An ASSIGNED one's notice says the request was kept with its footage and links to its page. A REQUESTED one has no assignee, so nobody is told.

## 11. Deploy and go-live

**PR A:**

- One additive `db push` (nullable columns).
- Legacy VIDEO requests: one is open in production (counted before PR A). It keeps working (assign, start, deliver, notes), shows no Video edit block, and its emails have no video rows; saving "Edit details" on it asks for the Video edit fields. Tell Teresa. The count query, if needed again: `SELECT count(*) FROM "Visual" WHERE type='VIDEO' AND status IN ('REQUESTED','ASSIGNED','IN_PROGRESS')`.
- After the deploy, an admin saves the Video card at `/admin/visual-requests` as Teresa's address only, which takes `visualrequests@oregonian.com` off it (decision 11). Then file a test Video edit request and confirm only Teresa receives it.

**PR B:** stages 5–6 are already deployed (uploads off): the `db push` is done, Node was checked, and `/srv/newsbudget/uploads` exists from stage 6b. Stages 7–8 add no schema change. Go-live checklist:

1. Confirm the cron entry exists and last night's log line shows a 200 response; after uploads are on, the next line should include a footage section. (The entry is `/etc/cron.d/newsbudget-purge` on or-newsutil2: nightly at 3 AM server time it calls `http://localhost:3000/news-budget/api/cron/purge-shelved` with `Authorization: Bearer $CRON_SECRET` and logs to `/var/log/newsbudget-purge.log`. It has run since August.)
2. Deploy stages 7–8 (`npm run build`, `sudo systemctl restart news-budget`). Nothing changes yet: the Footage section and "Upload footage" appear only once uploads are on.
3. Check that every video editor's account has an elevated role at `/admin/users` (decision 5). Otherwise they can't download an unassigned request's footage.
4. Confirm the Video desk list at `/admin/visual-requests` (Teresa, or her distribution list). It receives warnings for unassigned requests.
5. Confirm `findmnt /srv/newsbudget`, then set `VISUAL_UPLOAD_DIR=/srv/newsbudget/uploads` in the server `.env` and restart. No rebuild is needed. `journalctl -u news-budget` should show `[visual-uploads] uploads are on`.
6. **Full test through App Proxy before announcing**, from outside the office network:
   - Upload a 2 GB file in the browser, reload mid-way, and add the same file to resume.
   - Download it, and Download all for 3 files of more than 2 GB. If Download all is cut, see decision 9.
   - File a Video edit with files queued and check that the desk email says "Footage: being uploaded".
7. Run the cron by hand and check that `footage` is now an object with empty `warnFailed` and `purgeFailed`. Then delete the test requests: cancel each, then delete it as an admin. The next night's cron removes their folders as orphans.
8. Tell the video team: keep originals until the request is delivered; footage is deleted 60 days after the request closes; the warning email comes 7 days ahead, and "Keep 30 more days" is on the request page; downloads are for the requester, editor, assignee and the desk.

**After go-live:** the cron's `footage` line is where trouble shows: `warnFailed` (email), `purgeFailed` (disk), and free space (`df -h /srv/newsbudget`). Uploads refuse new files below `VISUAL_UPLOAD_MIN_FREE_GB`.

**PR B, server notes:**

- Production is or-newsutil2: one `next start` process, run by systemd as the `news-budget` service, behind Apache and Azure App Proxy (Microsoft pre-authentication). Restart with `sudo systemctl restart news-budget`; logs with `journalctl -u news-budget`.
- The nightly cron is `/etc/cron.d/newsbudget-purge`: at 3 AM server time it calls `http://localhost:3000/news-budget/api/cron/purge-shelved` with `Authorization: Bearer $CRON_SECRET`, logging to `/var/log/newsbudget-purge.log` (running since August). Footage retention runs inside that same call, so it needs no new entry.
- Keep it to one process. The tus server's upload locks are in memory, so two app processes could both write the same upload.
- The tus route (`/api/visuals/uploads`) is outside the app's auth proxy on purpose and checks the session itself. Apache needs no separate rule for it.

**PR B, stage 6b: App Proxy smoke test** (before stage 7):

Checks that 16 MiB chunks get through App Proxy and Apache, that a cut-off upload resumes, and that a download comes back intact. Run `scripts/tus-smoke-test.mjs` from a Mac **outside the office network**, in a checkout of the branch with `npm install` done, through the App Proxy URL `https://ornews-advancelocal.msappproxy.net` (plus `BASE_PATH`, if the app is served under one).

1. Deploy PR B as far as stage 6, with `npx prisma db push`. Confirm `node -v` on or-newsutil2 is at least 20.19.
2. Create the uploads folder on the mounted volume: `findmnt /srv/newsbudget`, then `sudo -u apache mkdir /srv/newsbudget/uploads`.
3. File a throwaway standalone Video edit request at `/requests/new`, with a footage folder link so it passes validation. Note its id, the last part of its `/requests/<id>` address.
4. Set `VISUAL_UPLOAD_DIR=/srv/newsbudget/uploads` in the server `.env`, then `sudo systemctl restart news-budget`. No rebuild is needed. In a signed-in browser, `<app URL>/api/visuals/uploads/config` should show `"enabled":true`.
5. **Copy the browser's cookies.** The script needs two sets: App Proxy's (Microsoft pre-authentication) and the app's own session.
   1. In Chrome, open the app through `https://ornews-advancelocal.msappproxy.net/...` and sign in (Microsoft, then the app if it asks).
   2. Open DevTools (⌥⌘I) → **Application** → **Storage** → **Cookies** → `https://ornews-advancelocal.msappproxy.net`.
   3. Copy the **Name** and **Value** of each of these, double-clicking the Value cell to select all of it:
      - every cookie whose name starts with `AzureAppProxy` (for example `AzureAppProxyAccessCookie_<id>_1.3`; there may be more than one), and
      - `__Secure-next-auth.session-token`, or `next-auth.session-token` if that's the name shown. A long session may be split into `…session-token.0`, `…session-token.1` and so on: copy all of them.
   4. Join them into one line, `name=value` pairs separated by `; `:
      `AzureAppProxyAccessCookie_<id>_1.3=<value>; __Secure-next-auth.session-token=<value>`
   5. In the Terminal window you'll run the script from, put the line in the environment without it reaching your shell history. Run `read -rs SMOKE_COOKIE_HEADER && export SMOKE_COOKIE_HEADER`, paste the line, and press Return (nothing is shown).

   These cookies are a live sign-in: don't paste them into chat, a ticket or a file in the repo. Step 9 ends them.
6. Make a ~200 MB test file of random data and start the upload, cutting it off after 80 MiB:

   ```bash
   dd if=/dev/urandom of=test-200mb.mov bs=1m count=200
   node scripts/tus-smoke-test.mjs https://ornews-advancelocal.msappproxy.net <request id> ./test-200mb.mov --interrupt-after 80
   ```

   It prints each request's method, status and time, aborts after 80 MiB, and saves the upload URL in `.tus-smoke-test-200mb.mov.url`. If it says it was sent to `login.microsoftonline.com`, the App Proxy cookies are missing or expired: copy them again (step 5).
7. Run the same command with `--resume` instead of `--interrupt-after 80`. It must continue from the server's offset, finish, download the file back through `/api/visuals/<id>/files/<fileId>`, and print `OK: hashes match`.
8. Note the slowest chunk's time from the summary line. If any chunk failed or came close to 80 seconds, lower `VISUAL_UPLOAD_CHUNK_MB` on the server (restart), pass the same `--chunk-mb` to the script, and repeat before stage 7.
9. Clean up: unset `VISUAL_UPLOAD_DIR` and restart; cancel the throwaway request; `rm -r /srv/newsbudget/uploads/<request id>`; `unset SMOKE_COOKIE_HEADER` in Terminal; and sign out of the app in Chrome, which ends the copied session.

**Confirm with Luke** (the server admin) at this point:

- Apache `LimitRequestBody` on the app's proxy location allows at least one chunk (1 GiB is the default since 2.4.53).
- `ProxyTimeout` (or `Timeout`) is longer than the slowest chunk.
- Apache isn't buffering request bodies before proxying: no `mod_reqtimeout` body rate low enough to cut a slow upload, and nothing like `proxy-sendchunked` / `SetEnv proxy-sendcl` that forces buffering.
- The App Proxy application's backend timeout setting: "Default" (85 s) or "Long" (180 s).

Stage 7 starts only after the chunk timings and these answers are reviewed.

**Result, Dec 29: passed.** Run in production through App Proxy with a 645 MB file in 16 MiB chunks (the default `VISUAL_UPLOAD_CHUNK_MB`): 34 PATCHes, the slowest 9.3 s, far inside App Proxy's 85-second default backend timeout. The upload was cut off at 80 MiB, resumed from the server's offset with `--resume`, and finished; the downloaded file's SHA-256 matched the original. No Apache changes were needed (no `LimitRequestBody`, timeout or buffering change), and the chunk size stays at 16 MiB.

## 12. Decisions (confirmed Dec 22)

All approved Dec 22. Three were changed from the proposal: 2, 5 and 11.

1. **"Video edit" only in request contexts.** PLANNED "Add Visual" credits keep "Video", because the `VIDEOS_ENABLED=false` substitute relies on it. The email subject becomes `Visuals Request (Video edit): SLUG`. The desk's inbox rules match the prefix only, so they keep working.
2. **Changed: "What do you need?" is optional for Video edit.** When it's blank, subjects, dashboard rows and the request page title fall back to the suggested headline (`requestDisplayName`). Emails then leave out "What's needed" (stage 4 review, Dec 22), except the "reassigned" email, which has no headline row. It stays required for every other type. *Proposed:* keep it required.
3. **Uploads only on Video edit requests.** Photo, Graphic and Map stay link-only.
4. **The generic Links field stays** for Video edit (references, scripts), separate from the footage folder link.
5. **Changed: footage downloads are limited to the requester, editor, assignee and elevated roles** (`downloadFootage`, §5). Video team members need an elevated role, or to be the assignee. The request itself stays readable by everyone. *Proposed:* any signed-in user.
6. **The desk email goes at filing**, saying footage is still uploading when it is, rather than waiting for uploads to finish (a tab closed mid-upload would never send it).
7. **The finished link can be added or fixed after delivery** by the assignee or an elevated role. No email.
8. **Story delete unplaces any request with uploaded footage** instead of deleting it.
9. **Download all for huge requests:** a streamed zip can't resume. If App Proxy cuts long downloads, the fallback is per-file downloads (which resume with Range), with Download all shown only under a size threshold. Decide after the go-live test.
10. **No limit on "Keep 30 more days" extensions.** Each extension moves the date to the later of now or the current date, plus 30 days.
11. **Changed: Video desk routing is Teresa only at deploy.** It's saved in the Video card at `/admin/visual-requests`, and `visualrequests@oregonian.com` is removed from it. Her new distribution list replaces her address later. *Proposed:* the video team, or both.
12. **Limits:** 5 GB per file, 20 GB per request, 10 GB free floor, 50 files per request, 16 MiB chunks. With 74 GB, three or four full requests fill the volume. The free-space floor refuses uploads before that, and retention frees space.
13. **Headline max 100 and description max 5,000** (YouTube's limits).
14. **Who may upload:** requester, editor, assignee and elevated roles, until the request is finished. Who may delete a file: its uploader, the assignee or elevated roles.
