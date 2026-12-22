import { eq, isNotNull } from "drizzle-orm";
import { type Queryable, type Tx, sqlState } from "@/db/client";
import { sections, users } from "@/db/schema";
import { type BusinessTag, parseBusinessTag } from "./business";
import { type Actor, AppError, can } from "./permissions";
import { NO_SECTION_CHOICE, type RecordsKind, UNASSIGNED_CHOICE } from "./record-fields";
import { type RichDoc, docToText, isEmptyDoc, sameDoc, sanitizeDoc } from "./richtext";
import { type SectionNode, findNode, isUuid, loadTree } from "./sections";
import { formatDate, formatDateKeyShort, formatDateTime, isDateKey } from "./time";
import { listAssignable } from "./users";

/**
 * What every kind of operations record shares (Phase 4: vendors, order
 * deadlines, quotes, payments, to-dos, timeline milestones, documents).
 *
 * Each kind has a rules file of its own (`vendors.ts`, `orders.ts`, ...)
 * built from the pieces here. Do not copy any of them into those files.
 *
 * Which fields are what:
 *  - One-line names are single-spaced with nothing at the ends, and never
 *    reworded (`cleanLine`).
 *  - Long text is rich text, kept exactly as typed (`sanitizeDoc`).
 *  - Dates a person types are calendar days, past or future (`parseDay`).
 *  - Amounts are values, not words (`src/lib/money.ts`).
 */

// ------------------------------------------------------------------ lengths

// One place for the lengths and for what the lists are called:
// `record-fields.ts`, which a form in the browser can import too.
export {
  NAME_MAX,
  NO_SECTION_CHOICE,
  RECORDS_KINDS,
  RECORDS_KIND_LABELS,
  RECORDS_KIND_PATHS,
  type RecordsKind,
  SHORT_LINE_MAX,
  UNASSIGNED_CHOICE,
  isRecordsKind,
} from "./record-fields";

/** A list that grows stops at this many rows, with a sentence saying so. */
export const LIST_SHOWN = 200;
/** How many rows of its list a home section's page shows, above "Open the full list". */
export const HOME_BLOCK_SHOWN = 5;

/** A page of a list: the rows shown, and whether there are more than fit. */
export type RecordList<T> = { rows: T[]; more: boolean };

/** Cut a list that was read with one row to spare (`limit + 1`) down to `limit`. */
export function cutList<T>(rows: T[], limit: number = LIST_SHOWN): RecordList<T> {
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/**
 * A to Z the way a person reads a list: capitals and accents do not
 * count, and "Shop 9" comes before "Shop 10". Done here and not by the
 * database, so that the order is the same on every database the app runs on.
 */
export const aToZ = new Intl.Collator("en", { sensitivity: "base", numeric: true });

// ------------------------------------------------------ the lists and their home sections

export type RecordsHomes = {
  /** The section that is the home of each list (it may have been archived since: see `homeSection`). */
  byKind: Map<RecordsKind, string>;
  /** The list a section is the home of, by section id. */
  bySection: Map<string, RecordsKind>;
};

/**
 * Which manual section is the home of which list, both ways. A home
 * section's page shows its list (7.1 Vendor Contacts shows the vendors).
 * The mark was put on the section by first-time setup and stays with it
 * through renames and moves; nothing here, or anywhere in the app, finds a
 * section by its name. A list can have no home (on a database whose
 * starting sections had been renamed before the lists existed): it is then
 * reached from Today.
 */
export async function loadRecordsHomes(q: Queryable): Promise<RecordsHomes> {
  const rows = await q
    .select({ id: sections.id, kind: sections.recordsHome })
    .from(sections)
    .where(isNotNull(sections.recordsHome));
  const homes: RecordsHomes = { byKind: new Map(), bySection: new Map() };
  for (const row of rows) {
    if (!row.kind) continue;
    homes.byKind.set(row.kind, row.id);
    homes.bySection.set(row.id, row.kind);
  }
  return homes;
}

/**
 * The home section of a list, for a link to it: only while that section is
 * among the sections in use (not archived, and not under an archived one).
 */
export function homeSection(homes: RecordsHomes, tree: SectionNode[], kind: RecordsKind): SectionNode | null {
  const id = homes.byKind.get(kind);
  return id ? findNode(tree, id) : null;
}

// ---------------------------------------------------------------- refusals

/**
 * The forms of operations records hold several typed fields in the open
 * page, and a reload would lose them. So nothing a record form is answered
 * with ever says "reload": every refusal says what happened and what to do
 * on the form as it stands (`tests/record-forms.test.ts` walks every one).
 * A button on a list or on a record's own page holds nothing typed, and
 * may say it.
 */
export const STILL_ON_THIS_PAGE = "What you typed is still on this page: copy it if you want to keep it.";
export const FORM_UNREADABLE =
  "That could not be read, so nothing was saved. What you typed is still on this page: press the button again.";
export const NO_PERMISSION = "You don't have permission to do that.";

/**
 * How a kind of record is called in a sentence to a person: "vendor",
 * "order deadline", "quote", "payment", "to-do", "milestone", "document".
 */
export type Thing = string;

/** A press of a button on a list or on the record's page, for a record that is not there. */
export function goneSentence(thing: Thing): string {
  return `That ${thing} could not be found. Reload the page and try again.`;
}

/** The same, told to an edit form (which stays open with everything typed). */
export function goneWhileEditing(thing: Thing): string {
  return `That ${thing} could not be found, so nothing was saved. ${STILL_ON_THIS_PAGE}`;
}

/** A change to a record that has been removed (a button on a list or on the record's page). */
export function removedSentence(thing: Thing): string {
  return `That ${thing} was removed. Restore it first.`;
}

/** The record was removed while its edit form was open. `byName` is who removed it, when known. */
export function removedWhileEditing(thing: Thing, byName: string | null): string {
  return `${byName ?? "Someone"} removed this ${thing} while you had it open, so nothing was saved. ${STILL_ON_THIS_PAGE}`;
}

/**
 * Someone else changed the record while its edit form was open. The form's
 * page is drawn again in place after this refusal (`redrawFormPage`), so
 * the next press of Save goes through.
 */
export function changedWhileEditing(thing: Thing, byName: string | null): string {
  return `${byName ?? "Someone"} changed this ${thing} while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.`;
}

/** The same, when it was the person themselves (another window, or their phone). */
export function changedByYouWhileEditing(thing: Thing): string {
  return `You changed this ${thing} somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.`;
}

/**
 * The database has the last word on permissions. If it changed no row (for
 * example the person's role changed a moment ago), say so instead of
 * recording a change that did not happen. Call it with what `.returning()`
 * handed back, before writing the activity line.
 */
export function requireChanged(rows: unknown[]): void {
  if (rows.length === 0) throw new AppError(NO_PERMISSION);
}

/**
 * For an INSERT of a record: the database refuses a new row from someone
 * who may not manage records (their role changed a moment ago, after this
 * request had read it). Unlike a refused change, which is silent, that
 * refusal arrives as an error; this puts it into the same words. Use as
 * `.catch(notAllowedByDatabase)` on the insert. (Once the database has
 * refused a row, nothing more can be read in that transaction.)
 */
export function notAllowedByDatabase(error: unknown): never {
  if (sqlState(error) === "42501") throw new AppError(NO_PERMISSION);
  throw error;
}

// ------------------------------------------------------------ one-line names

type Range = readonly [first: number, last: number];

/**
 * Characters that cannot be part of one line: the control characters (tab
 * and the line breaks are among them) and the two separator characters
 * that also start a new line. `cleanLine` turns every one of them into a
 * space; the database refuses them in a stored one-line name (`one_line`
 * in drizzle/0013_records_security.sql has the same list, apart from the
 * very first character, which no stored text can hold at all;
 * tests/records.test.ts checks that the two agree). Given by their
 * numbers, so that nothing in this file is invisible.
 */
export const NOT_IN_ONE_LINE: readonly Range[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x2028, 0x2029],
];

const escaped = (code: number) => `\\u${code.toString(16).padStart(4, "0")}`;
/** A run of spaces of any kind, tabs, line breaks and the characters above. */
const BETWEEN_WORDS = new RegExp(
  `[\\s${NOT_IN_ONE_LINE.map(([first, last]) => `${escaped(first)}-${escaped(last)}`).join("")}]+`,
  "g",
);
/** Half of a two-part character (an emoji cut in two by a paste): the database cannot store it. */
const HALF_A_CHARACTER = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

type LineOptions = {
  /** What the field is called on screen. Refusals name the field by it. */
  label: string;
  /** The longest it can be (`NAME_MAX` or `SHORT_LINE_MAX`). */
  max: number;
  required?: boolean;
};

/**
 * Read a one-line name coming from a form: a to-do's title, a vendor's
 * name or company, "what is being ordered" and the like. A run of spaces,
 * tabs or line breaks becomes one space and none stay at the ends, so two
 * names can never differ only by spaces nobody can see. The words are
 * never changed, and nothing else is refused: a small picture typed on a
 * phone is fine.
 *
 * A field that is left empty comes back as null (that is how "nothing" is
 * stored), unless it is `required`: then it is refused, naming the field.
 */
export function cleanLine(value: unknown, options: LineOptions & { required: true }): string;
export function cleanLine(value: unknown, options: LineOptions): string | null;
export function cleanLine(value: unknown, options: LineOptions): string | null {
  if (value !== null && value !== undefined && typeof value !== "string") throw new AppError(FORM_UNREADABLE);
  const typed = value ?? "";
  if (HALF_A_CHARACTER.test(typed)) throw new AppError(unsavableCharacter(options.label));
  const line = typed.replace(BETWEEN_WORDS, " ").trim();
  if (line === "") {
    if (options.required) throw new AppError(`Fill in "${options.label}" before saving.`);
    return null;
  }
  if (line.length > options.max) {
    throw new AppError(`"${options.label}" can be up to ${options.max} characters. This is ${line.length}.`);
  }
  return line;
}

function unsavableCharacter(label: string): string {
  return `"${label}" has a character in it that can't be saved (it may have come from a paste, or half of an emoji). Type that part again.`;
}

/**
 * Read a field that is kept as typed apart from spaces at its ends: a
 * vendor's phone number and email address. It is one line all the same:
 * a line break or another character that cannot be part of a line is
 * refused in a plain sentence (links to call and to write are built from
 * these). Left empty, it comes back as null.
 */
export function cleanAsTyped(value: unknown, options: { label: string; max: number }): string | null {
  if (value !== null && value !== undefined && typeof value !== "string") throw new AppError(FORM_UNREADABLE);
  const typed = (value ?? "").trim();
  if (typed === "") return null;
  if (HALF_A_CHARACTER.test(typed)) throw new AppError(unsavableCharacter(options.label));
  for (const character of typed) {
    const code = character.codePointAt(0) ?? 0;
    if (NOT_IN_ONE_LINE.some(([first, last]) => code >= first && code <= last)) {
      throw new AppError(
        `"${options.label}" has a line break or a tab in it, or another character that can't be seen. Type it again on one line.`,
      );
    }
  }
  if (typed.length > options.max) {
    throw new AppError(`"${options.label}" can be up to ${options.max} characters. This is ${typed.length}.`);
  }
  return typed;
}

/**
 * May this person open the edit form of this record? They may manage
 * records, and the record exists and has not been removed. The edit pages
 * ask this, and so does the redraw after a refused save (`redrawFormPage`
 * in src/lib/actions.ts), so that the two can never disagree.
 */
export function canEditRecord(
  actor: Pick<Actor, "permissions">,
  record: { removedAt: Date | null } | null,
): boolean {
  return can(actor, "manage_records") && record !== null && record.removedAt === null;
}

// ------------------------------------------------------- a business that is required

export const CHOOSE_A_BUSINESS = "Choose a business: Garden Center, Coffee Shop or Both.";

/**
 * Read the business of a record that must have one (a quote, a payment:
 * the two businesses' money has to be separable). The other records read
 * theirs with `parseBusinessTag`, where empty means "none".
 */
export function requireBusinessTag(value: unknown): BusinessTag {
  const tag = parseBusinessTag(value);
  if (!tag) throw new AppError(CHOOSE_A_BUSINESS);
  return tag;
}

// ------------------------------------------------- the manual section a record is linked to

/** The manual section a record is linked to (a quote, a to-do), named ready to show. */
export type LinkedSection = {
  id: string;
  /**
   * "8.2 Quotes" while the section is among the sections in use; its
   * stored name with "(archived)" once it is not: "Quotes (archived)".
   */
  label: string;
  /** No longer among the sections in use (archived, or under an archived one). Show it without a link. */
  archived: boolean;
};

/**
 * Name the section a record is linked to. `storedTitle` is the section's
 * name as stored (readers join it in), for a section that is no longer in
 * the tree. A record whose section was archived keeps the link.
 */
export function linkedSection(tree: SectionNode[], id: string | null, storedTitle: string | null): LinkedSection | null {
  if (!id) return null;
  const node = findNode(tree, id);
  if (node) return { id, label: `${node.number} ${node.title}`, archived: false };
  return { id, label: `${storedTitle ?? "A section"} (archived)`, archived: true };
}

/** Read the section box of a record's form: a section's id, or empty for no section. Nothing is looked up here. */
export function parseSectionPick(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(FORM_UNREADABLE);
  return value;
}

export const SECTION_NOT_ON_OFFER = `That section can no longer be chosen (it may have been archived). Choose another section, or "${NO_SECTION_CHOICE}".`;

/**
 * The section a record being saved will be linked to, inside that
 * record's transaction.
 *  - A pick that has not changed (`current`, the section the record is
 *    already linked to) is always kept, also when that section has been
 *    archived since: the form shows it as the current choice and saving
 *    leaves it.
 *  - Any other pick must be among the sections in use.
 * (Linking a record never touches the section's "Last updated".)
 */
export async function sectionForRecord(
  tx: Tx,
  pick: string | null,
  options: { current?: string | null } = {},
): Promise<string | null> {
  if (pick === null || pick === options.current) return pick;
  if (!findNode(await loadTree(tx), pick)) throw new AppError(SECTION_NOT_ON_OFFER);
  return pick;
}

// ------------------------------------------------- the person a record is given to

/** The person a to-do or a milestone is given to ("Assigned to"), named ready to show. */
export type Assignee = { id: string; name: string };

/** Read the "Assigned to" box of a record's form: a person's id, or empty for "Unassigned". Nothing is looked up here. */
export function parseAssigneePick(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(FORM_UNREADABLE);
  return value;
}

export const ASSIGNEE_NOT_ON_OFFER = `That person can no longer be chosen (they may have been removed, or may no longer be an Owner). Choose someone else, or "${UNASSIGNED_CHOICE}".`;

/**
 * The person a record being saved will be given to, inside that record's
 * transaction.
 *  - A pick that has not changed (`current`, the person the record is
 *    already given to) is always kept, also when that person has been
 *    removed or made an Advisor since: the form shows them as the current
 *    choice and saving leaves it.
 *  - Any other pick must be among the people on offer (`listAssignable`:
 *    whoever may manage records and has not been removed).
 */
export async function assigneeForRecord(
  tx: Tx,
  pick: string | null,
  options: { current?: string | null } = {},
): Promise<string | null> {
  if (pick === null || pick === options.current) return pick;
  if (!(await listAssignable(tx)).some((person) => person.id === pick)) throw new AppError(ASSIGNEE_NOT_ON_OFFER);
  return pick;
}

// ------------------------------------------------------------------ long text

/** Long text as it is stored: the document (nothing when it has no words) and its plain-text copy for search. */
export type LongText = { doc: RichDoc | null; text: string };

/**
 * Read a long-text field coming from a form's editor (a vendor's notes, a
 * to-do's description): rich text, kept exactly as typed. A document with
 * no words in it is stored as nothing. When the form leaves the field out
 * altogether (`undefined`), this hands back `undefined`: an edit then
 * leaves the stored text as it is, and a new record starts with none.
 */
export function readLongText(value: unknown): LongText | undefined {
  if (value === undefined) return undefined;
  if (value === null) return { doc: null, text: "" };
  const doc = sanitizeDoc(value);
  if (isEmptyDoc(doc)) return { doc: null, text: "" };
  return { doc, text: docToText(doc) };
}

/** Is the stored long text the same as this one? (Stored JSON can come back with its fields in another order.) */
export function sameLongText(stored: unknown, next: RichDoc | null): boolean {
  if (stored === null || stored === undefined || next === null) return (stored ?? null) === next;
  return sameDoc(stored as RichDoc, next);
}

// ---------------------------------------------------------------- typed dates

/** "Overdue, was due Nov 3": how every list says that a date has passed. */
export function overdueWords(dueDate: string, todayKey: string): string {
  return `Overdue, was due ${formatDateKeyShort(dueDate, todayKey)}`;
}

/**
 * Read a date a person typed or picked (due, order by, received, valid
 * until, work date, paid on, last contacted, target date): a calendar day,
 * "2026-11-30", which may be in the past or the future. Left empty, it
 * comes back as null, unless it is `required`.
 */
export function parseDay(value: unknown, label: string, options: { required: true }): string;
export function parseDay(value: unknown, label: string, options?: { required?: boolean }): string | null;
export function parseDay(value: unknown, label: string, options: { required?: boolean } = {}): string | null {
  if (value === null || value === undefined || value === "") {
    if (options.required) throw new AppError(`Choose a date for "${label}".`);
    return null;
  }
  if (!isDateKey(value)) {
    throw new AppError(
      `"${label}" is not a date the app can read. Choose the day from the calendar, or type it like 2026-11-30.`,
    );
  }
  return value;
}

// ------------------------------------------------- two people editing one record

/**
 * What an edit form sends back so that two people cannot overwrite each
 * other unnoticed: the time the record was last changed when the form's
 * page was drawn, as `updatedAt.toISOString()` wrote it. The page hands it
 * to the form as a prop; the form reads the prop at the moment of sending
 * and never keeps a copy of its own, so after a redraw it sends the newer
 * time.
 */
export function parseSeen(value: unknown): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new AppError(FORM_UNREADABLE);
  }
  const seen = new Date(value);
  if (Number.isNaN(seen.getTime())) throw new AppError(FORM_UNREADABLE);
  return seen;
}

/**
 * Refuse a save from an edit form when the record has changed since the
 * form's page was drawn. Call it with the row as just read and locked
 * (`.for("update")`) in the same transaction as the save.
 *
 * The two times are compared here, as numbers, and never in the database
 * query: the database keeps a time to the millionth of a second, a page
 * only to the thousandth, so in a query the two would never be equal.
 */
export async function requireNotChangedSince(
  tx: Tx,
  actor: Actor,
  row: { updatedAt: Date; updatedBy: string | null },
  seen: Date,
  thing: Thing,
): Promise<void> {
  if (row.updatedAt.getTime() === seen.getTime()) return;
  if (row.updatedBy === actor.id) throw new AppError(changedByYouWhileEditing(thing));
  throw new AppError(changedWhileEditing(thing, await personName(tx, row.updatedBy)));
}

/** A person's name by id (removed people included), or null. */
export async function personName(q: Queryable, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await q.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return row?.name ?? null;
}

// ------------------------------------------------------- the quiet history line

/** Who added a record and who last changed it, for the quiet line on its page. */
export type RecordHistory = {
  addedAt: Date;
  addedByName: string | null;
  /** When it was last changed; null while it is as it was added. */
  changedAt: Date | null;
  changedByName: string | null;
};

/** Build a record's history from its stamps and the two names. */
export function recordHistory(row: {
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
}): RecordHistory {
  const changed = row.updatedAt.getTime() !== row.createdAt.getTime();
  return {
    addedAt: row.createdAt,
    addedByName: row.createdByName,
    changedAt: changed ? row.updatedAt : null,
    changedByName: changed ? row.updatedByName : null,
  };
}

/**
 * "Added by Kale, Nov 3, 2026, 2:15 PM · Last changed by Casey, Nov 10,
 * 2026, 9:02 AM" (US Central time). This line is drawn on a record's own
 * page, so it says the time as well as the day, as notes and approvals do
 * (an Advisor cannot open the activity log to find it).
 */
export function historyLine(history: RecordHistory): string {
  const by = (name: string | null) => (name ? ` by ${name}` : "");
  const added = `Added${by(history.addedByName)}, ${formatDateTime(history.addedAt)}`;
  if (!history.changedAt) return added;
  return `${added} · Last changed${by(history.changedByName)}, ${formatDateTime(history.changedAt)}`;
}

/**
 * "Status set by Casey, Nov 10, 2026, 9:02 AM": who set the status a record
 * has now and when, for the same quiet line (the time too, for the same reason). Nothing (null) while the status is
 * still the one the record was added with: the line already says who
 * added it. (The database writes these two; see `records_who_and_when`.)
 */
export function statusSetLine(
  record: { statusAt: Date | null; statusByName: string | null },
  history: RecordHistory,
): string | null {
  if (!record.statusAt || record.statusAt.getTime() === history.addedAt.getTime()) return null;
  return `Status set${record.statusByName ? ` by ${record.statusByName}` : ""}, ${formatDateTime(record.statusAt)}`;
}

/**
 * "Removed by Kale, Nov 12, 2026": said on a removed record's row in the
 * "Removed" fold of its list, where the day is enough. Its own page asks
 * for the time as well (`"time"`): "Removed by Kale, Nov 12, 2026, 4:40
 * PM". Nothing (null) while the record has not been removed.
 */
export function removedLine(
  record: { removedAt: Date | null; removedByName: string | null },
  when: "day" | "time" = "day",
): string | null {
  if (!record.removedAt) return null;
  const said = when === "time" ? formatDateTime(record.removedAt) : formatDate(record.removedAt);
  return `Removed${record.removedByName ? ` by ${record.removedByName}` : ""}, ${said}`;
}
