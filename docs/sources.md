# Sources (`/sources`, issue #134)

A shared newsroom contact book: people we call, with phones, emails, social handles and notes, sorted into nested, overlapping groups, with a comment-style contact log and a full edit history. It is dark-launched behind `SOURCES_ENABLED` (`NEXT_PUBLIC_SOURCES_ENABLED`, default off).

Settled design, not to reopen without the user:
- **No confidential sources.** This is for the PIO, the chief of staff and the union rep, not for anyone whose identity needs protecting. There are no per-source access lists, sensitivity tiers, or audit logging, and it's fine that everyone with a login can read every source.
- **No links between sources and stories.**
- The outer wall is the app's login. `SHARED_SOURCE_WHERE` (`src/lib/sources.ts`, `{}` today) is spread into every list, search and duplicate query, so a future scoped view (Big Breaking, #104) can narrow them in one place.

## Access

| Who | Can |
|---|---|
| Any signed-in user | Read every source, group, contact log and history |
| Content creators (`canWriteSources` = `canCreateContent`) | Add and edit sources, archive and restore them, log contacts, create, rename and move groups |
| Elevated (`canArchiveSourceGroup` = `hasElevatedAccess`) | Also archive and restore groups |
| ADMIN / LEADERSHIP (`hasAdminAccess`: `canSetDoNotContact`, `canAdministerSources`, `canDeleteSourceGroup`) | Also set and clear do-not-contact, hard-delete sources and groups, import vCards (`/sources/import`), and export CSV (`GET /api/admin/sources/export`) |

`/sources` is still reachable by URL with the flag off, as with `VISUAL_REQUESTS_ENABLED`; the flag only hides the nav entry.

## Data model (`prisma/schema.prisma`)

- **`Source`**: name, `nameKey` (the duplicate-match key from `sourceNameKey()`), title, pronouns, notes, the four social handles (bare handle, the roster's `normalizeHandle()` rules), `archivedAt`, the do-not-contact fields, and:
  - `updatedAt` / `updatedByName`: "info updated". This is **`@default(now())`, not `@updatedAt`**, and every write sets it explicitly. Logging a contact doesn't touch it.
  - **There is no "last contact" field**, on purpose. People won't log every call, so a date taken from the contact log would read as more complete than it is (Elliot, Dec 8). The contact log is a history to read, not a freshness signal: don't add a last-contact column, sort or CSV column.
  - `version`: an optimistic lock. Every save replaces the whole phone, email and group lists, so a stale form gets a 409 ("Someone else just edited this source") instead of silently undoing someone's edit. Do-not-contact deliberately doesn't bump it, so an open edit form survives an admin flagging the source.
- **`SourcePhone`** (E.164 `number`, optional `extension`, `label`) and **`SourceEmail`** (lowercase, `label`). Labels are `PHONE_LABELS` / `EMAIL_LABELS` in `src/lib/sources.ts`, stored as strings and validated in Zod.
- **`SourceGroup`**: a tree through `parentId` (`Restrict`, so a group with children can't be deleted). Sibling names are unique via `@@unique([parentKey, nameKey])`, where `parentKey` is `parentId ?? ""`. A unique index on `parentId` alone wouldn't catch two same-named top-level groups, because Postgres treats NULLs as distinct. Every rename or move recomputes both keys. Names can't contain `>`, which is the CATEGORIES path separator. A move into the group's own subtree is refused (`wouldCreateCycle()`).
- **`SourceGroupMember`**: source ↔ group with an optional `role` ("Spokesperson"). A source can be in many groups, and a group's list and filter include its descendants' members (`groupDescendantIds()`).
- **`SourceRevision`**: `kind` (CREATE | EDIT | IMPORT | ARCHIVE | RESTORE | DO_NOT_CONTACT | GROUP_DELETE), the editor, an optional `note` (the reason a do-not-contact flag was cleared, or the deleted group's path), and a `snapshot` (`Json`, typed as `SourceSnapshot`) of the source **after** the write. Group memberships are snapshotted with their path as it was then, so a later rename or delete doesn't rewrite history. `GET /api/sources/[id]/history` diffs each snapshot against the one before it (`diffSnapshots()`).
- **`Comment.sourceId`**: the contact log reuses `Comment`. A comment has exactly one of `storyId`, `videoId` or `sourceId`, enforced by the API.

### The revision invariant

**Every write to a source, its phones, emails or memberships writes a `SourceRevision` in the same transaction** (`writeRevision()` in `src/lib/sources-server.ts`). The write paths are `POST /api/sources`, `PATCH /api/sources/[id]` (the form, or `{archived, version}`), `PUT /api/sources/[id]/do-not-contact`, the import, and `DELETE /api/source-groups/[id]` (below). The groups page never edits memberships. A new write path must write a revision too, or History will show a gap.

Hard-deleting a group cascades its memberships, so the delete also gives every member source a `GROUP_DELETE` revision (via `writeRevisions()`, one read and one insert for all of them) and bumps its `version` and "info updated", in the same transaction. An edit form open on one of those sources then gets the 409 reload message rather than a confusing "group no longer exists".

## Search, sort and duplicates

- `GET /api/sources?q=&group=&archived=1&sort=&skip=` pages by `SOURCE_PAGE_SIZE` (100). Every word in `q` must match something: the name, title, notes, an email, a social handle, a phone (only when the word has 3+ digits, compared as digits), or the name of a group the source is in **or a group above that one**. So "legislature dana" finds Dana in Oregon Legislature › 2027 Session.
- Sorts: `name` and `updated`. There's deliberately no sort by contact (see above).
- **Duplicates** (`findDuplicates()`) are matched by the same phone number, the same email, or the same `nameKey`. The key strips accents, punctuation, initials and honorifics, then sorts the words, so "Whitfield, Dana A." matches "Dana Whitfield". Archived matches are included and labeled. The form checks on blur (`GET /api/sources/duplicates`), and a new match turns "Add source" into "Add anyway". It warns and never blocks.

## Do-not-contact

Set and cleared by an admin through `PUT /api/sources/[id]/do-not-contact` with `{ doNotContact, reason }`, where a reason is required both ways. While set, it shows as a banner on the source and a marker on its card, and the reason, setter and time live on `Source`. Both write a `DO_NOT_CONTACT` revision; when clearing, the reason is kept as the revision's `note`, since the source's own fields are nulled. The fields aren't in the create or update schemas, so the form can't change them.

## Phones

Numbers are stored as E.164 through the roster's `normalizePhone()` (default region US), after `splitPhoneExtension()` takes off an extension (`x42`, `ext. 42`, `extension 42`, `;ext=42`). The tap target is `tel:+15035550100,42`: the comma makes the phone pause, then dial the extension. Cell numbers also get an `sms:` link.

## vCard import (`/sources/import`, admin)

An admin picks a `.vcf` file (1 MB, 2,000 contacts at most). The 1 MB cap keeps the request under nginx's default `client_max_body_size` (1 MiB), which the VPS config doesn't raise; the browser checks the size of the JSON it will send, since escaping and the commit's list of rows add a little. It is read in the browser and posted as text to `POST /api/sources/import/preview`, which lists every contact with what it would import, warnings, duplicates (against the database, archived included, and against earlier contacts in the file), and the group paths it would create. Likely duplicates and contacts with an error start unchecked. `POST /api/sources/import` takes the same text plus the checked indexes, **parses it again** rather than trusting the preview, creates any missing group paths in one transaction, then writes sources in batches of 25, each with an `IMPORT` revision crediting the importer. The parser is the pure `src/lib/vcard.ts`, tested in `vcard.test.ts`.

### Format spec

Use this spec when preparing a file, by hand or with an AI tool, to import. A shorter version is on the import page itself (`VCardFormatHelp`); keep the two in step with `src/lib/vcard.ts`. vCard 3.0 and 4.0 are both accepted. Each contact is a `BEGIN:VCARD` … `END:VCARD` block. Long lines may be folded: a line break followed by **one** space or tab is removed, so put the space you want *before* the fold. Escape `,` `;` and `\` in text as `\,` `\;` `\\`, and write a line break as `\n`. Apple's `item1.` grouping and `X-ABLabel` custom labels are understood. Quoted-printable values (vCard 2.1) are skipped with a warning.

| Property | Becomes | Notes |
|---|---|---|
| `FN` | Name | Falls back to `N` (`Family;Given;Middle;…`). **A contact with neither can't be imported.** Shortened to 150 characters. |
| `TITLE` | Title | Falls back to `ROLE`. |
| `PRONOUNS`, `X-PRONOUNS` | Pronouns | |
| `NOTE` | Notes | Several are joined with blank lines. 10,000 characters at most. |
| `URL` | Notes | Added at the end as "Links: …". |
| `TEL` | Phone | `TEL;TYPE=cell:503-555-0100` or 4.0's `TEL;VALUE=uri;TYPE=work:tel:+1-503-555-0100;ext=7`. An `x 42`/`ext. 42` in the text also works. A number that won't parse is skipped with a warning. 10 at most. |
| `EMAIL` | Email | A `mailto:` prefix is removed. Invalid addresses are skipped with a warning. 10 at most. |
| `X-SOCIALPROFILE`, `SOCIALPROFILE` | X, Bluesky, LinkedIn or Instagram handle | The platform comes from `TYPE` (`twitter`/`x`, `bluesky`/`bsky`, `linkedin`, `instagram`) or the URL's host; the handle comes from `x-user=` or the URL. Other platforms go to notes as links. |
| `ORG` | **One** nested group path | `ORG:City of Portland;Bureau of Transportation` gives City of Portland › Bureau of Transportation. |
| `CATEGORIES` | One group path **per item** | Items are comma-separated, and `>` nests: `CATEGORIES:Politics > Oregon Legislature > 2027 Session,Transportation`. |

Group paths are matched to existing groups level by level, ignoring case and extra spaces, and missing levels are created. The same path from `ORG` and `CATEGORIES` counts once, and a contact keeps at most 50 groups. A path that runs into an archived group, at the end or partway, is skipped with a row warning (`dropArchivedGroupPaths()`, applied by both the preview and the commit), since the form can't add a source to an archived group either.

`TYPE` → label (case-insensitive, `X-` prefixes accepted, checked in this order):
- Phone: `fax` → Fax; `cell`/`mobile`/`iphone` → Cell; `media`/`pio`/`press` → Media; `main` → Main; `work`/`voice`/`office` → Office; anything else → Other.
- Email: `press`/`media` → Press; `work` → Work; `home`/`personal` → Personal; anything else → Other.

Other properties (`PHOTO`, `ADR`, `BDAY`, `UID`, …) are ignored.

## CSV export

`GET /api/admin/sources/export` (admin): one row per source, archived included (with an Archived column). Phones and emails are joined as `Label: value; …`, and groups as `Path (role); …`. Cells go through `safeCsvText()`, the same formula-injection guard the roster export uses.

## Go-live

1. Deploy, then run `npx prisma db push` on the VPS. The change only adds tables and one nullable `Comment.sourceId` column, so no backfill is needed.
2. Leave `NEXT_PUBLIC_SOURCES_ENABLED` off. An admin imports the first file at `/sources/import` by URL and checks the result.
3. Set `NEXT_PUBLIC_SOURCES_ENABLED=true` and **rebuild** (it's baked into the client bundle) to show Sources in the top bar.
