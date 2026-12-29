# Plant Perfect Fargo Operations Manual

A private web app for the owners of Plant Perfect Fargo: one place to capture
notes and decisions, keep an organized manual of official policies, and see
who approved what and when. It works on a computer and on a phone.

This folder holds the app. It was built in six phases, each confirmed with
the owner before the next one started. All six are built.

## Where things stand

| Phase | What it covers | Status |
| --- | --- | --- |
| 1. Foundation | Sign-in by email link, users and roles, Settings and Add user, the sidebar layout, the starting sections, section pages with Official and Discussion, the text editor | Built and tested. |
| 2. Capture | Daily Log, notes, sorting notes into sections, search, Today page | Built and tested. |
| 3. Decisions | Proposals, approvals by one or both owners, endorsements, Decisions Log, version history | Built and tested. |
| 4. Operations records | To-dos, order deadlines, quotes, payments, vendors, timeline, documents, pictures inside text | Built and tested. |
| 5. AI | Automatic sorting, to-do extraction, proposals from notes, Draft with AI, Suggest wording, undo | Built and tested with a stand-in. Not yet tried with the real AI service: that needs a key, which has a cost to approve first. |
| 6. Output and safety | Word and PDF export, handbook builder, emails about the manual, daily backups, full export | Built and tested. Backups are written to a folder; where they are kept online is a going-online decision with a cost to approve. |

The app is **not online yet**. It runs on a developer machine only. Putting it
online needs the owner to create a few accounts (hosting, database, email).

### What works today (Phase 1)

- **Sign in with only an email.** The app emails a one-time link. No passwords.
  Links expire after 15 minutes and work once. A device stays signed in until
  it has gone 30 days without being used.
- **Two roles.** Owners can do everything. Advisors can read, and later comment
  and endorse, but cannot edit, approve, change sections or open Settings.
- **Settings (Owners only).** See users, add a user (they get an invitation
  email), change a role, remove a user.
- **The sidebar.** The same on every page: New note, Search, Today, Daily Log,
  Proposals, To-do, Documents, the numbered manual sections, Settings.
- **Manual sections.** The ten starting sections and their subsections.
  Owners can add, rename, reorder (arrows, or drag on a computer) and archive
  sections. Numbers update on their own. Archiving never deletes anything.
- **Section pages.** Official text on top with a bold "Approved by" line,
  Discussion below. Owners use "Edit official" to change the official text.
  Every save is kept as a new version with who approved it and when.
- **Text editor.** Bold, italic, underline, headings, bulleted and numbered
  lists, checkboxes, links and tables. Unsaved typing is kept on the device
  if the page closes.
- **Search** over section names and official text (notes and the rest join in
  later phases).
- **Phone home screen.** The app can be added to a phone's home screen with
  the Plant Perfect icon and opens on Today. (The icon is drawn from the
  logo in `assets/brand/` by `scripts/make-icons.cjs`. The screens
  themselves stay plain; the logo and brand colours are for the icon and,
  later, for exported documents.)

### What Phase 2 added

- **Daily Log.** Every day that has notes has its own page, listed newest
  first, with a date field to jump to any day. Each day shows all notes from
  all users in the order they were written.
- **Notes.** "New note" in the sidebar (the plus on a phone) opens the note
  box from anywhere. Save, or Ctrl/Cmd+Enter, and the box is ready for the
  next note. A note is stored and shown exactly as typed. Only its author can
  change its wording, and the earlier wording is kept and can be opened from
  the "Edited" line. Owners can remove a note; it is hidden, not deleted, and
  can be restored from its day or from "Removed notes" on the Daily Log page.
- **Sorting by hand.** Choose the sections a note belongs to (type to find
  one, or show them all), a business tag (Garden Center, Coffee Shop, Both)
  and tick "Sorted". The same note then shows, word for word, in each chosen
  section's Discussion with its author, original time and a link back to its
  day.
- **Discussion.** Each section page lists its notes newest first, with a
  switch to oldest first and a business filter.
- **Comments.** Owners and Advisors can comment on a note. Comments show
  wherever the note shows.
- **Today.** The opening countdown, the unsorted notes (sortable right
  there) and stale sections: sections with content that nobody has updated
  for a set number of days. The opening date and the number of days are in
  Settings.
- **Search.** Notes and comments join section names and official text.
  Every word must appear, in any order. Filters: date range, section,
  business, author.

### What Phase 3 added

- **Proposals.** An Owner proposes a change instead of making it: new or
  changed official text for a section (a decision, or wording only), or a
  change to the sections themselves (add, rename, move, archive). A proposal
  has a title, an optional "why", a business tag, the notes it came from,
  comments, and shows exactly what would change: removed words struck
  through, added words underlined.
- **Approving.** Proposing counts as the proposer's approval. When the other
  Owner approves, the change is applied and the section shows a bold
  "Approved by Kale and Casey" with the date. An Owner can also "Approve on
  my own": it becomes official with one name, and is flagged on Today for
  14 days so the other Owner sees it and can add "I approve too".
- **Decline and withdraw.** Another Owner can decline (with an optional
  reason); the proposer can withdraw. Nothing changes in either case. Only
  the proposer can change a proposal, and only until someone else has
  approved or endorsed it. Nobody can approve wording that changed after
  they opened the page.
- **When the official text changes while a proposal waits.** The proposal
  is then out of date: it was written against text that is no longer the
  official text. Nobody can approve it, alone or together, until its
  proposer has looked at it next to the new text and saved it again
  ("Check and save again"). If the proposer can no longer change it
  (someone endorsed it, or they are no longer an Owner), it can only be
  withdrawn or declined and proposed again. The same goes for a waiting
  proposal whose section has been archived, or whose text the official
  text already says. Every page tells each reader only what they have a
  button for.
- **Endorsements.** Advisors (and Owners who have not approved) can endorse.
  It shows as a faint italic line under the approval and never changes a
  proposal's status. An endorsement cannot be taken back, and it stops the
  proposer changing the proposal, so an Owner is asked before theirs is
  recorded. A proposal that is out of date cannot be endorsed.
- **"Edit official" is a decision too.** A direct edit is recorded as a
  change approved by the Owner who made it, so it is flagged for the other
  Owner and listed in the Decisions Log like any other one-person decision.
  Today puts one-person changes to the same section together, and names
  who made each earlier one.
- **Decisions Log.** Every approved change, newest first, with who approved
  and endorsed it, filtered by section, business, approver and dates. It is
  not a separate list: it shows the approved proposals themselves.
- **Version history.** Every version of a section's official text, with
  the dates it was official, who approved it, where it came from, and what
  changed from the version before. An Owner can restore an old version,
  which adds a new version; nothing is erased.
- **Today** shows what is waiting for approval and what one person decided.
  The sidebar shows how many proposals are waiting for you.
- **Notes** can start a proposal ("Propose") and show the proposals made
  from them. **Search** finds proposals. **Settings** has the activity log:
  every change, who made it and when.
- **Nothing typed is lost.** Unsaved text is kept on the device for the
  person who typed it, and is never offered to someone else who signs in
  on the same device. If the official text changes while someone is
  writing a proposal, the form stays as it is with everything typed, shows
  the new official text, and offers two choices: start over from the new
  text, or keep what was typed. No message on the proposal form asks for a
  reload. A page left open notices when someone else signs in on the same
  browser and loads itself again, so nothing is saved under the wrong name.
- **Names.** No two people can have the same name, and a name with a
  character in it that cannot be seen is refused. Once a person has signed
  in, their name stays as it is.

### What Phase 4 added

- **To-do.** A list of things to do, each with an optional person, due
  date, priority (High, Normal, Low), section and business. Add one from
  the top of the list, tick it when it is done. Sort by due date, person
  or section. A to-do with a due date shows on Today when it is due or
  late.
- **Vendors.** A name, contact details and notes for each supplier. A
  vendor's page lists its order deadlines, quotes and payments.
- **Order deadlines.** What must be ordered, from whom, and the day the
  order has to be placed by, with a status that Owners change as the order
  moves along.
- **Quotes.** Who quoted, for what, the amount, the date it was received,
  how long it is valid and the date of the work. Sort by date or price,
  and compare several quotes side by side. A new quote opens at its files
  so the photo of the paper can be added straight away.
- **Payments.** An amount, a day, a way of paying, and the vendor or quote
  it belongs to. A quote shows what has been paid against it; the sum is
  worked out from the payments, never typed.
- **Timeline.** Milestones up to opening day, as a list and as a line. A
  milestone can be tied to an order deadline, a quote or a to-do. It then
  has no date of its own: it shows the record's date, so when that date
  changes the timeline changes with it.
- **Documents.** A library of files: PDFs, pictures, spreadsheets and
  other office files up to 25 MB each. PDFs and pictures are shown inside
  the app; other files download. A file can be put on a section, a note,
  a quote, a payment or a proposal, either by uploading it there or with
  "Choose from Documents"; it is kept once and shows in both places.
- **Pictures inside text.** An Owner can put a photo or screenshot into a
  note, a comment, official text or a proposal's text with "Picture" among
  the formatting buttons (on a computer also by pasting a screenshot or
  dropping a picture file). The picture is a document in the library, kept
  once. A picture that any saved text shows, including an earlier version
  or a removed note, cannot be removed from Documents; its page lists
  where it is shown. A text takes at most 30 pictures.
- **Today** has two new blocks: "To-dos" and "Coming up" (order deadlines,
  quotes about to run out, milestones). **Search** finds vendors, orders,
  quotes, payments, to-dos, milestones and documents by name.
- **Who can do what.** Owners add and change records and files. An Advisor
  can read them all and change none.
- **Removing.** Every record and file is removed with a mark, never
  deleted, keeps who removed it and when, and can be restored from its
  list.

### What Phase 5 added

AI is **switched off** until an Owner switches it on in Settings, and it
cannot run until a key for the AI service is set where the app is hosted.
With it off, or with the service down, everything else works as before
and notes simply stay unsorted.

- **Sorting notes.** The AI files a note under the sections it belongs
  to, tags the business, and makes a to-do when the note asks for one.
  Either as soon as a note is saved, or only when someone presses "Sort
  with AI" on Today or the Daily Log. Settings chooses which.
- **The AI never changes a note's words.** It also cannot change official
  text or the sections. When a note holds a decision, or fits no section,
  the AI makes a proposal, and a proposal counts only once the Owners
  approve it.
- **Everything the AI does is marked and can be undone.** Each thing
  carries a small plain "AI" mark and a line saying what was done. An
  Owner takes it back with one press of Undo. Undo leaves alone whatever
  a person has changed since, and says so. The activity log lists every
  AI action and every Undo.
- **Draft with AI.** On a section page, the AI writes a first draft of
  the official text from the section's discussion. The draft is a
  proposal waiting for approval like any other; nobody has approved it,
  the person who pressed the button included.
- **Suggest wording.** For your own note, or the text of a proposal you
  are writing. The suggestion is shown beside your words: use it, change
  it first, or keep yours. Nothing is saved until you choose. A note
  keeps its earlier wording, and a proposal keeps what you had written
  before ("View original"), so the other Owner can read both.
- **Help with an uploaded file.** In Documents, the AI may suggest a
  section to link a new file to, and say when it looks like a quote.
  Nothing is linked or made until you press.
- **Settings.** AI on or off; sort on save or only by hand; and whether a
  key is set. The key itself is never shown, never stored by the app and
  never sent to a browser.

While AI is on, the words of a note (or of a discussion, a text you ask
about, an uploaded file) are sent to Anthropic's service to get the
answer. Nothing is sent while it is off.

### What Phase 6 added

- **Export to Word or PDF.** On the Export page, tick sections (a section
  page has an Export link that ticks it and everything under it), choose
  Word or PDF, press Export, and the file is downloaded. The words in the
  file are the stored words exactly, tables and pictures inside the text
  included, each part with who approved it and when. Dates are US Central.
- **Official text only**, unless "Also include discussion and
  endorsements (for internal use)" is ticked for that one export. The box
  is never ticked beforehand. A file with discussion says "Internal copy"
  under its title and on every page, and its name ends in "-internal".
- **Exporting changes nothing.** No record, no setting and no activity
  line is written by an export. The database itself refuses a write
  during one.
- **Employee handbook.** An Owner saves which sections go into the
  handbook, in which order, under which title. Its file has a title page
  and a contents list, and always the official text as it is on the day
  of the export. It never has discussion.
- **Emails about the manual.** A proposal is waiting for your approval;
  something was approved by one Owner alone; someone gives you a to-do;
  and one email each morning with your to-dos that are due and what is
  coming up (not sent when there is nothing to list). Each is sent once,
  never to the person who did the thing, and holds titles only: never the
  text of a note, a proposal or an official text. Each person switches
  each kind on or off on **Your emails** (in the sidebar). Sign-in emails
  are always sent.
- **Daily backup.** Once a day a full copy of every record and every
  uploaded file is written as one archive to a place apart from the app,
  and kept for at least 30 days. Settings shows when the last backup was
  and whether it worked. If none has been made a day and a half after
  the app was first used (the daily scheduler was never connected, or its
  secret is not set), Settings says that someone needs to look at it.
- **Full export.** In Settings, "Download a full export" gives an Owner
  one .zip with everything in files a person can open: one readable file
  per kind of record, plus the uploaded files. It never holds sign-in
  links or signed-in devices.
- **Export settings.** The file type chosen first, and the logo printed
  on exports.

**Who may export what.** Owners export anything, manage handbooks,
download the full export and see the backup status. The Advisor may
export to Word or PDF any section she can read, with discussion if she
ticks the box (she can already read all of it on screen). She cannot
open or export a handbook, change the export settings, download the full
export or see the backup status.

**What an archive is.** The daily backup and the full export are the same
kind of file: a .zip with `README.txt`, `manifest.json` (what is in it,
with a checksum for every file), `data/<table>.json` (one record per
line, times in UTC) and `files/` (the uploaded files under their own
names). Three tables are never in it: sign-in links, signed-in devices,
and a switch only tests use. The archive is not encrypted and holds
everything in the manual, so it has to be kept somewhere only the owners
can reach.

### Known gaps

- The AI features have only been run against a stand-in that the tests
  use, never against the real service. The first run with a real key
  should be watched: how well it sorts, how long it takes, what it costs.
- A note the AI found no section for is not sent again by "Sort with
  AI". It waits to be sorted by hand.
- A draft or a wording suggestion does not keep bold and italics, and the
  AI buttons are not offered for a text with a table, a picture, a link
  or a checklist in it.
- If the proposal form is reloaded after "Use this wording" and before
  the proposal is sent, the proposal is not marked "Wording suggested by
  AI".
- When Undo removes a to-do the AI made, the to-do's line leaves the
  note. The activity log keeps the record.
- Nothing has been tried on a real iPhone or Android phone yet, only in a
  phone-sized browser. Still to check there: choosing the camera for a
  file or a picture, and the date boxes. iPhone photos in the HEIC format
  are kept but not shown inside the app.
- If a phone reloads the page while its camera is open, the text typed so
  far comes back without the picture.
- Pictures are kept and shown at full size. A text with several phone
  photos loads slowly on a weak connection.
- A picture added to a text that was then thrown away stays in Documents
  as an ordinary file. Nothing clears these by itself.
- Pictures cannot be put in the notes of a vendor, an order deadline or a
  quote, nor in a to-do's description. Files can be attached to quotes and
  payments instead.
- In Documents, the section filter shows files put on that section, not
  files attached to a note or record that belongs to it.
- Documents are found by name. Search does not read inside files.
- Only the Add payment form is protected against saving twice on a
  repeated press. The other add forms say to check the list first when
  the connection drops.
- Moving a section to a different parent section is done through a
  proposal ("Move a section"), not yet from the Edit sections page.
- A backup that failed is shown in Settings, and the hosting service's
  scheduler sees the failed call. Nobody is emailed about it.
- Emails are the only notices. There are none inside the app beyond what
  Today and the sidebar count already show, and none by text message.
- Putting a backup back has been tested on the test databases only. It
  has to be tried once on the real database service when the app goes
  online (see "Putting a backup back").
- A backup or full export is built as one file on the server's own disk
  before it is copied or downloaded. With many large uploads this needs
  that much free space for a moment, and the download takes a while to
  start.
- A PDF cannot draw every character (some rare symbols and scripts). The
  export then says which section and which character, and Word can be
  used instead: Word keeps every character.
- In Word, a handbook's contents list has links and no page numbers. The
  PDF has page numbers.
- An emailed link opens the sign-in page first when the person is signed
  out on that device.
- There is no single Trash page yet: removed notes are restored from the
  Daily Log, archived sections from Edit sections.
- Changes made on the Edit sections page (add, rename, reorder, archive)
  are recorded in the activity log but are not flagged on Today. Only
  changes to official text and section changes made through a proposal
  are.
- While a proposal is being written, the proposed text is kept on the
  device if the page closes, but its title and "why" are not.
- Approving is built for two Owners. With three or more, any two approve
  and the others are not asked.

## Rules the app is built around

These come from the owner's build spec and are enforced in code:

1. **Owner words are never altered.** Text is stored and shown exactly as
   typed. The editor never turns typed characters into formatting, and the
   database itself refuses a change to a note's wording by anyone but its
   author.
2. **Official and Discussion are always separate.**
3. **Nothing is official without a recorded approval** (who and when). The
   database itself only accepts official text that comes from an approved
   proposal with the same words, approved in the approver's own name, and
   a decided proposal can never be changed afterwards.
4. **Nothing is ever hard-deleted.** Sections are archived, users are removed
   but kept on record, and old versions stay forever. The database itself
   refuses deletes.
5. **Everything is timestamped** with who did it, in an activity log.
6. **One source of truth.** Numbers, dates and statuses live in one record;
   other screens read from it.
7. **Plain look.** White, near-black text, light gray lines, one dark teal
   accent, the device's own font. No decoration.

## For developers

### Run it locally

Needs Node.js 22 or newer. Nothing else to install: without a database
address the app uses a small built-in Postgres (PGlite) stored in `.data/`.

```bash
npm install
cp .env.example .env.local      # sets two example owners
npm run dev                     # http://localhost:3000
```

Sign in as `kale@example.com`. No email is sent locally: the sign-in link is
printed in the terminal and saved in `.data/outbox/`.

### Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app for development |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` / `npm run typecheck` | Code checks |
| `npm test` | Automated tests of the rules (sign-in, permissions, sections, official text, users, notes, search, Today, proposals and approvals, records, files and pictures in text, the AI rules, exports, emails, backups) on the built-in database. No test sends a real email or reaches the AI service |
| `TEST_DATABASE_URL=postgres://... npm test` | The same tests on a real Postgres server |
| `scripts/run-e2e.sh` | Browser tests: for each phase, starts the app on a fresh database and clicks through everything on computer and phone sizes. `scripts/run-e2e.sh start` tests a production build; add names (`phase1 phase2`) to run only some. Needs Playwright with Chromium. |
| `npm run db:generate` | Create a migration after changing `src/db/schema.ts` |
| `npm run db:setup` | Apply migrations and first-time data to the database in `DATABASE_URL` |
| `DATABASE_URL=... FILES_DIR=... npx tsx scripts/restore-backup.ts <archive.zip>` | Put a backup back into a new, empty database and an empty files folder (see "Putting a backup back") |

### Settings (environment variables)

See `.env.example`. In production these live in the hosting service's
settings, never in files.

| Name | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres address. Required in production. |
| `APP_URL` | The app's public address, used in sign-in emails. Required in production. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email sending (Resend). Required in production. |
| `ANTHROPIC_API_KEY` | The key for the AI service (Claude, from Anthropic). Optional: without it the AI features stay off and everything else works. Set it only in the hosting service's settings, never in a file. |
| `FILES_DIR` | Folder where uploaded files are kept. Unset locally means `.data/files`. In production nothing can be uploaded until it names a folder that survives restarts. |
| `BACKUP_DIR` | Folder the daily backup is written to. Must not be on the same disk as the database or `FILES_DIR`. Unset locally means `.data/backups`. In production no backup is made, and Settings says so, until it names a place. A folder that is there already is used as it is (its permissions are not changed), so set it up so that only the app and whoever looks after it can read it; the app must be able to write to it. |
| `CRON_SECRET` | The secret the scheduler sends to the daily address (`/api/daily`). At least 32 random characters, set only in the hosting service's settings, never in a file. Unset, the address answers "Not found" and nothing runs. |
| `SEED_OWNERS` | Owners to create the first time, e.g. `Kale <kale@example.com>, Casey <casey@example.com>`. Only used while there are no users. |

### How it is put together

- **Next.js** (App Router, TypeScript, server-rendered pages, Server Actions).
- **Postgres** through **Drizzle ORM**. Schema in `src/db/schema.ts`, SQL
  migrations in `drizzle/`.
- **Sign-in** is implemented here (`src/lib/auth/`) rather than with a hosted
  login service, so the app runs on any Postgres host and the rules in the
  spec (15-minute single-use links, 30-day sessions, same answer for unknown
  emails) are exact. Only hashes of link and session secrets are stored.
- **Permissions are enforced twice.** In the app (`assertCan` in `src/lib/`)
  and again by the database with row level security
  (`drizzle/0001_security.sql`). Every request acts through `asUser()`, which
  switches to a limited database role that cannot delete anything and cannot
  see sign-in data. `asSystem()` is only for sign-in and setup.
- **Rich text** is stored as the editor's JSON, never as HTML. It is checked
  on the server before saving (`src/lib/richtext.ts`) and drawn by our own
  component (`src/components/RichText.tsx`).
- **Notes** (`src/lib/notes.ts`) belong to the Daily Log of the US Central
  day they were written. Filing a note under a section is a link, never a
  copy. Removing is a mark on the note, never a delete.
- **Proposals** (`src/lib/proposals.ts`) are the single record of every
  change to official text, and of every change to the sections that was
  proposed. A direct "Edit official" save and a restore are proposals
  approved on the spot. (Sections changed directly on the Edit sections
  page are recorded in the activity log, not as decisions.) An
  official version always points at the proposal that produced it, and
  approvals and endorsements hang off the proposal. The Decisions Log and
  the "decided by one person" list are views of these records, not copies.
- **Records** (vendors, order deadlines, quotes, payments, to-dos,
  milestones) live in `src/lib/` with one file each. Money is stored as
  whole cents. A milestone tied to a record stores no date of its own.
- **Files** (`src/lib/files.ts`, `src/lib/documents.ts`) are stored once
  in a folder and described by a row in the database. The kind of a file
  is told from its first bytes, not its name. Putting a file on a note or
  record is a link, never a copy. A picture inside text is the id of a
  document and nothing else: no outside address, no embedded data.
- **Exports** (`src/lib/export/`) are made on the server by plain
  libraries (`docx`, `pdfmake`, `sharp`): no outside service and no
  browser. One walker turns a stored text into neutral blocks, and the
  Word writer and the PDF writer both draw from those. Everything is read
  in one transaction the database is told is read only. The fonts a PDF
  carries are in `assets/fonts/` with their licences.
- **Emails about the manual** (`src/lib/notices/`) are worked out from the
  live records and the activity log, and each is claimed once in the
  database before it is sent through the one email module
  (`src/lib/mailer.ts`). They go out right after the action that caused
  them, and the daily call sends any that were missed.
- **The daily address** (`src/app/api/daily/route.ts`) sends emails that
  are still owed, sends the morning emails and then makes the backup. It is
  guarded by `CRON_SECRET` and is safe to call twice.
- **The archive** (`src/lib/archive.ts`) is built the same way for the
  daily backup and the full export. Where backups are kept sits behind a
  small interface (`BackupStore` in `src/lib/backups.ts`: put, list,
  remove), today a folder; a storage service would go behind the same
  three operations.
- **Dates** are always shown in US Central time (`src/lib/time.ts`).

```
src/app/            pages and actions (login, the signed-in pages, settings)
src/components/     sidebar, editor, section manager, rich text, notes,
                    records and files
src/lib/            the rules: auth, sections, official text, proposals,
                    users, notes, settings, Today, search, activity,
                    records, files, pictures in text, AI, exports,
                    emails (notices), the archive, backups, restore
src/db/             schema, database connection, first-time data
assets/             fonts for PDFs and the logo for exports
scripts/            browser test runner, putting a backup back
drizzle/            SQL migrations
tests/              automated tests of the rules
e2e/                browser tests, one per phase
```

### Going online (not done yet)

The plan, to be confirmed with the owner before any sign-up or cost:

0. Database logins: signed-in requests should connect with a login that
   only has the rights of the limited role (`ppf_app`), and sign-in and
   setup with a separate, fuller login. Today one login switches role per
   request, which protects against mistakes in the app's own code but not
   against someone who could run their own SQL on that connection. Decide
   this before the first real data goes in.
1. A hosting service for the app, connected to this repository so every
   change deploys by itself.
2. A Postgres database with daily backups of its own (the app's daily
   backup is a second, independent copy, not a replacement).
3. An email service for sign-in links, invitations and the emails about
   the manual. With about a dozen emails a day this fits the free or
   smallest plan of the usual services; confirm before signing up.
4. A place for uploaded files. Today they are kept in a folder on the
   machine that runs the app (`FILES_DIR`). Many hosting services wipe
   that folder at every restart, so online the files need either a disk
   that is kept, or a file storage service. Either has a monthly cost to
   approve first, and the daily backup has to cover the files as well as
   the database. Also check the hosting service's limit on the size of
   one upload: the app accepts files up to 25 MB.
5. The AI service (optional). It needs an account with Anthropic and a
   key, set in the hosting settings as `ANTHROPIC_API_KEY`. It is paid by
   use, as prepaid credit: at about 30 notes a day, roughly $5 a month,
   $60 a year. A cost to approve first. Until then AI stays off and
   nothing else is affected. Check the hosting service's limit on how
   long one request may run: a draft can take up to 90 seconds.
6. **A place for backups, with a cost to approve.** The app writes one
   archive a day to the folder named by `BACKUP_DIR` and keeps at least
   30 days of them. That folder must not be the disk the database or the
   uploaded files are on, and only the app and whoever looks after it may
   read it (the archives are not encrypted and hold everything). Online
   this means either a second kept disk or a file storage service; both
   have a monthly cost that depends on how many photos and PDFs are
   uploaded (30 archives are kept, each holding all files). The owner
   approves this before it is set up. If a storage service is chosen, a
   small piece of code goes behind the existing interface (`BackupStore`
   in `src/lib/backups.ts`); nothing else changes.
7. **The daily scheduler.** Something has to call the app once a day:
   the hosting service's own scheduler (often called a cron job) is the
   usual choice and is normally included. It sends
   `GET /api/daily` with the header `Authorization: Bearer <CRON_SECRET>`
   once a day at 12:00 UTC (6 or 7 in the morning in Fargo). Make the
   secret long and random (for example `openssl rand -hex 32`) and set it
   only in the hosting settings. The call may run for a few minutes;
   check the hosting service's limit on how long one request may run.
   A second call the same day does nothing more when the first went
   well. The answer is counts only; a failed step, or an email that could
   not be sent yet, answers 500, so the scheduler shows it. Set the
   scheduler to call again after a 500, 15 minutes later or more (or
   simply add a second call an hour after the first): an email that
   failed is tried again then, up to three times. A morning email is only
   tried again on its own day; the next morning's email lists the same
   to-dos and dates again. To try it
   locally: `CRON_SECRET=<32 or more characters> npm run dev`, then
   `curl -H "Authorization: Bearer <the same>" http://localhost:3000/api/daily`.
8. Set the variables above, then the build runs `npm run db:setup` before
   `npm run build`.
9. **Put a backup back once, as a trial,** on the real database service
   (see below), before real data depends on it.
10. Try everything on a real iPhone and a real Android phone, including
    downloading an export.
11. The one-page Owner Guide is added in Settings.
12. Last of all, connect the custom web address.

### Putting a backup back

A backup goes into a **new, empty** database and an **empty** files
folder, never over a database that holds records (the script refuses).

1. Take the archive to put back from the backups folder
   (`plant-perfect-backup-<day>.zip`), and stop the app.
2. Create a new, empty Postgres database and an empty folder for files.
3. With the code at the version the backup was made with, run
   `DATABASE_URL=<the new database> FILES_DIR=<the new folder> npx tsx scripts/restore-backup.ts <the archive>`.
   It first builds the empty tables, then checks that the archive was
   made at the same database step, then puts back every uploaded file
   (checking each against its checksum) and every record. If anything
   does not match it stops and says so, and the database stays empty.
4. Point the app at the new database and folder, and start it.
5. Everyone signs in again with a new email link (sign-in links and
   signed-in devices are never in a backup).

The database login used for step 3 needs the right to load rows without
the database's own checks running on each one (on most services, the
owner login of the database). If the service does not give that right,
the script says so; that is what the trial in "Going online" is for. A
full export from Settings can be put back the same way.
