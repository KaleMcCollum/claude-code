# Notes for coding agents working on this app

@AGENTS.md

## Who you are building for

The owner is not a developer. Follow these every time:

- Explain things in plain English. No jargon; if a technical word is needed,
  define it in a few words.
- Do every step you can yourself. Only ask the owner for what needs a human
  (creating an account, paying, clicking an email link, approving).
- When the owner must act, give click-by-click steps, one at a time.
- Ask before anything that costs money, and state the monthly and yearly cost.
- Never ask the owner to paste secrets into files or chat.
- Build one phase at a time and get approval (with phone-sized screenshots)
  before starting the next. See the phase table in `README.md`.
- Do not add features, pages, toolbars or menus the spec does not ask for.

The full build spec is the owner's document and is not stored in this
repository (the repository is public). Ask the owner for it if it is not in
the conversation. Do not commit business details, real email addresses or
secrets here.

## Rules that must never be broken

1. Text a person writes is stored and shown exactly as typed. Never rewrite,
   trim, reorder or "clean up" it. AI rewrites are suggestions only.
   This covers everything written in a text box: notes, comments, official
   text, a proposal's "Why", the reason for declining, and the long text of
   an operations record (a to-do's description; the notes of an order
   deadline, a quote and a vendor). The one stated exception is one-line
   names: a proposal's title, a section's name and a person's name are
   trimmed and single-spaced (so two names can never differ only by spaces
   nobody can see), and never reworded. In the operations records (Phase 4)
   the one-line names are: a to-do's title, a quote's project, an order
   deadline's "what is being ordered", a vendor's name, company and "what
   they handle", a milestone's name, a document's name, and a payment's
   typed "paid to" and "purpose" (all through `cleanLine` in
   `src/lib/records.ts`). A vendor's phone and email are kept as typed
   apart from spaces at the ends (`cleanAsTyped`). Amounts, dates, statuses
   and picks from a list are values, not words: an amount is shown one way
   ("$4,200.50") whatever way it was typed (`src/lib/money.ts`).
2. Official and Discussion are separate, in the data and on screen.
3. Nothing becomes official without a recorded approval (who, when).
4. The AI never changes structure or official text directly. It proposes;
   a person approves.
5. No hard deletes. Archive or mark as removed. The database role the app
   uses has no DELETE permission, and that must stay true.
6. Every change records date, time and user (`logActivity`).
7. One record per fact. Other screens reference it; never copy data.
8. Visual rules: white background, near-black text, light gray lines, one
   dark teal accent, system font, no gradients, shadows, emoji or decorative
   icons, plain short labels. Two parts only: fixed left sidebar and a main
   document area. Settings is the one separate page.

## How the code is organized

- `src/lib/*` holds the rules. Pages and actions stay thin and call into it.
- Every function that changes data takes the `Actor`, calls `assertCan`, and
  does its work inside `asUser(actor.id, ...)` so the database's row level
  security applies. `asSystem` is only for sign-in, setup scripts, tests,
  and the three jobs of Phase 6 that act for nobody in particular (the
  emails' sender, the archive builder, the record of backups; see "Output
  and safety").
- Screen actions go through `runAction` (`src/lib/actions.ts`), which checks
  the session and turns `AppError` into a message for the user. Throw
  `AppError` for anything the user should read; its message is shown as-is,
  so write it in plain English.
- Values arriving in Server Actions come from a browser. Check every one.
- Rich text: always pass through `sanitizeDoc` before saving and draw it with
  `<RichText>`. Never store or inject HTML.
- Dates: format with `src/lib/time.ts` (US Central time).

## What the database guarantees for notes (Phase 2)

These hold whatever the app code does (see `drizzle/0003`, `0004`, `0009`
and `0011`):

- Only a note's author, acting as a signed-in user, can change its wording.
  The earlier wording is saved and the "edited" time is stamped by a trigger.
- A note's author, time and day never change. Its day always matches its
  time in US Central time. The app supplies the time and the database
  checks that it is the real time (see "Times are the real time" below).
- A note is added plain: not yet sorted, removed or edited, and "last
  changed by" its writer. The time of a sort or a removal is checked too.
- Filings (`note_sections`) are add-only records; taking one out sets
  `removed_at` once. Filing again adds a new row.
- Comments and earlier wordings can never be changed. Nothing can be deleted.
- Stored text must be a document (`type: "doc"` with a `content` array).

## What the database guarantees for decisions (Phase 3)

These hold whatever the app code does (see `drizzle/0007`, `0009` and
`0011`; the last two came out of independent reviews):

- A proposal is made in your own name, open, at revision 1. Only its
  proposer can change its content, only while it is open and nobody else
  has approved or endorsed it; the revision number then goes up by itself.
- Deciding happens in your own name. Approving needs the `approve`
  permission and your own approval row. Withdrawing is for the proposer,
  declining for another Owner. A decided proposal never changes again, not
  even for the system role.
- Approvals and endorsements are add-only, in your own name, and cannot be
  added to a declined or withdrawn proposal, not even one that is declined
  or withdrawn at that very moment. Each names the proposal revision it was
  given on and is refused if the proposal has been changed since. Both are
  checked while the proposal is locked.
- Whether a decision was made by one person (`decided_alone`) is worked out
  by the database at the moment of approval, from the people who can
  approve right then. The app cannot set it.
- Two people cannot approve a text proposal that is out of date: the
  official version it was written against (`base_version_id`) must still be
  the newest version of its section. That is all the database refuses here:
  it counts the people who can approve at that moment, so for the database
  one person can approve an out-of-date proposal alone. That one person
  cannot approve it alone either, its proposer included, is a rule of the
  app (`approveAlone`, `approveChoices`), not of the database.
- An official version can only be added for an approved, non-structure
  proposal of the same section with the same words, by the person who
  decided it, in the same transaction that approved it. Each proposal
  produces exactly one version, and the database numbers the versions.
- A structure change is one of the four the app can carry out. The sentence
  an approved section change is recorded under (`decided_title`) can be
  written only in the step that approves it.
- A comment is on a note or on a proposal, never both or neither.

The database answers five of its refusals with a code of its own, so the
rules layer can tell the person what happened in plain words. Nobody should
ever read "Something went wrong" for one of these
(`tests/database-refusals.test.ts`; the fifth in `tests/documents.test.ts`
and, for the moment itself, `tests/same-moment-records.test.ts`):

| Code | Meaning | Put into words by |
| --- | --- | --- |
| `PPF01` | an approval or endorsement names an older revision | `addStamp` |
| `PPF02` | a time that is not the current time | `runAction` (the clock message) |
| `PPF03` | two people's approval of an out-of-date proposal | `finalize` |
| `PPF04` | the proposal was just declined or withdrawn | `addStamp` |
| `PPF05` | a file taken off a proposal that has been decided | `takeOffDocument` |

How the rules layer uses this (`src/lib/proposals.ts`, `src/lib/official.ts`):

- Every change to official text or to the section structure made through a
  proposal goes: lock the proposal row, then its section; check what the
  person saw (`Seen`: revision and current official version); record the
  approval; then apply the change in the same transaction (`finalize`). If
  applying fails, everything is undone, including the approval.
- "Edit official" and "Restore" call `saveDirectly`, which creates a
  proposal with `direct = true` and approves it at once. Never write an
  official version any other way.
- A waiting text proposal is out of date when its `baseVersionId` is not
  the section's current official version (`ProposalView.outOfDate`).
  Nobody can approve it then, together or alone, its proposer included:
  `approveProposal` and `approveAlone` both refuse it, and `approveChoices`
  offers neither button. Its proposer first brings it up to date ("Check
  and save again") by saving it again from an edit page that showed the
  current official text: `editProposal(actor, id, input, {
  currentVersionId })`. Then it can be approved as usual, alone too. A
  proposal its proposer can no longer change (someone else approved or
  endorsed it, or the proposer is no longer an Owner or was removed) can
  only be withdrawn or declined. Without that last argument an edit leaves
  "written against" exactly as it was. A new proposal made from a form
  sends `baseVersionId`, the version the form started from, and is refused
  if the text has changed since.
- Screens ask the helpers which buttons to show (`approveChoices`,
  `canApproveToo`, `canEndorse`, `canEditProposal`) and who a proposal is
  waiting for (`waitingOn`, `waitingText`; `countAwaiting` for the sidebar),
  take the notice above a proposal that cannot go ahead from
  `blockedNotice(view, approvers, viewerId)`, and send back exactly the
  `seen` values they rendered. Never work any of that out on a screen, and
  never write those sentences there.
- `waitingOn` answers one step, asked in this order: `gone` (its section
  has been archived, `view.sectionGone`), `same` (the official text already
  says what it proposes, `view.sameAsOfficial`), `check` (out of date,
  waiting for its proposer), `stuck` (out of date, and its proposer can no
  longer change it), `approve`. For `gone` and `same` nothing can be
  approved or endorsed: the helpers say no and the rules refuse. `gone`
  cannot be changed either. The way out is always to withdraw it (its
  proposer) or decline it (another Owner).
- `sectionGone` has one definition (`sectionIsGone`), the one approving
  refuses on: the proposal's own section (for "add a section", the one it
  would go under) is not among the sections in use. `sameAsOfficial` uses
  the comparison that refuses to propose "the same as the current text"
  (`saysWhatIsOfficial`).
- Nobody can endorse an open proposal that is out of date (`canEndorse`;
  `endorseProposal` refuses a press from a page opened earlier): an
  endorsement stops the proposer changing the proposal, and so checking it.
  (When the official text has become exactly what it proposes, that press
  gets a sentence of its own: there is nothing to endorse.)
  An approved proposal can still be endorsed. What someone who can approve
  is asked before their endorsement is recorded is `endorseQuestion(view)`:
  for an open proposal it names the proposer, who can no longer change it
  afterwards. (Advisors endorse with one tap.)
- What `waitingText` and `blockedNotice` tell someone to do depends on who
  reads it: the proposer while they can still withdraw
  (`view.proposerCanWithdraw`), someone else who can approve and so can
  decline, or anyone else. Nobody is told to press a button they do not
  have. The same holds for the refusal when a section change can no longer
  be carried out (`cannotBeDoneNow`).
- Lists outside a section show `displayTitle(view, tree)`: a direct edit
  or restore has no written title, so it is named by its section and the
  version it produced ("Edited directly: 2.1 Wages (version 3)"); an open
  section change is described from the sections as they are named and
  numbered now; an approved one shows the sentence it was approved under
  (`decidedTitle`). Activity log lines about a direct edit or a section
  change use the same words, as the proposal read on screen at that moment
  (`titleForLog`); only "Proposed", "Declined" and "Withdrew" carry the
  stored title. The section line next to a proposal is
  `sectionText(view, tree)`.
- A section that is no longer among the sections (archived, or under an
  archived one) is named by its stored name, "Hiring (archived)". Every
  reader hands that name back with the proposal (`sectionTitle`, and
  `destinationTitle` for a move); readers that do not return whole
  proposals (`proposalsForNotes`, search) return `ProposalTitleFields`, which
  is exactly what `displayTitle` needs. Never write that wording on a screen.
- The Decisions Log's section filter is built from the stored sections, not
  from the tree, so decisions about an archived subsection stay in its
  parent's list. "Edit official" and "Restore" refuse a section that is not
  in the tree, as approving a proposal does.
- One-person decisions stay listed for 14 days, every one of them
  (`listOneOwnerDecisions`); `groupOneOwnerDecisions` puts the text changes
  of one section together for showing, without leaving any out.
- When the sections changed while a section proposal waited, so that it
  can no longer be carried out, the approver is told so in approval-time
  words (`noLongerPossible`), not in the words of the proposing form
  (`moveProblem`). Both read the same check, `moveProblemKind`.

## What the database guarantees for records (Phase 4)

Operations records are the lists of Phase 4: vendors and order deadlines
(`drizzle/0012` and `0013`), quotes and payments (`0014` and `0015`),
to-dos and the milestones of the opening timeline (`0016` and `0017`),
documents and where each one is used (`0018` and `0019`). These hold
whatever the app code does, for the app's limited role:

- Anyone who can read may read a record. Adding and changing need the
  permission `manage_records` (Owners). Nothing can be deleted.
- A record is added in your own name, at the real time, and not already
  removed (the table's insert policy and `<table>_recent_time`). Who added
  it and when are not among the columns the app may change, so they never
  do.
- "Last changed by / at" are stamped by the database on every change,
  whatever is sent (`records_who_and_when`, one function for every kind of
  record; each table attaches it with the words its refusals use).
- A record is removed in your own name, at the real time
  (`<table>_recent_removed_time`); restoring clears who removed it. For
  everyone, full access included, removed means both when and who
  (`<table>_removed_when_and_who`). A record is removed only from "not
  removed": once it is, neither who removed it nor when can be changed,
  by the person who removed it or by anyone else; it can only be restored
  and then removed afresh (step `0020`, which replaced the shared function
  `records_who_and_when` with that one refusal added;
  `tests/db-security-removed-once.test.ts` has a case per kind of record).
- Where a record has a status, `status_at` and `status_by` are written by
  that same trigger and never by the app: on a new record they are who
  added it and when; on a change of status, the acting person and now;
  otherwise they stay as they were. They are left out of the columns the
  app may update. So the time of a status change is always the database's
  own "now": a test that needs one in the past writes it with full access.
- A one-line name holds no tab, line break or other control character and
  is never an empty text (`public.one_line(text)`; an optional one that is
  left empty is stored as nothing, null). `cleanLine` turns exactly those
  characters into a space, and `tests/records.test.ts` checks that the two
  lists agree. Stored long text is a document, or nothing.
- A vendor has a name or a company. An order deadline points at a real
  vendor and says what is ordered.
- An amount is whole cents in a `bigint`, never below zero and never more
  than $999,999,999.99, for everyone, full access included
  (`quotes_amount_in_range`, `payments_amount_in_range`). A quote may have
  no amount, or one from zero up; a payment has one, above zero.
- A quote says what project it is for (one line), points at a real vendor
  and, when it is linked to a section, at a real section, and always has a
  business. Its status is one of the four, and who set it and when are
  stamped as for an order deadline.
- A payment is paid to a vendor or to a name typed in, exactly one of the
  two (`payments_vendor_or_typed_name`; the typed name and the purpose are
  one-line names). It always has the day it was paid, a way of paying and
  a business. The quote it names, if any, is a real one.
- A to-do says what has to be done (one line). The person it is given to
  is a real person, its linked section a real section, the note it was
  made from a real note. That note, and whether the AI made it (`by_ai`,
  always false until Phase 5), are set when it is added and are not among
  the columns the app may change. Its status is one of the three, stamped
  as for an order deadline; a new one is Open, of Normal priority.
- A milestone has a name (one line) and is tied to at most one record: a
  to-do, an order deadline or a quote, each a real one
  (`milestones_at_most_one_tie`). While it is tied it stores no date and
  no status of its own, and nobody who set one
  (`milestones_tied_has_no_date_or_status`); while it is not tied it has
  both (`milestones_not_tied_has_date_and_status`). Both checks bind
  everyone, full access included. For the app's role a second small
  trigger, `milestones_who_and_when_while_tied`, clears the status stamp
  again while the milestone is tied (its name sorts after
  `milestones_who_and_when` on purpose: that one stamps, this one clears).
  So tying clears the stamp, and untying stamps whoever untied it.
- A document has a name (one line), a kind (one of the nine of
  `doc_kind`), a size above zero and at most 25 MB
  (`documents_size_in_range`) and the random name its bytes are kept
  under in the file store: 32 characters, each 0 to 9 or a to f
  (`documents_storage_key_is_random_name`), and no two documents share
  one. Those checks bind everyone, full access included. Its kind, its
  size and that name are, like who uploaded it and when, not among the
  columns the app may change: a document can be renamed, given a
  business, removed and restored, and nothing else. The bytes themselves
  are not in the database.
- A link (`document_links`) ties one document to exactly one thing: a
  manual section, a Daily Log note, a quote, a payment or a proposal
  (`document_links_exactly_one_subject`), each a real one. It is made in
  your own name at the real time (`document_links_recent_time`). After
  that it can only be taken off, once, in your own name, at a time the
  database stamps itself (`document_links_take_off_only`): who took it
  off and when are the only two columns the app may change. Linking
  again adds a new row, so who linked what, and when, is never
  rewritten. A document has at most one live link to the same thing
  (five unique indexes over the links that are not taken off). For
  everyone, taken off means both when and who.
- A file cannot be taken off a proposal that has been decided
  (`document_links_decided_proposal_keeps_files`, for everyone, with the
  code `PPF05`). The trigger holds the proposal's row while it reads its
  status, so a take-off that arrives while the proposal is being
  approved, declined or withdrawn waits and then sees the decision. It
  runs with the owner's rights, because someone may manage records
  without being allowed to change a proposal, and the database would
  refuse that person the lock. It reads and locks; it never changes a
  proposal.
- Which list a section is the home of (`sections.records_home`, at most
  one section per list) is out of the app's reach: a section the app adds
  is nobody's home, and the mark never changes (`sections_who_and_when`).
  First-time setup sets it on the five starting sections; step `0013` set
  it once on databases that already had them. Nothing in `src/` ever finds
  a section by its name.

A new table of records copies `0013` (`0015` is the same recipe with
nothing else around it: it only uses the pieces `0013` made): row level
security, the three
policies, a column list for UPDATE (never the whole table, never `id`,
`created_*`, `status_at`, `status_by`), the checks, and the three triggers
`<table>_recent_time`, `<table>_recent_removed_time` and
`<table>_who_and_when` (their names decide the order they run in: the two
that check a time that was sent sort before the one that stamps). Then the
two real-time triggers go into the pinned list in
`tests/db-security-times.test.ts`, the table gets its cases in
`tests/db-security-records.test.ts` (to-dos and milestones have a file of
their own, `tests/db-security-todos-milestones.test.ts`, and so have
documents and their links, `tests/db-security-documents.test.ts`), and
the slice gets a case in `tests/carryover.test.ts` that starts from the
last step of the slice before. (The newest step is `0028`, from Phase
6; the next carry-over case starts from it.)

## How the rules for records are built (Phase 4)

- `src/lib/records.ts` holds what every kind shares: `cleanLine`,
  `cleanAsTyped`, `parseDay`, `readLongText`, `requireChanged`, the guard
  for two people editing one record (`parseSeen`, `requireNotChangedSince`),
  the quiet history line (`recordHistory`, `historyLine`,
  `statusSetLine` for a record with a status, `removedLine` for one that
  was removed; the first two are drawn on a record's own page only and
  say the time with the day, "Nov 3, 2026, 2:15 PM", and `removedLine`
  does so when asked with `"time"`, which a record's own page does, while
  the "Removed" fold of a list keeps the day), the shared refusal sentences, the list cap (`LIST_SHOWN`, `cutList`), A to Z
  the same on every database (`aToZ`), a business that is required
  (`requireBusinessTag`: quotes and payments), the manual section a
  record is linked to (`parseSectionPick`, `sectionForRecord`,
  `linkedSection`: quotes and to-dos), the person a record is given to
  (`parseAssigneePick`, `assigneeForRecord`, `Assignee`: to-dos and
  milestones) and the home
  sections (`loadRecordsHomes`, `homeSection`). Do not copy any of it into
  a kind's own file. `src/lib/record-fields.ts` holds the lengths, the
  lists' names and addresses and each kind's field labels and status
  words; it touches no database, so a form in the browser imports from it
  (never from `records.ts` or a kind's file, which would pull the database
  into the browser's code). A refusal names a field by its label there, so
  a form labels its boxes with the same words.
- Each kind has one file (`vendors.ts`, `orders.ts`, `quotes.ts`,
  `payments.ts`, `todos.ts`, `milestones.ts`, `documents.ts`): a view type with
  real dates; `add…`, `edit…`, `remove…`, `restore…`, the status setter
  where there is a status; list readers that take `q` and stop at
  `LIST_SHOWN` (`{ rows, more }`); `listRemoved…`; `load…` for the record's
  page. Readers hand back the names of what a record points at, ready to
  show: a removed vendor's label ends in "(removed)", a removed quote's
  too, and a section that is no longer in use reads "Signage (archived)"
  (a reader that names sections loads the tree itself). Screens never work
  that out. What a home section's page shows of its list comes from
  `loadHomeBlock` (`src/lib/home-blocks.ts`): all five lists have their
  block (the timeline's shows the milestones still to come). What any
  section's page shows under "Linked records" comes from
  `loadLinkedRecords` in the same file: the to-dos linked to that very
  section that are not done, its quotes, and the documents linked to it
  (A to Z by name); null when nothing is linked, and the page then draws
  no such block at all.
- Every change: `assertCan(actor, "manage_records")`, read and check the
  whole form before any transaction, one `asUser`, a quiet return when
  nothing would change, the write with `.returning()` and `requireChanged`
  (a change the database does not allow is silent), `logActivity` on the
  same transaction. An INSERT the database refuses arrives as an error:
  `.catch(notAllowedByDatabase)` puts it into the permission sentence.
- Two people editing one record: the edit page hands its form `seen`, the
  record's `updatedAt.toISOString()`; the form reads that prop at the
  moment of sending. `edit…` locks the row and compares the two times as
  numbers in TypeScript, never in the query (the database keeps a
  millionth of a second, a page a thousandth). A save that would change
  nothing is accepted before that check, so a second press that arrives
  late is not answered with "someone changed this". Setting a status from
  a list has no such check: the last press wins.
- Remove, Restore and the status of every kind hold the record's row
  until the press is done (`require…` in each kind's file reads it with
  `.for("update")`; for to-dos, milestones and documents that is the
  option `lock: true`). Two people pressing the same button in the same
  moment then go one after the other: the second finds it already
  removed, restored or at that status and quietly changes nothing, so
  there is one change, one line in the activity log, and "Removed by"
  names whoever came first. A status pressed in the moment the record is
  removed either lands before the removal or is refused with "That quote
  was removed. Restore it first." A new button of this kind must read its
  row the same way (`tests/same-moment-records.test.ts` has the cases,
  per kind). Someone who may read a row but not hold it is told they have
  no permission, not that the record is missing.
- The forms never lose what was typed. No sentence an add or edit form can
  be answered with says "reload" (`tests/record-forms.test.ts` walks every
  refusal of the first four kinds, `tests/todo-milestone-forms.test.ts`
  those of to-dos and milestones; a new one gets a case there). A refused press has the form's
  page drawn again in place: every add and edit action hands `runAction`
  an `afterRefusal` made by `redrawFormPage(stillShown)` in
  `src/lib/actions.ts`, where `stillShown` asks what the page asks
  (`canEditRecord` for an edit page). Where the page would no longer show
  the form (the record was removed meanwhile; for the form that makes a
  to-do from a note, the note was), it is left as it is.
  Buttons on a list or on a record's own page hold nothing typed and may
  say "Reload the page".
- A pick that has not changed is always kept. A record whose vendor has
  been removed keeps the link; its edit form shows that vendor as the
  current choice and saving leaves it. The rules check a pick against what
  is on offer only when it differs from what is stored: `vendorForRecord`
  for a vendor, `sectionForRecord` for a linked section (it has to be
  among the sections in use), `quoteForPayment` for the quote a payment
  names, `assigneeForRecord` for "Assigned to" (`listAssignable` in
  `src/lib/users.ts` is the list on offer; someone removed or made an
  Advisor since keeps what was given to them) and `tieForMilestone` for
  the record a milestone is tied to. A refusal about a box names
  the first line of that box, so the words of that line live with the
  labels (`NO_SECTION_CHOICE`, `NO_QUOTE_CHOICE`, `UNASSIGNED_CHOICE`,
  `NOT_TIED_CHOICE`).
- "Add payment" happens once. The New payment page is drawn with a fresh
  key (`newPaymentKey()`, handed to the form as `addKey`), the form sends
  it with every press, and `addPayment` saves the payment under it as its
  id. A press that arrives a second time with the same key (the answer to
  the first was lost on a phone, and the person pressed again) is
  answered with the payment that was saved, whatever has happened to it
  since: no second payment, no second vendor from "New vendor", nothing
  counted twice in a sum, one line in the activity log. A key that is
  another person's payment is refused. Sent with no key, nothing guards a
  second press. Payments are the only kind built this way (a doubled
  payment is in every total). The other add forms and the quick-add line
  say what may have happened when a press gets no answer
  (`ADD_NOT_SENT` in `RecordForm.tsx`: "It may have been saved all the
  same ... look at the list before trying again"): a form that adds a new
  kind of record passes `send(..., !editing)`.
- A payment's "Paid to" box sends one value: a vendor's id, `NEW_VENDOR`,
  or `PAID_TO_TYPED` together with the name typed in "Who was paid".
  Exactly one of the vendor and the typed name is stored.
- Quotes "for the same project" are those whose project text is the same
  with capitals ignored. That is worked out in TypeScript (`projectKey` in
  `quotes.ts`), never by the database, whose idea of capitals differs from
  one server to the next. `sameProject` on a quote counts them,
  `compareQuotes` hands them over together, and the address of that page
  comes from `quoteComparePath`.
- Quotes have two orders, read from the address with `isQuoteOrder`
  (`?order=`): by date (the newest date received first; a quote with no
  date received stands at the day it was added, `QuoteView.addedOn`) and
  by price (the lowest amount first, no amount last, the same amount in
  date order). One pair of comparators in `quotes.ts` serves both readers:
  `listQuotes(q, { business, status, order })` starts on date
  (`QUOTE_LIST_ORDER`; so the home section's block is in date order too)
  and `compareQuotes(q, project, { order, limit })` on price
  (`QUOTE_COMPARE_ORDER`), so the cheapest quote is the first column. The
  project keeps the name its first quote gave it, whatever the order. The
  words come from there as well: `quoteListWords(order)` for the line under
  the list's heading, `compareWords(count, order)` for the side-by-side
  page, `quoteDateWords(quote, today)` for the line of a row that says
  which day it stands at, and `quoteCompareOrderPath` for the address of
  the other order. (A vendor's quotes and a section's linked quotes are
  still newest added first.)
- "New vendor" in another record's form: the picker sends `NEW_VENDOR` in
  place of an id, with what was typed in "Company or name".
  `vendorForRecord` then adds the vendor inside the record's own
  transaction, so both are saved or neither.
- Dates a person types (order by, last contacted) are calendar days in
  `date` columns, past or future, read with `parseDay`; they are outside
  the "real time" rule. What is overdue is worked out against the US
  Central day the caller passes in (`centralDateKey()`), never stored.
- Money is whole cents in a `bigint` (`drizzle` column mode `"bigint"`),
  read with `parseMoney` and shown with `formatMoney`. A bigint never
  leaves the rules: in the activity log's `data` and in anything handed to
  a piece in the browser it travels as `String(cents)` or as the formatted
  text. So a view has two fields, `amount` ("$4,200.50", which also goes
  into the edit form's amount box: it reads back as the same amount) and
  `amountCents` ("420050"). The project's TypeScript target has no `123n`
  literals: write `BigInt(123)`.
- A sum is always worked out by the database over every row it is about,
  never from the rows a page shows (a list stops at `LIST_SHOWN`):
  `paymentTotals` for a range of dates (four sums: each business tag, and
  all; never narrowed by the list's business filter, no payment counted
  twice) and `listPaymentsOfQuote` for one quote. It comes back as text
  and goes through `BigInt(...)`. Removed rows are in no sum.
- What the payments page says in words also comes from `payments.ts`:
  `paymentTitle` names a payment where one line has to (`$1,200.00 to
  Northside Electric`: its page's heading, its row in a list),
  `readDateRange` reads the two dates of the filter from the address (only
  a real day counts; it also says when they run backwards),
  `dateRangeWords` puts them into the words that follow "Totals", and
  `RANGE_RUNS_BACKWARDS` is the sentence for dates that run backwards.
- Activity lines are plain sentences (`Added the vendor "Prairie Sign
  Works"`, `Set the order "Spring annuals" to Submitted`); `data` carries
  what changed from what to what. One-line names may appear in them; long
  text never does (`notes: { changed: true }`).
- To-dos (`todos.ts`). The quick-add line of the To-do page sends a title
  and, if the person likes, a due date (`addTodo` with nothing else: Open,
  Normal priority, Unassigned); the full form sends every box. The three
  orderings of the list (due date, person, section) and its filter are
  `listTodos(q, today, { order, show })`, read from the address with
  `isTodoOrder` and `isTodoShow`; the ordering is done in TypeScript
  (`byDueDate`: no date last, then High, Normal, Low, then as added), so
  it is the same on both databases. What a row says about the due date is
  `todoDueWords` ("Overdue, was due Nov 3", "Due today", "Due Dec 3").
  The checkbox is `tickTodo` (a tick is
  Done, an untick Open), the status on the to-do's own page
  `setTodoStatus`. Both hold the row (`requireTodo(..., { lock: true })`),
  so two people ticking the same box in the same moment is one change,
  recorded once; neither has the two-people check of the edit form (the
  last press wins). A to-do made from a Daily Log note keeps the note
  (`sourceNoteId`, never changed afterwards): `todoStartFromNote` gives
  the form its starting values (the note's business, and its section when
  it is filed under exactly one section in use), `todosForNotes` gives the
  lines under a note wherever the note shows (the way `proposalsForNotes`
  does), `todoFromNotePath` is the address of that form.
- Milestones (`milestones.ts`). A milestone that is tied to a to-do, an
  order deadline or a quote stores no date and no status: every reader
  works them out from the tied record (`toView`), so changing a quote's
  work date moves its milestone with no second write. A view carries the
  date and the status words it shows, the sentence that says where they
  come from (`tieWords`), and how it is drawn (`state`: `done`, `past`
  for a quote's milestone whose date has passed, `overdue`, `ahead`,
  `no_date`). A quote's milestone is never done by itself and never
  overdue. When the tied record is removed the milestone keeps the tie,
  says so, and has no date. The "Tied to" box sends one value,
  `tieValue(kind, id)` ("quote:<id>") or empty; while it names a record
  the date and status boxes are not read. `setMilestoneStatus` refuses a
  tied milestone in a sentence, and holds the row (a save that ties it in
  the same moment would otherwise leave a status on a tied milestone,
  which the database refuses with an error nobody should read).
- The timeline page is `loadTimeline(q, today, openingDate)`: `weeks` for
  "By week" (Monday to Sunday, `mondayOf` in `time.ts`; opening day stands
  in its week), `line` for "Timeline" (from the earliest overdue
  milestone, or today, to the last milestone or opening day; "Today" and
  "Opening day" are entries of their own), `noDate` for the end of both,
  `nextId` for the one milestone in teal. Opening day is never a stored
  milestone. The sentence that counts down to it is `countdown(days)` in
  `today.ts`, the same on Today and on the timeline page.
- Today (`today.ts`): `loadTodayTodos` (not done, due today or earlier, one
  group per person A to Z, then "Unassigned") and `loadComingUp` (the
  next `COMING_UP_DAYS` days plus what is overdue: order deadlines that
  are Not started, quotes that are Requested or Received with a "Valid
  until" date, milestones that are not done; one list in date order; a
  milestone tied to an order deadline that is in the list goes onto that
  order's row as `milestoneWords`). `loadToday` hands both over.
- Search (`search.ts`) has a group per kind of record; the table at the
  top of that file says what is searched and what each filter looks at.
  A kind that lacks what a filter asks about is left out while that
  filter is on. Milestones are matched in TypeScript, because their date
  is worked out; everything else by the database. Tests:
  `tests/search-records.test.ts`. Documents are found by their name alone
  (what is inside a file is not searched): the date is the day the file
  was added, "written by" is who uploaded it, the section filter looks at
  the sections the document is linked to right now
  (`tests/search-documents.test.ts`).
- Documents (`documents.ts`, with `files.ts` and `file-kinds.ts`). A
  document is one row (its name, its kind, its size, the name its bytes
  are kept under) and any number of links: to manual sections, and to the
  note, quote, payment or proposal it was added on. The bytes are in the
  file store, written once and kept byte for byte; they are never in the
  database, and a second use of a file is a second link, never a second
  copy.
  - The file store is the `FileStore` interface in `files.ts`
    (`startUpload`, `open`, `size`). `fileStore()` hands out the one in
    use: today `LocalFileStore`, a folder named by `FILES_DIR`
    (`.data/files` when that is not set, outside production; in
    production no `FILES_DIR` means no store, and anything to do with a
    file is refused in a sentence, `FILES_NOT_SET_UP`). Another kind of
    store implements the same three and hands the browser its own
    address from `startUpload`. A file is kept under a key of 32 random
    characters (`newStorageKey`, `isStorageKey`), and a path is only ever
    made from such a key: nothing a person typed is part of one. A
    stored file is never written again: the bytes arrive in `<key>.part`
    and get their name with a hard link, which fails when the name is
    taken. A request opens `<key>.part` itself before it reads a byte
    (so a second send of a key whose file is still arriving is refused at
    once), and only ever throws away the half-written file it opened.
  - A file comes in in two steps. `startUpload(actor)` makes the key,
    tells the store the most this one file may hold (`MAX_FILE_BYTES`,
    25 MB) and hands back `{ key, url, method, headers, maxBytes }`. The
    browser sends the bytes there. `recordDocument(actor, { key, name,
    businessTag?, attachTo? })` then reads the size and the first 8,000
    bytes back from the store, decides the kind, and only then writes
    the document, its link when `attachTo` names a record
    (`{ kind: "note" | "quote" | "payment" | "proposal", id }`), and one
    activity line, together or not at all. Nothing a browser says about
    a file is believed: not its type, not its size. The same key
    recorded twice is one document, and the second answer is the first
    one's id whatever has happened since. A file that is refused stays
    in the store with no document pointing at it (nothing clears those
    away yet).
  - The kind comes from the file's first bytes (`findKind` in
    `file-kinds.ts`): PDF, JPEG, PNG, WebP and HEIC by their bytes
    alone, whatever the file is called; Word and Excel need a zip or an
    older Office container and a name ending in .docx, .doc, .xlsx or
    .xls; CSV and text need a name ending in .csv or .txt and bytes that
    read as UTF-8 text with no zero byte. Everything else is refused in
    a sentence that names the file (`kindRefusalSentence`); a web page
    or an SVG drawing is never kept, whatever it is called.
  - With the local store the bytes go to the route handler
    `src/app/(app)/documents/upload/route.ts` (PUT, one file, the bytes
    as the body). Nothing a layout checks applies to a route handler, so
    it checks everything itself on every request: the `Origin` header
    names the site the request was sent to (`x-forwarded-host`, else
    `host`; a request that does not say where it comes from is refused
    with 403), the person is signed in and may manage records, the key
    is one an upload was started for and has not been used, and the
    bytes are counted as they arrive. It answers in the shape a button's
    action answers in (`{ ok: true, data: { size } }` or `{ ok: false,
    error }`, with status 200). It writes nothing to the database. The
    app has no `proxy.ts` (what used to be called middleware); before
    one is ever added, read the note in `next.config.ts`: Next.js would
    then cut every request body at 10 MB.
  - `src/app/(app)/documents/[id]/file/route.ts` (GET) is the only
    address a file's bytes ever have: `documentFilePath(id)`, and
    `documentDownloadPath(id)` for the same with `?download=1`. It
    checks the sign-in itself (401, in plain text), reads the document
    as the person, serves a removed document only to someone who may
    manage records, and answers 404 for everything else. The type sent
    is the one that belongs to the stored kind, with `nosniff` and
    `private, no-store`. Only the four kinds the app shows (PDF, JPEG,
    PNG, WebP: `isViewableKind`) may be shown in the page; every other
    kind is always a download, and Word and Excel are sent as plain
    bytes. The name of a download is the document's name made safe
    (`downloadName`) with the ending of its kind; a name is cut at 150
    and never in the middle of a character, and `contentDisposition`
    takes any text at all (half a character travels as U+FFFD), so no
    name can stop a file from being sent. One `Range` is
    answered with 206 and `Content-Range`, a part that is not there with
    416, a request with `If-Range` with the whole file. Next.js leaves
    `Content-Length` out of every route handler's answer, so a page
    takes a file's size from `DocumentView.sizeBytes`.
  - Changes: `renameDocument` (the name in the library's row; no check
    for someone else's change, the last name wins), `editDocument` (name
    and business, with the `seen` guard), `linkDocumentToSection`,
    `takeOffDocument(actor, linkId)` (one link, to a section or to a
    record; every section, record and file a reader hands out carries
    its `linkId`), `removeDocument`, `restoreDocument`. A file reaches a
    note, a quote, a payment or a proposal by being uploaded there, or,
    when it is in the library already, with
    `linkDocumentToRecord(actor, documentId, { kind, id })`: a second
    link, never a second copy, checked like an upload on that record
    (the record is there and not removed; a proposal in any state), and
    also the way a file that was taken off is put back (a new link row).
    One that is on the record already stays as it is. The box of
    documents to choose from is `listDocumentChoices(q, kind, recordId)`
    (not removed, not on that record already, A to Z; each label carries
    the type and the day it was added, because phone photos are often
    all called alike), and the action a screen calls is
    `linkDocumentToRecordAction(documentId, attachTo)` in the documents
    action file. (They are tested in `tests/document-choose.test.ts`; the
    screen is `ChooseDocument`, under the files of a quote, a payment and
    a proposal. Nothing offers it under a note yet.) A section is linked from the document's own page. Removing a
    document never touches its links: it disappears from the library,
    from search and from every record it was on, and restoring brings
    all of it back. A file can be added to a proposal in any state, and
    cannot be taken off one that has been decided
    (`DECIDED_KEEPS_FILES`; the database says the same with `PPF05` when
    the decision arrives in the very moment). The database stamps who
    last changed a document and when, so what a rule sends for those two
    is overwritten.
  - Readers: `listDocuments(q, { sort, business, sectionId, search },
    limit)` with six orders (`isDocumentSort`; ordered in TypeScript, so
    the same on both databases; it reads every document that is not
    removed to do so), `listRemovedDocuments`, `loadDocument` (a removed
    one too: the page decides who may see it, as the file route does),
    `listDocumentsOfSection` for "Linked records", `attachmentsFor(q,
    kind, recordIds)` and `listAttachments(q, kind, recordId)` for the
    files on records, and `loadStoredDocument`, which is for the file
    route alone. A view carries its words ready to show (`kindWords`,
    `sizeWords`, `viewable`) and its three addresses (`path`,
    `filePath`, `downloadPath`); no screen builds one. `files.ts` reads
    the file system and `documents.ts` the database, so nothing in the
    browser imports either: what a piece in the browser needs
    (`MAX_FILE_BYTES`, `fileTooLarge`, `FILE_INPUT_ACCEPT`, the labels,
    the words for the six orders, the addresses) is in
    `record-fields.ts`. The app tells browsers never to show any of its
    addresses inside a frame (`X-Frame-Options: DENY` in
    `next.config.ts`), so a PDF is drawn by the page itself, never in a
    frame.
  - Tests: `tests/files.test.ts` (the store, the kinds, the names and
    headers of a download), `tests/document-routes.test.ts` (the two
    handlers, called the way the framework calls them, with a request),
    `tests/documents.test.ts`, `tests/document-forms.test.ts` (the
    action file). A test that uploads or serves a file calls
    `withTestFiles()` beside `withTestDatabase()` (a folder of its own
    as `FILES_DIR`), puts a file into the store with `storeFile(bytes)`
    (the store's two steps without a browser; it hands back the key for
    `recordDocument`) and takes its bytes from `sampleFile` (`pdf()`,
    `jpeg()`, `png()`, `webp()`, `heic()`, `zip()`, `ole()`, `text()`,
    `csv()`, `html()`, `svg()`), all in `tests/helpers/files.ts`. Only
    the first bytes of those are real: a browser test that shows a PDF
    or a picture needs a real small one. The browser test runner gives
    each run a folder of its own (`FILES_DIR` in `scripts/run-e2e.sh`).
- Addresses that more than one screen needs live with the labels in
  `record-fields.ts` (`todoPath`, `todoFromNotePath`, `notePath`,
  `TODO_ADD_FROM_TODAY_PATH` with `quickAddDue` for what `?due=` means,
  `milestonePath`, `milestoneOnTimelinePath`, `tiedRecordPath`).

## How the screens for records are built (Phase 4)

One style sheet, `src/app/records.css`, and small shared pieces under
`src/components/records/`. A new kind of record is put together from them;
do not write a second copy, and do not move the screens of Phases 2 and 3
onto them.

- A list: `RecordList` and `RecordRow` (a name that leads to the record,
  lines of facts under it, and at most one thing that can be changed right
  in the row, which moves under the words on a phone), `ListCut` for the
  sentence under a list that stopped at its limit, `RecordsFold` for a part
  that is folded away ("Confirmed (3)") and `RemovedFold` for "Removed
  (n)", which a page draws for Owners only. Each kind has its row
  (`VendorRow`, `OrderRow`, `QuoteRow`, `PaymentRow`), used by its list, by
  the home section's block and by the pages of what points at it (a
  vendor's page lists its quotes, order deadlines and payments; a quote's
  page its payments and their sum). Facts on one line are joined with
  `DOT` from `words.ts` (a dot tied to the word before it, so that a line
  on a phone never starts with the dot).
- A record's page: `Facts` and `Fact` (every field is shown; an empty one
  says "Not filled in"), `HistoryLine` for the quiet lines (the sentences
  come from `historyLine`, `statusSetLine` and `removedLine` in
  `src/lib/records.ts`), `RemoveButton` (asks in place and brings its
  question into view) and `ActionButton` for Restore. The page's
  `<article>` has the class `record`, which lets a long name wrap.
- A form: `RecordForm` is the frame (the refusal right above the one
  button, Cancel as a link, Return in a one-line box puts the keyboard
  away instead of sending) and `useRecordForm` does the sending and holds
  the notes box. The boxes are `TextBox` (with `suggestions`, the
  browser's own list of values already in use: a quote's project names),
  `DateBox`, `MoneyBox`, `SelectBox` (one choice from a longer list: the
  way a payment was made, the quote it pays), `Choices` (`Field.tsx`),
  `BusinessChoice` (`required` for a quote and a payment: no "None", and
  nothing chosen until the person chooses), `SectionSelect`,
  `VendorPicker` (with `typed` on the payment form, where "Paid to" also
  offers "Someone else (type the name)") and `NotesBox` (the small editor
  without buttons of its own; its "Formatting" button is drawn by
  `RichTextEditor` when it is `compact` and inside a form). Label every
  box with the words in `src/lib/record-fields.ts`: refusals name fields
  by them.
- What a box of choices shows is what is sent: `offered` (and
  `pickedVendor` for the vendor box) turn a choice that is no longer in
  the list into "nothing chosen", for the box and for what the form sends.
  A choice the record already has, and that has gone since (a removed
  vendor), is handed to the box as `current` and stays.
- An edit form gets `seen` as a prop, reads it when it sends, never keeps
  it in state, and never gets a `key` that changes with the record: after
  a refused press the page is drawn again around the form as it stands.
- The status of a record is changed with `StatusSelect`, in a list row or
  on the record's page: choosing saves (two taps on a phone). Someone who
  cannot change it is shown the word instead, by the page. An order
  deadline's and a quote's status can be changed in the row of their own
  list (the owner asked for that on quotes; `QuoteRow` takes the box as
  `statusBox` and then leaves the word out), a milestone's on the timeline
  when it has a status of its own. Everywhere else (a home section's
  block, a vendor's page, "Linked records", Today) a status is a word. A
  quote's "Approved" is one of four plain choices and is never drawn like
  the approval of official text.
- Choices that live in the address (how a list is ordered, what it shows,
  which view of the timeline) are drawn with `AddressChoices`: plain words
  in a row, the current one bold and not a link, as the Discussion's are.
  Never tabs. The words before a row of orders are "Sort by" on every
  page; "Order by" is only ever the day an order has to be placed by.
  The usual choice is left out of the address. A choice stays
  whole on its line with the dot after it (`TIED_DOT` in `words.ts`).
- Quotes for one project: a row and the quote's page offer `CompareLink`
  ("Compare (n)") when `quote.sameProject` is 2 or more; it leads to
  `/quotes/compare`, which asks `compareQuotes` with whatever the address
  holds. That page is one table: a column per quote and, for each short
  fact, the fact's name on a line of its own above the row of values (no
  column of names, so three quotes fit at 360 pixels). From four quotes on
  each column keeps a fixed width and the table scrolls inside its own
  box (`.compare-box`), never the page; the long parts follow below, quote
  by quote.
- The payments page shows `paymentTotals` for the dates of the filter
  (handed the dates only, never the business) above the list, and says so
  in words that come from `payments.ts`. "Add payment" on a quote's page
  opens `/payments/new?quote=<id>`: the form then starts with that quote,
  its vendor (unless removed) and its business; "Paid on" starts at today.
- A home section's page draws `HomeBlock` from what `loadHomeBlock` hands
  back, for all five lists (`rowsOf` in `HomeBlock.tsx`; the add link's
  words are in `words.ts`). Any section's page draws `LinkedRecords` from
  what `loadLinkedRecords` hands back, and nothing at all when that is
  null. Neither takes an address parameter.
- To-dos: `TodoRow` (with `TodoTick`, the checkbox that marks one done in
  one tap; only someone who may manage records gets it, `canTick`) is
  used by the To-do page, Today and "Linked records". The To-do page opens
  on `QuickAddTodo` (a title and a date; Ctrl/Cmd+Enter or Save; Return on
  its own only puts the keyboard away; after a save it is empty again,
  with the cursor in the title box and Due back at what the address said)
  and draws the rows under plain headings when they are ordered by person
  or by section (the rows come in order from `listTodos`; the page only
  finds where a heading changes). `TodoForm` is the form with every field
  (`/todo/new`, `/todo/new?note=<id>`, `/todo/<id>/edit`).
- A note block gets "To-do" beside "Propose" (`canAddTodo`: whoever may
  manage records, not in a Discussion) and lists the to-dos made from the
  note wherever the note shows: the four pages that load
  `proposalsForNotes` also load `todosForNotes` and hand both to
  `toNoteBlockData`. With "Add file" (below) a note's author has seven
  actions; on a phone they take up to two rows (`decisions.css`, and the
  check in `e2e/phase3.cjs`).
- The timeline: `MilestoneRow` draws a milestone from what the rules say
  about it (`state`, `lateWords`, `tie`): `milestoneLook` gives the gray
  of what is done or past, and teal is for `timeline.nextId` alone, which
  is why a milestone's name is near-black on the timeline page and not
  the teal of other list titles. The page has two views (`?view=line`),
  both drawn from `loadTimeline`; each row of "By week" carries the id
  `milestone-<id>` that search leads to. `MilestoneForm` shows no date
  and no status box while "Tied to" names a record. The page of a to-do,
  an order deadline and a quote names the milestones tied to it
  (`OnTimeline`, drawn only when there are any).
- Today draws the two blocks `loadToday` hands over (`todos`, `comingUp`)
  directly under the countdown, always, and the line of five list links
  at its foot. The search page draws the six groups of records with one
  piece, `RecordHits`.
- Documents. How a file's bytes travel is known to one piece in the
  browser, `upload.ts` (`uploadFile(file, attachTo?)`: a file in, a
  document's id or a sentence out; it never throws), and to the two route
  handlers. Everything else goes through `useUploads(attachTo?)` in
  `Uploads.tsx`: it holds the file input for documents (`multiple`, no
  `capture`, `FILE_INPUT_ACCEPT`; the app's only other file input is the
  editor's, for one picture inside text, see "Pictures inside text"), sends what is chosen at once, one file
  after the other, and calls `router.refresh()` when every file has its
  answer (a route handler cannot redraw a page). `LibraryUpload` is
  "Upload" on `/documents` (the button, and files dragged onto the page on
  a computer; each file added just now gets "Rename" right there, because
  a phone's camera names every photo alike). `RecordFiles` is "Files (n)"
  with "Add file" on the page of a quote, a payment and a proposal, never
  inside a form; a note block has "Add file" among its actions
  (`canAddFile`, whoever may manage records, not in a Discussion) and
  lists its files wherever the note shows (the four pages that load
  `todosForNotes` also load `attachmentsFor(tx, "note", ids)`).
  `toAttachedFiles` (`attached.ts`) turns what the readers hand over into
  what a piece in the browser may be given. "Take off" asks in place
  (`takeOffQuestion`), except for a section on the document's own page,
  which is linked again with one press; a file says for itself whether it
  can be taken off (`canTakeOff`: not from a decided proposal).
  `RecordFiles` also draws `ChooseDocument` ("Choose from Documents": a
  plain box of the library's documents that are not on the record, and
  "Add") when the page hands it `choices` (`listDocumentChoices`, asked
  for only when the person may add files there): the document is put on
  the record with no upload and no second copy. The block has the id
  `files`; on a quote's page it stands before the payments, and a quote
  that has just been added opens at it (`/quotes/<id>#files`), so that
  "Add file" is on a phone's screen for the photo of the paper. The New
  quote form says so in one line above its button (`QUOTE_HINTS.files`).
- The library (`/documents`): `DocumentRow` for a row, `RenameDocument`
  as the one thing that can be changed in a row, the six orders with
  `AddressChoices` (`?sort=`), the search by name (`?q=`) and the Business
  and Section filters in one `next/form`, the "Removed (n)" fold. A
  document's page shows the file first: a PDF through `PdfDocumentPreview`
  (which loads `PdfPreview` in the browser only; pdf.js draws one page at a
  time on a canvas, fetching the file in parts from the file route with
  the size the document has, since the route's answer carries no length;
  the worker is the package's own file, the "legacy" build; a page is
  drawn with up to three dots for each point of the screen, `MAX_DENSE`,
  so small print stays sharp when a phone zooms in), a picture as
  a plain `<img>` on the file route (inside `.document-picture-frame`,
  which has its height before the picture arrives, so that nothing under
  it moves), every other kind as one sentence
  (`noPreviewWords`); "Download" is a plain link to `downloadPath`. Then
  the facts, Edit (`DocumentForm`: the name and the business), Remove,
  the linked sections with `LinkSection`, and the records it was added
  on. A removed document's page and file are for people who may manage
  records only (`notFound()` for everyone else). The side-by-side page of
  quotes lists each quote's files with its long parts; "Linked records"
  has a third part for documents; the search page draws documents with
  `RecordHits` like every other record.
- Words on screen: a file's size is "Under 1 KB", "340 KB" or "1.2 MB",
  never bytes; its type is a plain word ("Photo", "Spreadsheet"), and no
  sentence names a file format beyond PDF, Word and Excel; a sentence
  about what a milestone is tied to says "what it is tied to", not "that
  record". On a phone a row's name and every link inside a row's lines of
  facts are 44 pixels tall (`records.css`; the lists of Phase 3 follow in
  `decisions.css`).
- Pages decide who sees what with `can(user, "manage_records")` and
  `canEditRecord`, and send anyone else away from a form's address
  (`redirect`). They never work out a rule or write a refusal.

The browser test is `e2e/phase4.cjs`, with `e2e/phase4.seed.ts` (which
leaves the day and the moment it ran in `phase4-seed.json` beside the test
database, so the test can say which dates to expect). Each slice adds its
numbered parts before "Phone", its phone checks to "Phone", and its lists
to the last part ("Lists with nothing in them"). Slice 3 is parts 21 to
29; its seed also sets the opening date to 60 days from today, so the
timeline reads the same whenever the test runs. Slice 4 (documents) is
parts 30 to 35 and slice 5 (pictures inside text) parts 36 to 40; "Phone"
is 41 and the last part 42. The files it uploads
are made when the test runs, by `e2e/sample-files.cjs` (`makePdf` with a
dark block on every page, `makePng`; `seedFiles` are the five documents
the seed starts with, made again by the test to know their sizes): no
file is kept in the repository. `chooseFiles(page, button, files)` presses
a button and answers the chooser it opens, `filesSentWhile` counts the
files a page sends, `pageDrawn` and `darkDots` say whether pdf.js drew a
page of a PDF (dots are counted on the canvas, so an empty page fails),
and a file dragged onto the page is three events sent to `main` with a
`DataTransfer`. A page that is expected not to be there is asked for with
`page.request.get`, not opened: the browser reports a 404 as an error,
and the test ends by checking that none was reported.
The trials of this slice's screens (one decision of a screen taken away,
its browser check has to fail) are in `.data/probes/p4-4s/`: `probes.py`
lists them, `build.py` cuts a short test (parts 30 to 35 and the documents
block of Phone) out of `e2e/phase4.cjs`, `run.py <group>` applies a group,
runs the short test on the development server and puts the files back. Every new control that
only an Owner may have goes into `OWNER_CONTROLS` there, and the Advisor's
pages are also checked whole with `controlsOf`, so a control nobody thought
of cannot slip through. `rowsOf`, `factsOf` and `historyOf` read a list or
a record's page as one line of text (`factsOf` also takes a part of a
page); `totalsOf` reads the four totals of the payments page and
`compareOf` the side-by-side table of a project's quotes;
`heldByQuoteForm`, `heldByPaymentForm`, `heldByTodoForm` and
`heldByMilestoneForm` read everything a form holds; `weeksOf` reads the
"By week" view of the timeline (`weeksFor` says what it should read),
`lineOf` the "Timeline" view, and `hitsOf` one group of search results.
`historyOf` and `removedSays` hand back a record page's quiet lines with
the times taken out (`daysOnly`), and mark a day that stands there
without its time, so every check of those lines also checks the time.
One thing to know: what sits in a fold that is closed has no `innerText`;
read it with `textContent` (as `namesOf` does) or open the fold first.
Another: the parts build on one another. A part that adds a vendor, a
quote or a payment changes what later parts count ("Removed (14)" at the
end, the first five rows of a home section's block), so give a new vendor
a name that sorts after "Northside Electric", and bring the counts of the
last part in line. The parts of slice 3 add no vendor, order deadline,
quote or payment for that reason; what they pin of Today's "Coming up"
and of the Quotes list is the state the earlier parts leave behind. The slice 1 parts were left as they were when slice 2
added its seed data: quotes and payments in the seed hang on the vendors
that were already there.

## What the database guarantees for AI actions (Phase 5)

These hold whatever the app code does (see `drizzle/0021` and `0022`;
tests in `tests/db-security-ai.test.ts`):

- The database knows no "AI user". Everything the AI does is done in the
  name of the person it runs for (who saved the note, or pressed the
  button), with that person's rights and nothing more. What marks it as
  the AI's is a column, set when the row is added and never changeable:
  `note_sections.by_ai`, `todos.by_ai`, `proposals.by_ai`. `notes.sorted_by_ai`
  is true only while the Sorted mark is the AI's, and can change only
  together with `sorted_at`.
- **No rule lets the AI write a note's words.** A note's wording still
  changes only through its author, as before. `notes.wording_by_ai` and
  `proposals.wording_by_ai` say that a person took a wording suggestion: they
  go from false to true only, only by the author (the proposer, while the
  proposal is open), only together with a change of the words, and never
  back.
- `ai_actions` holds one row per thing the AI did (`sort`, `todo`,
  `proposal`): the note it came from (or the section, for Draft with AI),
  what it made, one plain sentence, the model that answered, when, and for
  whom. A check makes each kind point at exactly what it made. At most one
  `sort` row per note (a unique index), so two runs at the same moment
  cannot both sort a note. Adding one needs `write_notes` and your own
  name; it is added "not undone".
- Undo is recorded once: `undone_at`, `undone_by` and `undo_result` are the
  only columns that can change, only from "not undone", only by someone
  with `approve`, in their own name. Both times are checked to be the real
  time. Nothing in `ai_actions` can be deleted.
- A proposal with `by_ai` starts with nobody's approval (the person the AI
  ran for is its proposer but has not approved it). Everything else about
  proposals, approvals and official text is unchanged: the AI has no way
  to official text or to the sections other than a proposal a person
  approves.
- Nothing stores the key, what was sent, or an answer. A suggestion nobody
  takes leaves no trace.

## How the AI rules are built (Phase 5)

Everything is in `src/lib/ai/`. Read this before touching it.

- **One door.** `client.ts` is the only file that imports the Anthropic
  SDK, and it starts with `import "server-only"`. The SDK reads
  `ANTHROPIC_API_KEY` from the environment itself; the code only ever
  tests whether it is set (`aiKeyState()`), and never returns, logs or
  stores it. `tests/source-scan.test.ts` holds this in place: no other file
  imports the SDK, the key's name appears only in `client.ts`, the
  stand-in's switch (`AI_FAKE`) only under `src/lib/ai/`,
  and **no file with `"use client"` imports anything from `src/lib/ai/`,
  not even a type**. A screen component takes its types from
  `src/components/ai/types.ts` and reaches the rules through the actions in
  `src/app/(app)/ai-actions.ts`.
- **The interface.** `Ai` in `shapes.ts` has four jobs: `sortNote`,
  `draftOfficial`, `suggestWording`, `lookAtUpload`. Each hands back parsed
  JSON that is not trusted yet. The real client asks for JSON in a fixed
  shape (the schemas in `shapes.ts`); `askValidated` then checks the answer
  strictly (shape, lengths, and that every id it names was in what was
  sent), throws a bad answer away whole and asks once more. A second bad
  answer, a refusal, a time-out or a cut-off answer is a failure
  (`AiUnavailable`). Each job has one deadline for all its tries
  (`AI_DEADLINES`). The models are constants at the top of `client.ts`.
- **Never a network call inside a transaction.** Every job reads what it
  needs in one `asUser`, closes it, asks, and applies the answer in a
  second `asUser`. The second one checks again that things are as they
  were (the note is still unsorted, the official text is still the version
  that was sent). The rule functions the AI uses are the same ones people
  use, in their `...In(tx, ...)` forms, with `aiActorFor(actor)` as the
  actor: the same person, marked as the AI.
- **Off means off.** `aiAvailable(q)` is false when AI is switched off in
  Settings, or when there is neither a key nor the stand-in. Then no AI
  button is drawn, a saved note is simply not sorted, and every function
  in `src/lib/ai/` answers "off" without sending anything. A failure of
  the service is never an error for a save: the note is saved before the
  AI is asked (`after()` in `addNoteAction`), and stays Unsorted.
- **Off is asked twice.** Sorting and drafting read the setting before the
  AI is asked and again in the transaction that applies the answer
  (`applySort`, the last step of `draftOfficialWithAi`): an answer that
  arrives after an Owner switched AI off is dropped.
- **Sort with AI** (`sortUnsortedWithAi`) walks the unsorted notes that
  were never sent, oldest first, until ten got an answer. A note the AI
  could not sort (a refusal, a bad or cut-off answer, an answer that could
  not be saved) leaves no trace and does not use up the press; a failure
  of the service itself stops the walk; one press never sends more than
  thirty. `countSendableNotes` is the same question as a count: Today and
  the Daily Log page draw the button only while it is above zero (a note
  the AI found no section for, or whose sorting was undone, waits for a
  person). `sortBatchWords` has the sentences.
- **The look at an uploaded file is not a button's action.** The Documents
  page asks by itself after each upload, and a browser tab sends its
  actions one at a time, so the wait would hold up Rename. It is a plain
  request to `src/app/(app)/ai/upload-suggestion/route.ts`, which checks
  the page it came from (`fromOwnPage` in `src/lib/own-page.ts`), the
  sign-in and the permission itself (`tests/ai-upload-route.test.ts`).
- **A suggestion taken in the proposal form.** That the AI's wording is in
  the box, and the person's own words it replaced, are kept beside the
  copy of the text on the device (`writeWordingTaken` and friends in
  `src/lib/drafts.ts`; cleared with the copy), so a reload keeps the mark.
  The form sends `aiAssisted` with `wordingOriginal`; the proposal stores
  the original once, in the step that sets `wording_by_ai` (steps `0023`
  and `0024`), and its page shows it under "View original".
- **What the AI may do, and where.** `sort.ts` files a note under existing
  sections, sets the business tag when there is none, makes to-dos, and
  makes proposals (a new section, a decision). It never changes a note's
  words: the test in `tests/ai-sort.test.ts` compares them byte for byte.
  `draft.ts` makes one open proposal from a section's discussion.
  `wording.ts` and `upload.ts` save nothing at all: they hand a suggestion
  to the screen, and a person's own action (`editNote` with
  `wordingByAi`, a proposal sent with `aiAssisted`, "Link it") is what
  saves.
- **Rich text travels as blocks** (`blocks.ts`): headings, paragraphs and
  list lines as plain text. `docToBlocks` answers `null` for a text with
  anything that form cannot carry (a table, a picture, a link, a checkbox,
  a list inside a list), and then the AI button is not offered for that
  text, because the answer would replace the whole text and drop it. Bold
  and italics are not carried; the screens say so.
- **Undo** (`undo.ts`) takes back only what is still as the AI left it,
  and says in one sentence what it did (`undo_result`). A filing a person
  changed since, a proposal that was approved since, a to-do already
  removed: these stay, and the sentence says why. A note a person sorted
  since (the sort form, or the Sorted tick) is left exactly as that person
  left it, the AI's filings they kept included; a to-do that a milestone
  is tied to is kept. `toAiLine` in `log.ts`
  writes "Undone by ..." only when something was taken back, "Undo pressed
  by ..." otherwise.
- **Tests never reach the service.** Unit tests pass their own scripted
  `Ai` as an argument (`{ ai }`). `AI_FAKE=1` picks `FakeAi` (`fake.ts`),
  which answers from the words it is sent; it is set by
  `scripts/run-e2e.sh`, which also unsets the key, and by a few unit test
  files for their own process only (`tests/ai-off.test.ts`,
  `tests/ai-client.test.ts`, `tests/ai-upload-route.test.ts`). While it is in use
  Settings says "test stand-in, no real AI" and every action's model is
  `fake`, so it can never pass for the real thing. Do not add a way to
  choose the stand-in from inside the app.
- **Screens.** The mark is `<AiMark>`: the two letters, no icon. Undo is
  `<AiUndo>`, drawn only for someone who may press it. A page whose button
  waits for an answer exports `maxDuration`. On screen say "AI", never the
  company's or the model's name, except in the Settings paragraph that
  says where the words are sent.

## Output and safety (Phase 6)

Database steps: `0025`/`0026` (saved handbooks, the permission
`handbook`), `0027`/`0028` (each person's choices about emails, the
record of what was emailed, the record of backups). The newest step is
`0028`.

### Exports (`src/lib/export/`)

- **The exported words are the stored words, exactly.** There is one
  walker from a stored text to neutral blocks (`blocks.ts`); the Word
  writer (`word.ts`) and the PDF writer (`pdf.ts`) both draw from those
  blocks and never from the stored text. Add a new kind of node to the
  walker, then to both writers, with a test that opens the file again and
  reads the words back (`tests/export-word.test.ts`,
  `tests/export-pdf.test.ts`). Never trim, tidy or re-space a text on its
  way out. The one exception is in `blocks.ts` and says why.
- **An export changes nothing.** Everything is read in one transaction the
  database is told is read only (`readOnly` in `model.ts`), as the person.
  No activity line, no setting, no "last exported". The file work
  (pictures, fonts, zip) happens after that transaction has closed.
  `tests/export-changes-nothing.test.ts` compares every row of every
  table before and after. Do not add a write to an export, however small.
- **Official only unless ticked.** Without the tick, discussion and
  endorsements are not even read. The box is never ticked for anyone
  beforehand: it is not a setting and is never carried in an address. A
  handbook has no such option.
- **Made here, by plain libraries**: `docx`, `pdfmake`, `sharp`,
  `fontkit`, imported only under `src/lib/export/`
  (`tests/source-scan.test.ts`). No outside service, no headless browser.
  The fonts are in `assets/fonts/` and travel with the two export routes
  (`outputFileTracingIncludes` in `next.config.ts`); a route that makes
  such a file must be listed there or it works locally and fails online.
- The two export addresses are route handlers that take a plain form and
  answer with the file. They are not behind a layout's checks for a POST,
  so each checks the sign-in, that the form came from a page of this app
  (`fromOwnForm`) and the permission itself. A refusal sends the person
  back with a short code; the sentence for a code is fixed
  (`problems.ts`) and never travels in an address. The full export does
  the same for an archive that could not be made (`/settings?problem=`).
- A reason shown after a refusal is drawn by `ProblemNotice`
  (`src/components/export/`): the next export answers with a download,
  which leaves the page as it is, so the notice hides itself when a form
  on the page is sent and takes its code out of the address.
- **Nothing may leave the page or be cut.** In a PDF every table column
  has a set width and the columns together fill the text's width
  (`tableOf` in `pdf.ts`); never hand the PDF writer `"*"` or `"auto"`
  widths, which grow with the longest word until the table runs off the
  paper and its last columns are lost without a word. A picture is never
  wider than its place nor taller than a page, in both writers. The line
  that says who approved a text is kept on the page where the text ends
  (`keepsApprovalWithItsText`).
- On the Export page, Select all and Clear change the boxes in place
  (`SectionTicks`), so the chosen file type stays. Opened from a
  section's page (`?section=`), the page says at its top what is ticked
  and has a second Export button for the same form.
- The Advisor may export what she can read (permission `read`), with
  discussion if she ticks it. Handbooks need `handbook` (Owners).
- Dates in a file are US Central, through `src/lib/time.ts`.

### Emails about the manual (`src/lib/notices/`)

- **There is no queue.** `findDueNotices` and `findDueDigests` (`due.ts`)
  work out from the live records and the last two days of the activity
  log what should have been emailed. `send.ts` claims each one in
  `notices_sent` (one row per person, kind and key; `on conflict do
  nothing`) and only then sends it. So an email goes out once however
  many sweeps run at the same moment, and a sweep that never ran is made
  up for by the next one. A failed send is tried again by the next sweep
  that runs 10 minutes later or more, three times in all. Until then a
  sweep counts it as `failed` (still owed), so the daily address keeps
  answering 500. The morning email is swept by the daily call alone and
  is named by the day: it is tried again only when the daily address is
  called again later the same day.
- **A new kind of email** needs: the kind in the enum and in `kinds.ts`
  (label, the permission it needs, whether it starts on), its words in
  `emails.ts`, who is owed one in `due.ts`, and tests for who gets it,
  never the doer, never twice, the choice off, and the exact words.
- **Never the doer.** Something the AI did counts as done by nobody: the
  person it ran for is emailed too, and the words say "The AI".
- **Titles only.** An email holds a one-line title, a name, a date and a
  link. Never the text of a note, a proposal, an official text or a
  description: emails leave through an outside service.
- Every email goes through `sendEmail` in `src/lib/mailer.ts`, the only
  file that names the email service's key. No transaction is open while
  an email is being sent (`tests/notices.test.ts` checks it).
- An action that can cause an email ends with
  `await sendNoticesAfterThis()` (`after.ts`). It never throws: an email
  that could not be sent must not turn a saved change into an error.
- Each person's choices are their own rows (`choices.ts`), changed
  through `asUser`, with an activity line. A choice that was never made
  counts as the kind's starting value (`noticeStartsOn`).
- No test sends a real email: `tests/setup.ts` takes the service's key
  out of the environment before every test file, `scripts/run-e2e.sh`
  unsets it, and tests hand `send` in.

### The daily address, the archive, backups

- `src/app/api/daily/route.ts` is the only file that names `CRON_SECRET`
  (`tests/source-scan.test.ts`). The secret is read from the
  `Authorization` header, never from the address, compared in constant
  time, and never logged. Unset or shorter than 32 characters: 404. The
  answer is counts only: no name, address or title.
- `runDaily` (`src/lib/daily.ts`) runs three steps, each on its own: the
  emails still owed, the morning emails, and last the backup (it takes
  longer with every uploaded file, and a request that the hosting service
  cuts off must not take the emails with it). One failing does not stop
  the others; any failing, or an email still owed, answers 500. Every
  step is safe to run twice. A new daily job goes in here as a fourth step with the same two
  properties, not behind a second address.
- **These jobs act for nobody, so they use `asSystem`**: the sender
  (reads everyone's records and choices, writes `notices_sent`), the
  archive builder (reads every table) and the backup record
  (`backup_runs`). That is the full database login. Keep what they do
  with it narrow: they read, and they write only those two tables. The
  full export is checked first as the person (`can(actor, "settings")`,
  in the route) and then built by the same builder.
- **The archive** (`src/lib/archive.ts`) is one format for the daily
  backup and the full export. Its tables are the schema's tables minus
  `TABLES_LEFT_OUT` (sign-in links, sessions, the test-only switches). A
  new table is in the archive by itself; `tests/archive.test.ts` compares
  the list with the database's own. If a new table holds a secret, add it
  to `TABLES_LEFT_OUT` in the same change. Rows are written by the
  database itself as text (`to_jsonb`), in one repeatable-read read-only
  transaction, so no number passes through JavaScript and every table is
  from the same moment.
- **Where backups go** is behind `BackupStore` (`src/lib/backups.ts`:
  `put`, `list`, `remove`), today a folder named by `BACKUP_DIR`. In
  production there is no fallback folder: no place means the run is
  recorded as failed and Settings says so.
- **Old backup archives are removed** (`removeOldBackups`: older than 30
  days, and never the newest 30). That is the one place the app throws
  something away, and it is not a delete of a record: every record in an
  old archive is still in the database and in the newer archives. The "no
  hard deletes" rule is about records, and still has no exception.
- A run's problem is one of the fixed sentences in `BACKUP_PROBLEMS`,
  never an error's own words or a path: Settings shows it.
- **Settings asks for a look** (`backupStatusWords`) when the last run
  failed, when the newest good one is more than 36 hours old, and when
  none was ever recorded 36 hours after the first person was added
  (`since` in `loadBackupStatus`): the daily address records nothing when
  it is never called or its secret is not set, so this is where that
  shows.
- `LocalBackupStore` sets the mode of a folder only when it makes the
  folder. One that exists is used as it is.
- **Putting a backup back** (`src/lib/restore.ts`,
  `scripts/restore-backup.ts`) refuses anything but an empty database at
  the archive's own database step, checks every file against its
  checksum, and puts everything back in one transaction. When a table or
  column is added, the round trip in `tests/backups.test.ts` covers it by
  itself. It needs a login that may set `session_replication_role`.

### What the database guarantees (drizzle/0028)

- `notification_choices`: a person reads, adds and changes only their own
  rows, at the real time; whose a row is and its kind never change;
  nothing is deleted.
- `notices_sent`: the app's limited role cannot touch it at all. One row
  per person, kind and key; at most three tries.
- `backup_runs`: readable only with the permission `settings`, never
  writable through the limited role. At most one run a day that is
  running or worked; a finished run says when; one that worked names its
  archive; one that failed says why.
- `handbook_configs` (drizzle/0026): read with `read`, added and changed
  only with `handbook`, in your own name at the real time, never deleted;
  1 to 200 sections, none twice; one-line title.

## Pictures inside text (Phase 4, slice 5)

A picture in a note, a comment, official text or a proposal's text is a
document of the library, stored once and referred to by its id. Nothing
else about it is ever stored in a text: no address, no bytes, no size, no
alt text. There is no database step for this slice and there are no link
rows: which texts show a document is read from the texts themselves.

**Rules.**

- The node is `{ type: "picture", attrs: { documentId: "<lower-case uuid>" } }`,
  a block (`PICTURE_TYPE`, `pictureIdOf`, `pictureIds` in
  `src/lib/richtext.ts`). `sanitizeDoc(input, { pictures: true })` keeps
  it; the default is closed and drops it, along with every `image` node
  and every address. Only four callers open it: official text
  (`official.ts`), a proposal's proposed text and a proposal's comment
  (`proposals.ts`), and a note and its comment (`notes.ts`). A proposal's
  "Why" and the long text of an operations record (`records.ts
  readLongText`: vendor, order, quote notes, a to-do's description) stay
  closed. A text holds at most `MAX_PICTURES` (30). A picture is kept only
  where the editor puts one, as a block of its own: straight in the text,
  in a list item, a checkbox item or a table cell (`PICTURE_PARENTS`);
  anywhere else it is dropped and the words around it stay. A `picture`
  node that was sent with words inside it is not a picture: like any node
  the editor does not produce, its words are kept as a plain paragraph.
  `withoutPictures(doc)` takes the pictures out of a text and leaves the
  rest alone; the editor uses it on a copy kept on the device when the
  place takes no pictures (it could not read that copy at all otherwise).
- `isEmptyDoc(doc)` is "no words and no picture". Anything that asks "is
  there text here" asks it (the first official text of a section, a note,
  `sectionsWithContent` in `today.ts`), never the plain copy alone: a text
  that is one picture is not empty.
- `checkPictures(tx, actor, doc, alreadyThere)` (`src/lib/text-pictures.ts`)
  is called by every save of a text that takes pictures, on the `tx` of
  that save. For each picture that is not in one of the `alreadyThere`
  texts (what is stored now) it needs `manage_records`, a document that
  exists and is not removed, and a kind that can stand inside text
  (`isTextPictureKind` in `record-fields.ts`: jpeg, png or webp; not a
  PDF, not HEIC); it
  holds those document rows with `for update`, in id order, so Remove
  cannot slip in between. A picture that is already in the stored text is
  kept without any of that, so someone without `manage_records` never
  loses a picture by saving words. **A new way to save such a text must
  call it.** Its four refusals hold no "reload" (both proposal forms show
  them).
- `textUsesOf(q, documentId, ...)` (`src/lib/text-picture-uses.ts`, its
  own file so `notes.ts` and `proposals.ts` can use `text-pictures.ts`
  without a circle of imports) reads which stored texts show a document:
  every version of official text, proposals' proposed texts, notes with
  their earlier wordings, comments on notes and on proposals. It asks the
  database with `jsonb_path_exists` (same on both engines). Removed notes
  and old versions count: nothing a text ever showed may disappear.
- `removeDocument` is refused while any stored text shows the document
  (`shownInTextSentence`). A picture that no saved text shows (its note
  was thrown away before saving) is an ordinary document and can be
  removed. Nothing clears such unused pictures by itself.
- `recordDocument(..., { forText: true })`, reached through
  `uploadFile(file, undefined, { forText: true })` and
  `recordDocumentAction`, refuses a file that is not a picture before
  anything is written (`notAPictureForText`). There is no second path for
  a file's bytes.
- Comparing versions (`diff.ts`): pictures stand in the compared texts as
  a marker (a private-use character neither text holds) around the id, so
  a picture added, taken out, swapped or moved is a change of content,
  never "only the formatting". `DiffPart.picture` carries the id;
  `partsForDrawing` takes out the line breaks around a picture for the
  screen. `docToText` and everything stored are untouched.
- Search is unchanged: a picture is not a word.

**Screens.**

- `<RichText>` draws a picture from the id alone:
  `<a class="rt-picture" href=documentPath(id)><img src=documentFilePath(id) alt="Picture" data-document-id loading="lazy">`.
  The picture is itself a link, so `<RichText>` is never placed inside a
  link or a button. Sizes are in `globals.css`: never wider than the text,
  never taller than 70% of the screen, its own size when smaller; in a
  table cell the screen's width bounds it.
- The editor (`RichTextEditor`) takes `pictures?: "add" | "keep"`. Left
  out, it is the editor as before and drops any pasted picture (record
  forms; a comment or a new note of someone who may not add pictures).
  `"add"` draws "Picture" among the formatting buttons and takes one
  picture file pasted or dropped with no words beside it. `"keep"` only
  keeps (and lets take out) the pictures of a stored text, for someone
  without `manage_records` who edits it; no role the app ships with gets
  there, it exists so a role added later cannot silently lose pictures.
  Which one a place gets is decided once: the layout says whether the
  person may add pictures (`MayAddPictures` in `TextPictures.tsx`), each
  place asks `usePicturesFor("stored text" | "new text")`, and the answer
  is `picturesSetting` in `record-fields.ts`. No browser test reaches
  `"keep"`, so `tests/editor-pictures.test.ts` pins it: the three answers,
  and that the editor's list of extensions for `"keep"` (`EXTENSIONS`,
  exported for that test) reads a text with a picture and writes it back
  unchanged.
- The editor holds the app's second file input (one file, no `capture`,
  `PICTURE_INPUT_ACCEPT`: three kinds, never `image/*`). A picture is sent
  first and put into the text only when its document id has arrived;
  meanwhile a line "Sending picture…" stands at its place, drawn over the
  text (a widget decoration), never part of the text and never in the copy
  kept on the device. Save, and a form's own button through
  `EditorControl.problem()`, are refused while that line stands. The way
  out of a picture that is slow or stuck: once Save has been refused, the
  button "Leave the picture out" is drawn under the editor
  (`leavePictureOut`: the line goes, the bytes stop through the `signal`
  of `uploadFile`, Save is free). Deleting the line's place, and Start
  over, give the picture up the same way. A second picture pasted or
  dropped meanwhile is answered with "Add pictures one at a time."
- Why a picture did not arrive is kept in a state of its own
  (`pictureError`), not in `error`, which the next key pressed clears: the
  answer comes while the person types on. It goes when the next picture
  is started, on Start over and after a save, and is brought into view.
- A picture that has just come into the text is never left selected (the
  next key would type over it): the cursor goes to the line under it, and
  one is made if there is none. A tap or click selects a picture and shows
  the row "Picture: Remove picture", which stays on screen while the text
  scrolls; that button is the only way to take a picture out on a phone.
  The formatting buttons and that row stick as one piece (`.editor-tools`),
  the row under the buttons; neither sticks on its own, or the one would
  lie over the other.
- A paste that holds any words is left to the editor as before, whatever
  file comes with it (text copied from Word or Excel arrives with a
  picture of itself). A pasted `<img>` becomes a picture only when it
  carries `data-document-id`, or an address of this app's own file route;
  only the id is taken. Every other pasted image is dropped.
- `DiffView` draws a picture part small (160px), with the words "Picture
  added" or "Picture taken out" above it; the one taken out is gray.
- A document's page lists "Shown in text (n)" and, for a picture that a
  text shows, a sentence in place of Remove.

The trials are in `.data/probes/p4-5/` (rules: `probes.py`, `run.py`) and
`.data/probes/p4-5s/` (screens: `build.py` cuts parts 36 to 40 and the
pictures block of "Phone" out of `e2e/phase4.cjs` into a short test).
In the browser test, `picturesDrawn(scope)` waits for every picture of a
part of the page and says how wide each file is (0 is one that did not
load): ask it before reading a position or taking a picture of the page.
`pasteInto` and `dropOn` hand a text box what a paste or a drop would;
`holdUploads` holds back the files a page sends until they are let go,
and `refuseUpload` has the next one refused with a sentence.

## The proposal form never loses what was typed

The form for a new proposal and the edit page (`ProposalForm`) hold the
title, the "Why", the business and the proposed text in the open page. A
reload would lose all but the text, so these two forms are never answered
with "Reload the page". Every sentence `createProposal`, `editProposal` and
their two actions can refuse with says what happened and what the person
can do on the form as it stands: choose again, press the button again,
copy what was typed, or (signed out, a sentence shared by every button in
the app) sign in again in a new tab and come back. Where a button on a
proposal's own page is refused for the same reason (not found, decided
meanwhile, could not be read), the form has a sentence of its own
(`requireOpen(row, "edit form")`, `NOT_FOUND_WHILE_EDITING`,
`FORM_UNREADABLE`) and the page's buttons keep "Reload the page", which is
right there. `tests/form-redraw.test.ts` checks every refused press of the
two forms for the word "reload"; a new refusal gets a case there.

- When a press of the form is refused, for whatever reason, its page is
  drawn again in place, in the same answer: `createProposalAction` and
  `editProposalAction` hand `runAction` an `afterRefusal` that calls
  `refresh()` from `next/cache` (`redrawFormPage` in
  `src/app/(app)/proposals/actions.ts`). The form is not rebuilt, so it
  keeps everything; it is handed the sections and the official text as they
  are now. For a new proposal the editor then sees that its text was typed
  against an older version and shows its notice with "The official text
  now" and the two choices; on the edit page the new official text appears
  above the proposed text and the next Save changes sends that version.
- The redraw must never take the form away. Where the page would no longer
  show the form (the proposal was decided or endorsed meanwhile, the
  section archived, the person may no longer propose), drawing it again
  would send the person elsewhere, and their typed words with it. So the
  action asks first, with the same helpers the pages use
  (`newFormStillShown`, `editFormStillShown`), and otherwise leaves the page
  as it is with the refusal on it. `tests/form-redraw.test.ts` holds every
  case; the browser tests check what the person then sees.
- For the same reason the address of the New proposal page always names
  the section the form is about (a note filed under one section leads there
  by a redirect), and the edit page decides with `canEditProposal` alone.
- What a box on the form shows is what is sent. The list of sections can
  change under an open form, so a section that is no longer offered counts
  as the first line of its box, "Choose a section" (`offered` in
  `ProposalForm`), and a press is refused. A place that has gone (where to
  add a section, where to move one) is different, because the first line of
  its box, "Top level", is a real place: the app would ask the person to
  choose and then take no choice for an answer. So that box then shows a
  first line that is not a choice, "Choose where it should go"
  (`placeGone`), and a press sends nothing until a place is picked, "Top
  level" included. The edit page of a move does the same when the place it
  was going to has been archived since.

## Text kept on a device belongs to the person who typed it

Unsaved text (official text, a proposal's text, a note, a comment) is kept
in the browser under a key that starts with the signed-in person's id
(`src/lib/drafts.ts`; `tests/drafts.test.ts`). The id comes from one small
context, `DraftOwner`, set in the layout of the signed-in pages and read
with `useDraftOwner()`. A piece that keeps such a copy must sit under that
layout (it throws otherwise, rather than fall back to a key shared by
everyone). Nothing is cleared at sign-out: on a shared device the next
person is simply never offered it, and its owner finds it again.

One browser holds one sign-in, and the layout (with the name at the bottom
of the menu and the id above) is drawn once and kept while a person moves
between pages. So a page left open would go on showing one person's name,
and offering their copies, while everything saved from it was recorded for
whoever signed in last from another page of the same browser. `SamePerson`,
in the same layout, closes that: each time a page is loaded it writes the
person's id to the browser's shared storage (`ppf:signed-in`), it listens
for another page writing a different id, and then loads itself again, once
(the page that comes back writes the new id, so the pages agree). A second
page opened by the same person causes no reload, which is what "sign in
again in a new browser tab" after being signed out relies on. Nothing is
written at sign-out. Storage access is wrapped, so a browser that blocks it
changes nothing. The page that loads itself again loses what was typed on
it and not kept on the device (a proposal's title and "Why"); it could no
longer have saved that under the right name. Settings and the activity
log are outside that layout, so each draws `SamePerson` itself; a new page
outside it needs the same. The id is written when a page is loaded, not
each time the piece is drawn: it keeps the id it last wrote while the
loaded page lives, and drawn again for that id it only compares. The
browser's Back can show a copy kept from before someone else signed in,
and writing that id again would make the other person's page load itself
again and lose their title and "Why" (part 26b of `e2e/phase3.cjs`).

## What the database guarantees for people and sections

These bind the app's limited role (see `drizzle/0009` and `0011`). Setup
scripts, sign-in and database steps have full access and are not bound.

- No two people have the same name. Names are compared in one standard
  form (`user_name_key`): capitals, extra spaces, other forms of the same
  letters and characters that draw nothing do not count. A removed person
  who never signed in does not hold their name, so a mistyped email address
  can be removed and the person added again.
- A stored name has no character in it that cannot be seen, and no tab or
  line break. `src/lib/names.ts` holds the same list as the database
  (`unseen_characters()`), and `tests/names.test.ts` checks that they agree.
  Letters that merely look alike (a capital I for a small l) are not caught.
- A person's name can change only until they have signed in for the first
  time. Their email address, when and by whom they were added, and when
  they last signed in are out of the app's reach altogether. Someone added
  back keeps the name they had (`AddUserResult.keptName`).
- A person is added and removed in your own name, and "last changed by /
  at" is stamped by the database. A section is added and archived in your
  own name; when and by whom it was added never change; "last updated by"
  is whoever changed its name or its "last updated" time (reordering,
  moving and archiving are not content changes and leave it alone).

## Times are the real time

For the app's limited role, the database only accepts the current time (an
hour either way) wherever a record says when something happened: on every
new record, and on the time a proposal is decided, a person removed, a
section archived or marked as updated, a note sorted or removed
(`recent_time_only` in `drizzle/0009` and `0011`;
`tests/db-security-times.test.ts` holds the full list). Its refusal has the
code `PPF02`, which `runAction` turns into a message about the clock of the
computer that runs the app.

Operations records (Phase 4) are under the same rule for when they were
added and removed. The dates a person types on them (due, order by,
received, last contacted and the like) are not times something happened:
they are plain calendar days and may be past or future.

The `now` options on the rules exist for tests. A test or a test seed that
needs a time in the past needs the `allow_set_time` switch: a row in
`system_flags`, which only code with full database access can see or set.
`withTestDatabase()` switches it on for each test file;
`withRealTimeOnly(...)` switches it off around the tests of the rule itself;
the browser-test seeds (`e2e/*.seed.ts`) switch it on and take it away again
before the app starts. Nothing in `src/` sets it, and nothing ever should.

## When you add a database table

1. Add it to `src/db/schema.ts` with `created_at`, `created_by`, `updated_at`,
   `updated_by` where it makes sense, then run `npm run db:generate`.
2. In a migration, turn on row level security for it, add policies, and grant
   `ppf_app` only what is needed. Never grant DELETE. The standard to copy
   is `drizzle/0013_records_security.sql` (see "What the database
   guarantees for records" above), not `0001`, which later steps had to
   tighten.
3. `tests/db-security.test.ts` fails if a table has no row level security or
   if `ppf_app` can delete from it.

## When you write a database step

- There are two kinds, as in `0010` and `0011`: `npx drizzle-kit generate
  --name <name>` for a change to `src/db/schema.ts`, and `npx drizzle-kit
  generate --custom --name <name>_security` for rules written by hand.
  Never edit a step that has been applied to a real database.
- All the steps a deploy has to catch up on run in ONE transaction. Since
  `0009`, every proposal that a step touches leaves a check waiting for the
  end of that transaction (`proposals_applied_at_commit`), and the database
  refuses `ALTER TABLE "proposals"` while checks are waiting ("pending
  trigger events"). So a step that updates existing proposals must run
  `SET CONSTRAINTS ALL IMMEDIATE` straight after the update, before any
  further `ALTER TABLE` on proposals in the same deploy, in that step or a
  later one. Without it the deploy stops (nothing is harmed, but nothing is
  applied). It only shows on a database that already holds proposals, never
  on an empty one. `tests/carryover.test.ts` applies a made-up later step
  both ways to a database with proposals.
- A step that changes how names are compared (`user_name_key`,
  `unseen_characters`) must drop the index `users_name_unique` first, create
  it again afterwards, and rename people whose names now collide, with a
  line in the activity log, as `0011` does.
- Write every unusual character as its number (backslash, u, four hex
  digits), never as the character itself: `0011` is plain ASCII on purpose,
  so nothing in it is invisible. In TypeScript use
  `String.fromCodePoint(0x200b)`. And in a pattern, list the space
  characters one by one: what the shorthand `\s` covers differs between the
  embedded database and a real server.
- The rules that say "in your own name" and "the real time" bind the role
  `ppf_app` by its name. If production ever connects under another role
  name, those rules have to move with it.
- Add a case to `tests/carryover.test.ts` that starts from the step before
  yours, with the kinds of records a real database would hold.

## Before calling work done

```bash
npm run lint && npm run typecheck
npm test
TEST_DATABASE_URL=postgres://... npm test   # when a Postgres server is available
npm run build && scripts/run-e2e.sh start   # browser test, computer and phone sizes
```

Add tests for new rules in `tests/` and new screens in `e2e/` (one
`e2e/phaseN.cjs` per phase; an optional `e2e/phaseN.seed.ts` puts test-only
starting data into the fresh database). Look at the phone screenshots
yourself before showing them to the owner.

In a browser test, take pictures with `shot()` from `e2e/helpers.cjs`. It
first waits until the page has finished starting up in the browser
(`settled`). Taking a picture marks every text box for a moment, and on a
page that is still starting up the development build reports that as an
error ("A tree hydrated but some attributes ... didn't match"), which the
test would then count as an error of the app.

For each database rule, and each check in `src/lib`, make sure a test fails
when the rule is taken away. The way to check: copy `src`, `tests` and
`drizzle` to a scratch folder, take ONE rule away there with a one-line
change, run the tests, and see that at least one fails; then the next rule.
The scripts used so far are kept on the build machine, outside the
repository, in `.data/probes/r3hmut/` (the first review) and
`.data/probes/r5a/` and `r5b/` (the second: database rules, then readers
and wording) and `.data/probes/r6c/` and `r6d/` (the third: rules layer,
then what the screens' actions decide) and `.data/probes/r7/` (the fourth):
`list.sh`
has one line per rule, `all.sh` runs them all, and
from `r5a` on `syntax.ts` first checks that a change has not simply broken
the file, which would look like "noticed" for the wrong reason. Phase 4
keeps one folder per slice, `.data/probes/p4-1/` for the first (the
permission, home sections, vendors, order deadlines): `probes.py` has one
entry per rule (the exact text, and what replaces it), `run.py` runs them
(`run.py D4` only those whose label matches), `syntax.py` is the check
that nothing was merely broken. What the screens of that slice decide
(who is shown which control, what a form sends, the sizes and wrapping on
a phone) was tried the same way against the browser test, from
`.data/probes/p4-1s/`: `probes.py` lists each change with the check that
has to fail, `run.py batch2` applies a group of changes that cannot hide
one another and runs `e2e/phase4.cjs` on the development server, and
`run.py S1` runs one that stops the test on its own. The rules of the
second slice (quotes, payments) have `.data/probes/p4-2/`, built the same
way: `run.py` runs every entry of `probes.py` four at a time, `run.py Q`
only those whose label starts so, and it says BROKEN where a change left
no test passing at all (a slip in the probe, not a rule that is watched).
Its screens were tried like those of the first slice, from
`.data/probes/p4-2s/`: `run.py A` and `run.py B` each apply a group of
changes that cannot hide one another (every change has a check of its
own that has to fail), and `run.py S1` to `S5` one change each that makes
a press never go through, so that the test stops on the spot (a form
that keeps its own copy of `seen`, a form that sends what its box no
longer shows). A check that reads a part of a page which a change might
take away uses `saysOf` or `leadsTo` in `e2e/phase4.cjs`: it then fails
with "missing" instead of stopping the whole test after half a minute.
The rules of the third slice (to-dos, milestones, the timeline, Today,
search) have `.data/probes/p4-3/`, the same runner with 550 entries
(`run.py T` for the to-dos, `M` and `N` for milestones, `L` the timeline,
`Y` Today, `H` section pages, `S` search, `A` the action files, `D` the
database). Its screens were tried from `.data/probes/p4-3s/`: `run.py`
for the rules the screens engineer added to `src/lib` (the two orders of
quotes, the words of a to-do's due date), `run-screens.py A` for a group
of changes to the screens, `B` and `S1` for one change each.
The rules of the fourth slice (documents) have `.data/probes/p4-4/`, the
same runner with about 570 entries, one file per layer: `run.py D` and
`L` for the database (documents, links), `F` the file store, `G` which
part of a file is asked for, `K` the kinds of file and the names of
downloads, `W` the words, `R` the rules, `U` the route a file is sent to,
`S` the route that serves one, `A` the action file, `V` the readers, `Q`
search, `H` section pages. An entry there may hold several changes that
only show when they are made together, and `check.py` says which entries
no longer fit the files as they are. `live/run.sh dev` (or `start`)
starts the app on a fresh database and talks to the two file routes over
HTTP the way a browser does (a session cookie, an `Origin` header): the
one check of what Next.js itself does to a route handler's answer.
These folders are lost whenever the build machine is replaced; the method
is what matters. Where two layers refuse the same thing with the same words (the app
first, the database behind it), taking one away cannot be seen from
outside: test each on its own where you can (as
`tests/database-refusals.test.ts` does) and say so in your report where you
cannot. One such pair in every record's rules: an edit first locks the row,
which the database already refuses to someone without the permission, so
the check after the change itself (`requireChanged`) is never reached that
way. Its tests put a stand-in in the database for a moment, a trigger that
quietly skips every change to that table ("a change ... that the database
does not make" in `tests/quotes.test.ts` and its neighbours); a new kind
of record gets the same test. Another such pair: an action first asks
whether an id that came from the browser is an id at all, and the rule
behind it asks again, with the same sentence. A third, in documents: a
file is not taken off a decided proposal, which the rule says first and
the database says again with `PPF05`, put into the same sentence; taken
away together they are noticed, and the database's half on its own by
the tests that decide the proposal in that very moment. And where a
rule's permission check and the
lock behind it answer with the same sentence, the tests pin the order
instead: someone without the permission is told so before anything else
is looked at (a wrong name, a document that is not there).
Tests of what happens "at the same moment"
(`tests/same-moment.test.ts`, `tests/same-moment-records.test.ts`) only
run against a real Postgres server.

## Things worth knowing

- This is Next.js 16: read the bundled docs (see `AGENTS.md`) before using an
  API from memory. `cacheComponents` is off on purpose: every page is behind
  sign-in and rendered fresh.
- Local development and tests use PGlite (Postgres inside the process).
  Production uses a real Postgres through `DATABASE_URL`. Both are tested.
- The editor (`RichTextEditor`) is loaded only in the browser, on demand, so
  it uses `immediatelyRender: true`. Keep it out of server rendering.
- Comparing two versions (`src/lib/diff.ts`): `compareDocs` answers
  "formatting" when the words are the same, with `links` and `checks` set
  when a link's address or a ticked checkbox differs, which is more than
  layout. `diffWords` drops the unchanged start and end first; read the
  comment on `MAX_DIFF_WORDS` before touching the limit, it is what keeps
  one comparison to about 13 MB. Its last step joins changes that have only
  unchanged spaces on one line between them, so a reworded sentence reads
  as one removed run and one added run (never across a line break or a
  tab, which is the next paragraph, list item or table cell; never where
  words were only added or only removed). The spaces go into both runs:
  both texts are still rebuilt exactly from the parts. `diffPieces` is the
  comparison before that step, for tests that count changes.
- Drawing it (`DiffView`): a changed run made only of words and single
  spaces is laid out as ordinary text (`run-plain`), so that where one of
  its lines ends on a phone the space there is not crossed out or
  underlined. A run with a line break, a tab or two spaces in a row keeps
  the layout that shows every one of them. Two changes get a little air
  between them only where no space separates them (`touching`).
- A button press can arrive twice (a lost answer, a second device). Saving
  official text that is already exactly the official text answers "no
  changes" before anything else is checked, and a second endorsement by the
  same person is quietly not added (`tests/same-moment.test.ts`).
- JSON stored in Postgres can come back with its fields in a different
  order. Compare documents with `sameDoc`, and anything else stored as JSON
  field by field (as `sameStructureChange` does), never with
  `JSON.stringify`.
- Inside `asUser(...)` or any transaction, run every query on the `tx` you
  were given. A query on another handle (`asSystem`, a second `asUser`) from
  inside it waits forever on the embedded database, which has one connection.
- The editor has auto-formatting switched off (`enableInputRules` and
  `enablePasteRules` are false) so typed characters such as `*` and `_` are
  never swallowed. Keep it that way: words are stored exactly as typed.
