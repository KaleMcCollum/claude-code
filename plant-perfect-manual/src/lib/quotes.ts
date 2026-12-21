import { and, asc, desc, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { quotes, sections, users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import type { BusinessTag } from "./business";
import { formatMoney, parseMoney } from "./money";
import { businessFilterTags } from "./notes";
import { type Actor, AppError, assertCan } from "./permissions";
import {
  NAME_MAX,
  QUOTE_LABELS,
  QUOTE_STATUS_LABELS,
  type QuoteOrder,
  type QuoteStatus,
  isQuoteStatus,
  quoteComparePath,
} from "./record-fields";
import {
  FORM_UNREADABLE,
  LIST_SHOWN,
  type LinkedSection,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  aToZ,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  linkedSection,
  notAllowedByDatabase,
  parseDay,
  parseSectionPick,
  parseSeen,
  personName,
  readLongText,
  recordHistory,
  removedSentence,
  removedWhileEditing,
  requireBusinessTag,
  requireChanged,
  requireNotChangedSince,
  sameLongText,
  sectionForRecord,
} from "./records";
import type { RichDoc } from "./richtext";
import { type SectionNode, isUuid, loadTree } from "./sections";
import { centralDateKey, formatDateKeyShort } from "./time";
import { parseVendorPick, vendorForRecord, vendorLabel, vendorLabelFor } from "./vendors";

export {
  QUOTE_HINTS,
  QUOTE_LABELS,
  QUOTE_ORDERS,
  QUOTE_ORDER_LABELS,
  QUOTE_STATUSES,
  QUOTE_STATUS_LABELS,
  type QuoteOrder,
  type QuoteStatus,
  isQuoteOrder,
  isQuoteStatus,
  quoteComparePath,
} from "./record-fields";

/**
 * Quotes (Phase 4): what a vendor would charge for a project.
 *
 * A quote points at its vendor (one record per fact: it never copies the
 * vendor's name) and says what project it is for. Several quotes can be
 * for the same project: the same project text, capitals ignored
 * (`projectKey`). They are then shown side by side (`compareQuotes`).
 *
 * Its amount is whole cents and may be empty (a quote that was asked for
 * and has not come in). Its status is Requested, Received, Approved or
 * Declined. "Approved" is a plain word here: any Owner sets it, and it is
 * no approval of official text. Who set the current status and when is
 * kept, and written by the database. The business is required. A quote
 * can be linked to one manual section.
 *
 * Owners add, change, set the status, remove and restore (the
 * `manage_records` permission); Advisors read, amounts included. Removing
 * is soft and can be undone.
 */

/** How a quote is called in a sentence to a person. */
const THING = "quote";

export type QuoteView = {
  id: string;
  /** What the quote is for. */
  project: string;
  /** The vendor that gave it. A removed vendor keeps the link; its label then ends in "(removed)". */
  vendor: { id: string; label: string; removed: boolean };
  /** The amount, ready to show ("$4,200.50"), or null while there is none. Put this in the edit form's amount box. */
  amount: string | null;
  /** The same amount as the text of its whole cents ("420050"), for anything that has to compare or add. */
  amountCents: string | null;
  /** Calendar days a person typed, "2026-11-10", or null. */
  receivedOn: string | null;
  /**
   * The US Central day it was added, "2026-11-10". A quote with no date
   * received stands at this day when a list is in date order; a list says
   * which of the two it shows with `quoteDateWords`.
   */
  addedOn: string;
  validUntil: string | null;
  /** When the work or delivery is planned. */
  workDate: string | null;
  status: QuoteStatus;
  /** Who set the current status and when (for a new one: who added it, and when). */
  statusAt: Date | null;
  statusByName: string | null;
  businessTag: BusinessTag;
  /** The manual section it is linked to, if any. An archived one keeps the link and is named "(archived)". */
  section: LinkedSection | null;
  notes: RichDoc | null;
  /**
   * How many quotes that are not removed are for this same project
   * (capitals ignored), this one included while it is not removed. With 2
   * or more, the list offers "Compare (n)" (`quoteComparePath(project)`).
   */
  sameProject: number;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from lists, pickers and Today). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** One line of the "Quote" box of the payment form. */
export type QuoteChoice = {
  id: string;
  /** `Parking lot striping (Prairie Sign Works), $4,200.00`: the project, who quoted, and the amount when there is one. */
  label: string;
  /** The quote's vendor, so that a form can start "Paid to" from it. */
  vendorId: string;
};

/** What the quote form sends. Every value comes from a browser and is checked here. */
export type QuoteInput = {
  project: unknown;
  /** The chosen vendor's id, or `NEW_VENDOR` when "New vendor" was chosen. */
  vendorId: unknown;
  /** What was typed in "Company or name" (read only for "New vendor"). */
  newVendor?: unknown;
  /** The amount as typed ("4200", "$4,200.50"), or empty for none. */
  amount: unknown;
  /** "2026-11-10", or empty. */
  receivedOn: unknown;
  validUntil: unknown;
  workDate: unknown;
  /** Left out: a new one is Requested, and an edit leaves the status as it is. */
  status?: unknown;
  /** A business tag. Required. */
  businessTag: unknown;
  /** A manual section's id, or empty for none. */
  sectionId: unknown;
  /** The editor's document, or null for none. Left out altogether: an edit keeps the notes as they are. */
  notes?: unknown;
};

/**
 * What makes two quotes "for the same project": the project text with
 * capitals ignored. (The text itself is already single-spaced, with
 * nothing at its ends.) Worked out here and never by the database, so that
 * it is the same on every database the app runs on.
 */
export function projectKey(project: string): string {
  return project.toLowerCase();
}

/** How a quote is named where something points at it: `Parking lot striping (Prairie Sign Works)`. */
export function quoteLabel(project: string, vendor: { name: string | null; company: string | null }): string {
  return `${project} (${vendorLabel(vendor)})`;
}

/** The same, for a record that points at this quote: a removed quote is named with "(removed)". */
export function quoteLabelFor(
  project: string,
  vendor: { name: string | null; company: string | null },
  removedAt: Date | null,
): string {
  return removedAt ? `${quoteLabel(project, vendor)} (removed)` : quoteLabel(project, vendor);
}

// ------------------------------------------------------------------ readers

const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");
const statusSetter = alias(users, "status_setter");

const quoteColumns = {
  id: quotes.id,
  project: quotes.project,
  vendorId: quotes.vendorId,
  vendorName: vendors.name,
  vendorCompany: vendors.company,
  vendorRemovedAt: vendors.removedAt,
  amountCents: quotes.amountCents,
  receivedOn: quotes.receivedOn,
  validUntil: quotes.validUntil,
  workDate: quotes.workDate,
  status: quotes.status,
  statusAt: quotes.statusAt,
  statusByName: statusSetter.name,
  businessTag: quotes.businessTag,
  sectionId: quotes.sectionId,
  sectionTitle: sections.title,
  notes: quotes.notes,
  createdAt: quotes.createdAt,
  createdByName: creator.name,
  updatedAt: quotes.updatedAt,
  updatedByName: changer.name,
  removedAt: quotes.removedAt,
  removedByName: remover.name,
};

type QuoteRow = {
  id: string;
  project: string;
  vendorId: string;
  vendorName: string | null;
  vendorCompany: string | null;
  vendorRemovedAt: Date | null;
  amountCents: bigint | null;
  receivedOn: string | null;
  validUntil: string | null;
  workDate: string | null;
  status: QuoteStatus;
  statusAt: Date | null;
  statusByName: string | null;
  businessTag: BusinessTag;
  sectionId: string | null;
  sectionTitle: string | null;
  notes: unknown;
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/** Quotes joined with their vendor and section, and with who added, changed, removed them and set the status. */
function selectQuotes(q: Queryable) {
  return q
    .select(quoteColumns)
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .innerJoin(creator, eq(creator.id, quotes.createdBy))
    .leftJoin(sections, eq(sections.id, quotes.sectionId))
    .leftJoin(changer, eq(changer.id, quotes.updatedBy))
    .leftJoin(remover, eq(remover.id, quotes.removedBy))
    .leftJoin(statusSetter, eq(statusSetter.id, quotes.statusBy));
}

/** What every reader needs besides the rows: the sections as they are now, and the quotes in use by project. */
type Around = {
  tree: SectionNode[];
  /** Every quote that is not removed, oldest first. */
  inUse: { id: string; project: string }[];
  /** How many of them each project has, by `projectKey`. */
  perProject: Map<string, number>;
};

async function loadAround(q: Queryable): Promise<Around> {
  const tree = await loadTree(q);
  const inUse = await q
    .select({ id: quotes.id, project: quotes.project })
    .from(quotes)
    .where(isNull(quotes.removedAt))
    .orderBy(asc(quotes.createdAt), asc(quotes.id));
  const perProject = new Map<string, number>();
  for (const { project } of inUse) perProject.set(projectKey(project), (perProject.get(projectKey(project)) ?? 0) + 1);
  return { tree, inUse, perProject };
}

function toView(row: QuoteRow, around: Around): QuoteView {
  return {
    id: row.id,
    project: row.project,
    vendor: {
      id: row.vendorId,
      label: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
      removed: row.vendorRemovedAt !== null,
    },
    amount: row.amountCents === null ? null : formatMoney(row.amountCents),
    amountCents: row.amountCents === null ? null : String(row.amountCents),
    receivedOn: row.receivedOn,
    addedOn: centralDateKey(row.createdAt),
    validUntil: row.validUntil,
    workDate: row.workDate,
    status: row.status,
    statusAt: row.statusAt,
    statusByName: row.statusByName,
    businessTag: row.businessTag,
    section: linkedSection(around.tree, row.sectionId, row.sectionTitle),
    notes: (row.notes as RichDoc | null) ?? null,
    sameProject: around.perProject.get(projectKey(row.project)) ?? 0,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/** The day a quote stands at when quotes are in date order: the date received, or the day it was added. */
function standsAt(row: Pick<QuoteRow, "receivedOn" | "createdAt">): string {
  return row.receivedOn ?? centralDateKey(row.createdAt);
}

type Orderable = Pick<QuoteRow, "id" | "receivedOn" | "createdAt" | "amountCents">;

/**
 * By date: the newest date received first, a quote with no date received
 * at the day it was added; on the same day, the one added last first.
 * Worked out here and not by the database, so that there is one rule for
 * the list and for the side-by-side page.
 */
function byDate(a: Orderable, b: Orderable): number {
  const [dayA, dayB] = [standsAt(a), standsAt(b)];
  if (dayA !== dayB) return dayA < dayB ? 1 : -1;
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);
}

/** By price: the lowest amount first, quotes with no amount yet last; the same amount, in date order. */
function byPrice(a: Orderable, b: Orderable): number {
  if (a.amountCents !== b.amountCents) {
    if (a.amountCents === null) return 1;
    if (b.amountCents === null) return -1;
    return a.amountCents < b.amountCents ? -1 : 1;
  }
  return byDate(a, b);
}

const comparing = (order: QuoteOrder) => (order === "price" ? byPrice : byDate);

/** The order the Quotes list is in unless the address says otherwise, and the same for the side-by-side page. */
export const QUOTE_LIST_ORDER: QuoteOrder = "date";
export const QUOTE_COMPARE_ORDER: QuoteOrder = "price";

/** How each order is said in a sentence: "newest date received first", "lowest amount first". */
const ORDER_WORDS: Record<QuoteOrder, string> = {
  date: "newest date received first",
  price: "lowest amount first",
};

/** The line under the heading of the Quotes list: which order it is in, and what Compare is for. */
export function quoteListWords(order: QuoteOrder): string {
  const first = order === "price" ? "Lowest amount first; quotes with no amount yet are last." : "Newest date received first.";
  return `${first} Where a project has more than one quote, Compare shows them side by side.`;
}

/** The line under the heading of the side-by-side page: "3 quotes for this project, side by side, lowest amount first." */
export function compareWords(count: number, order: QuoteOrder): string {
  return `${count} quotes for this project, side by side, ${ORDER_WORDS[order]}.`;
}

/**
 * The line of a quote's row that says the day it stands at in date order:
 * "Date received Dec 2", or, for a quote with no date received, "No date
 * received, added Dec 3". `today` is the US Central day, for leaving the
 * year out of dates in this year.
 */
export function quoteDateWords(quote: Pick<QuoteView, "receivedOn" | "addedOn">, today: string): string {
  return quote.receivedOn
    ? `${QUOTE_LABELS.receivedOn} ${formatDateKeyShort(quote.receivedOn, today)}`
    : `No date received, added ${formatDateKeyShort(quote.addedOn, today)}`;
}

/**
 * Where the quotes for one project are shown side by side, in an order
 * other than the page's usual one. (`quoteComparePath(project)` is the
 * page as it opens.)
 */
export function quoteCompareOrderPath(project: string, order: QuoteOrder): string {
  return order === QUOTE_COMPARE_ORDER ? quoteComparePath(project) : `${quoteComparePath(project)}&order=${order}`;
}

export type QuoteFilters = {
  /** Garden Center or Coffee Shop also shows the quotes tagged Both. */
  business?: BusinessTag | null;
  status?: QuoteStatus | null;
  /** By date received (the usual one) or by price. */
  order?: QuoteOrder | null;
};

/**
 * The quotes of the Quotes list. Removed ones are left out. Stops at
 * `limit` rows; `more` says there are more.
 *
 *  - Ordered by date (the usual one): the newest date received first; a
 *    quote with no date received stands at the day it was added.
 *  - Or by price: the lowest amount first, quotes with no amount yet last.
 */
export async function listQuotes(
  q: Queryable,
  filters: QuoteFilters = {},
  limit: number = LIST_SHOWN,
): Promise<RecordList<QuoteView>> {
  const around = await loadAround(q);
  const rows = await selectQuotes(q).where(
    and(
      isNull(quotes.removedAt),
      filters.business ? inArray(quotes.businessTag, businessFilterTags(filters.business)) : undefined,
      filters.status ? eq(quotes.status, filters.status) : undefined,
    ),
  );
  rows.sort(comparing(filters.order ?? QUOTE_LIST_ORDER));
  return cutList(
    rows.slice(0, limit + 1).map((row) => toView(row, around)),
    limit,
  );
}

/** The quotes of one vendor that are not removed, whatever their status, newest first (for the vendor's page). */
export async function listQuotesOfVendor(
  q: Queryable,
  vendorId: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<QuoteView>> {
  if (!isUuid(vendorId)) return { rows: [], more: false };
  const around = await loadAround(q);
  const rows = await selectQuotes(q)
    .where(and(eq(quotes.vendorId, vendorId), isNull(quotes.removedAt)))
    .orderBy(desc(quotes.createdAt), desc(quotes.id))
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, around)),
    limit,
  );
}

/**
 * The quotes linked to one manual section that are not removed, whatever
 * their status, newest first (for "Linked records" on the section's page).
 */
export async function listQuotesOfSection(
  q: Queryable,
  sectionId: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<QuoteView>> {
  if (!isUuid(sectionId)) return { rows: [], more: false };
  const around = await loadAround(q);
  const rows = await selectQuotes(q)
    .where(and(eq(quotes.sectionId, sectionId), isNull(quotes.removedAt)))
    .orderBy(desc(quotes.createdAt), desc(quotes.id))
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, around)),
    limit,
  );
}

/**
 * The quotes to follow up, for "Coming up" on Today: Requested or
 * Received, with a "Valid until" date up to and including `until` (so
 * every one whose date has passed, and those that run out in the days
 * ahead), the earliest date first. A quote with no "Valid until" date is
 * never among them, and neither is one that was Approved or Declined.
 * Removed ones are left out.
 */
export async function listQuoteFollowUps(q: Queryable, until: string, limit: number = LIST_SHOWN): Promise<RecordList<QuoteView>> {
  const around = await loadAround(q);
  const rows = await selectQuotes(q)
    .where(and(isNull(quotes.removedAt), inArray(quotes.status, ["requested", "received"]), lte(quotes.validUntil, until)))
    .orderBy(asc(quotes.validUntil), asc(quotes.createdAt), asc(quotes.id))
    .limit(limit + 1);
  return cutList(
    rows.map((row) => toView(row, around)),
    limit,
  );
}

/** The quotes for one project, to show side by side. */
export type QuoteComparison = {
  /** The project's name as its first quote spelled it (or, with no quote, as it was asked for). */
  project: string;
  /** Its quotes that are not removed, in the order asked for. */
  quotes: QuoteView[];
  /** The order they are in: by price unless the address asked for the date. */
  order: QuoteOrder;
  /** True when the project has more quotes than are shown. */
  more: boolean;
};

/**
 * The quotes that are for the same project as `project`: the same project
 * text, capitals ignored. `project` comes from the page's address, so it
 * may be anything: what cannot be a project name finds nothing. They come
 * by price, the lowest amount first, so that the cheapest quote is the
 * first column (quotes with no amount yet last); or by date when `order`
 * says so.
 */
export async function compareQuotes(
  q: Queryable,
  project: unknown,
  options: { order?: QuoteOrder | null; limit?: number } = {},
): Promise<QuoteComparison> {
  const order = options.order ?? QUOTE_COMPARE_ORDER;
  const limit = options.limit ?? LIST_SHOWN;
  let asked: string | null = null;
  try {
    asked = cleanLine(project, { label: QUOTE_LABELS.project, max: NAME_MAX });
  } catch {
    // Not text, or too long to be a project name: there is no such project.
  }
  if (!asked) return { project: "", quotes: [], order, more: false };
  const around = await loadAround(q);
  const key = projectKey(asked);
  // Which quotes are for the same project is worked out here, not by the
  // database (see `projectKey`): the quotes in use are read, oldest first,
  // and those of this project kept.
  const inUse = await selectQuotes(q).where(isNull(quotes.removedAt)).orderBy(asc(quotes.createdAt), asc(quotes.id));
  const ofProject = inUse.filter((row) => projectKey(row.project) === key);
  // (The project keeps the name its first quote gave it, whatever the order.)
  const name = ofProject[0]?.project ?? asked;
  const shown = cutList(
    [...ofProject]
      .sort(comparing(order))
      .slice(0, limit + 1)
      .map((row) => toView(row, around)),
    limit,
  );
  return { project: name, quotes: shown.rows, order, more: shown.more };
}

/**
 * The project names in use (on quotes that are not removed), A to Z, for
 * the suggestions under the form's "Project" box. A project that was
 * typed with different capitals on different quotes is offered once, the
 * way its first quote spelled it.
 */
export async function listProjectNames(q: Queryable): Promise<string[]> {
  const { inUse } = await loadAround(q);
  const first = new Map<string, string>();
  for (const { project } of inUse) if (!first.has(projectKey(project))) first.set(projectKey(project), project);
  return [...first.values()].sort((a, b) => aToZ.compare(a, b) || a.localeCompare(b));
}

/**
 * Every quote a payment can be for (not removed), A to Z by project, then
 * by vendor. A form whose payment already points at a removed quote shows
 * that one as its current choice from the payment itself, not from this list.
 */
export async function listQuoteChoices(q: Queryable): Promise<QuoteChoice[]> {
  const rows = await q
    .select({
      id: quotes.id,
      project: quotes.project,
      amountCents: quotes.amountCents,
      createdAt: quotes.createdAt,
      vendorId: quotes.vendorId,
      name: vendors.name,
      company: vendors.company,
    })
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .where(isNull(quotes.removedAt));
  return rows
    .sort(
      (a, b) =>
        aToZ.compare(a.project, b.project) ||
        aToZ.compare(vendorLabel(a), vendorLabel(b)) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    )
    .map((row) => ({
      id: row.id,
      label: quoteLabel(row.project, row) + (row.amountCents === null ? "" : `, ${formatMoney(row.amountCents)}`),
      vendorId: row.vendorId,
    }));
}

/** Removed quotes, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedQuotes(q: Queryable, limit: number = LIST_SHOWN): Promise<QuoteView[]> {
  const around = await loadAround(q);
  const rows = await selectQuotes(q)
    .where(isNotNull(quotes.removedAt))
    .orderBy(desc(quotes.removedAt), desc(quotes.id))
    .limit(limit);
  return rows.map((row) => toView(row, around));
}

/** One quote, whether or not it has been removed (check `removedAt`). */
export async function loadQuote(q: Queryable, quoteId: string): Promise<QuoteView | null> {
  if (!isUuid(quoteId)) return null;
  const [row] = await selectQuotes(q).where(eq(quotes.id, quoteId));
  return row ? toView(row, await loadAround(q)) : null;
}

// ------------------------------------------------------------------- checks

/** Read a status coming from a form or a button. */
function parseStatus(value: unknown): QuoteStatus {
  if (isQuoteStatus(value)) return value;
  throw new AppError(
    `Choose ${QUOTE_STATUS_LABELS.requested}, ${QUOTE_STATUS_LABELS.received}, ${QUOTE_STATUS_LABELS.approved} or ${QUOTE_STATUS_LABELS.declined}.`,
  );
}

/** Read and check everything the quote form sent. Nothing is saved here. */
function readQuote(input: QuoteInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  return {
    project: cleanLine(input.project, { label: QUOTE_LABELS.project, max: NAME_MAX, required: true }),
    pick: parseVendorPick(input.vendorId, input.newVendor),
    amountCents: parseMoney(input.amount),
    receivedOn: parseDay(input.receivedOn, QUOTE_LABELS.receivedOn),
    validUntil: parseDay(input.validUntil, QUOTE_LABELS.validUntil),
    workDate: parseDay(input.workDate, QUOTE_LABELS.workDate),
    status: input.status === undefined || input.status === null || input.status === "" ? undefined : parseStatus(input.status),
    businessTag: requireBusinessTag(input.businessTag),
    sectionId: parseSectionPick(input.sectionId),
    notes: readLongText(input.notes),
  };
}

/**
 * The quote row, or a plain-English error if it is missing (or removed). For buttons, not for the edit form.
 *
 * The row is always held until the press is done, so that two presses on
 * the same quote at the same moment go one after the other: the second
 * then sees what the first one did (already removed, already restored,
 * already that status) and quietly changes nothing.
 */
async function requireQuote(tx: Tx, quoteId: string, options: { allowRemoved?: boolean } = {}) {
  if (!isUuid(quoteId)) throw new AppError(goneSentence(THING));
  const [row] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).for("update");
  if (!row) {
    // A row the person may read but not hold is a matter of permission, not a missing record.
    const [there] = await tx.select({ id: quotes.id }).from(quotes).where(eq(quotes.id, quoteId));
    throw new AppError(there ? NO_PERMISSION : goneSentence(THING));
  }
  if (row.removedAt && !options.allowRemoved) throw new AppError(removedSentence(THING));
  return row;
}

/** How an activity line names a quote: `"Parking lot striping" (Prairie Sign Works)`. */
async function nameWithVendor(tx: Tx, project: string, vendorId: string): Promise<string> {
  const [vendor] = await tx
    .select({ name: vendors.name, company: vendors.company })
    .from(vendors)
    .where(eq(vendors.id, vendorId));
  return vendor ? `"${project}" (${vendorLabel(vendor)})` : `"${project}"`;
}

/** An amount as it travels in the activity log: the text of its cents, or null. */
const centsText = (cents: bigint | null) => (cents === null ? null : String(cents));

// ------------------------------------------------------------------ changes

/**
 * Add a quote. With "New vendor" chosen in its vendor picker, the vendor
 * is added in the same step: both are saved, or neither. The form may
 * send a status (a quote is often recorded when it has already come in).
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function addQuote(
  actor: Actor,
  input: QuoteInput & { now?: Date },
): Promise<{ id: string; vendorId: string }> {
  assertCan(actor, "manage_records");
  const quote = readQuote(input);
  const now = input.now ?? new Date();
  return asUser(actor.id, async (tx) => {
    const sectionId = await sectionForRecord(tx, quote.sectionId);
    const vendor = await vendorForRecord(tx, actor, quote.pick, { now });
    const status = quote.status ?? "requested";
    const [created] = await tx
      .insert(quotes)
      .values({
        project: quote.project,
        vendorId: vendor.id,
        amountCents: quote.amountCents,
        receivedOn: quote.receivedOn,
        validUntil: quote.validUntil,
        workDate: quote.workDate,
        status,
        businessTag: quote.businessTag,
        sectionId,
        notes: quote.notes?.doc ?? null,
        notesText: quote.notes?.text ?? "",
        createdAt: now,
        createdBy: actor.id,
        updatedAt: now,
        updatedBy: actor.id,
      })
      .returning({ id: quotes.id })
      .catch(notAllowedByDatabase);
    await logActivity(tx, actor.id, {
      action: "quote.added",
      entityType: "quote",
      entityId: created.id,
      summary:
        `Added the quote "${quote.project}" (${vendor.label})` +
        (status === "requested" ? "" : `, already ${QUOTE_STATUS_LABELS[status]}`),
      data: {
        vendorId: vendor.id,
        amountCents: centsText(quote.amountCents),
        status,
        businessTag: quote.businessTag,
        sectionId,
      },
    });
    return { id: created.id, vendorId: vendor.id };
  });
}

/** The fields of a quote that are plain values, with the words an activity line uses for each. */
const FIELD_WORDS = {
  project: "project",
  receivedOn: "date received",
  validUntil: "valid until",
  workDate: "work date",
  businessTag: "business",
} as const;

/**
 * Save the quote's edit form. `seen` is the time it was last changed when
 * the form's page was drawn (`parseSeen`): if someone has changed it
 * since, the save is refused in a sentence that says who, and the same
 * press sent again (from the page as redrawn) replaces their changes.
 * Saving exactly what is stored changes nothing and is quietly accepted.
 * A change of status gets a line of its own in the activity log.
 */
export async function editQuote(
  actor: Actor,
  quoteId: string,
  input: QuoteInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const quote = readQuote(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(quoteId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same quote go one after the other.
    const [row] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: quotes.id }).from(quotes).where(eq(quotes.id, quoteId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    if (row.project !== quote.project) {
      changes.project = { from: row.project, to: quote.project };
      words.push(FIELD_WORDS.project);
    }
    const vendorChanged = quote.pick.kind === "new" || quote.pick.id !== row.vendorId;
    if (vendorChanged) words.push("vendor");
    if (row.amountCents !== quote.amountCents) {
      // (An amount never travels as a bigint: the activity log keeps the text of its cents.)
      changes.amountCents = { from: centsText(row.amountCents), to: centsText(quote.amountCents) };
      words.push("amount");
    }
    for (const key of ["receivedOn", "validUntil", "workDate", "businessTag"] as const) {
      if (row[key] === quote[key]) continue;
      changes[key] = { from: row[key], to: quote[key] };
      words.push(FIELD_WORDS[key]);
    }
    const sectionChanged = row.sectionId !== quote.sectionId;
    if (sectionChanged) {
      changes.sectionId = { from: row.sectionId, to: quote.sectionId };
      words.push("linked section");
    }
    const notesChanged = quote.notes !== undefined && !sameLongText(row.notes, quote.notes.doc);
    if (notesChanged) {
      // (Long text never goes into the activity log.)
      changes.notes = { changed: true };
      words.push("notes");
    }
    const statusChanged = quote.status !== undefined && quote.status !== row.status;
    if (words.length === 0 && !statusChanged) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    // A section and a vendor that have not changed are kept, also when the
    // section has been archived or the vendor removed since; "New vendor"
    // adds the vendor here. (All of this is one transaction: a save that is
    // refused further down leaves no vendor behind.)
    const now = new Date();
    const sectionId = await sectionForRecord(tx, quote.sectionId, { current: row.sectionId });
    const vendor = await vendorForRecord(tx, actor, quote.pick, { current: row.vendorId, now });
    if (vendorChanged) changes.vendorId = { from: row.vendorId, to: vendor.id };
    requireChanged(
      await tx
        .update(quotes)
        .set({
          project: quote.project,
          vendorId: vendor.id,
          amountCents: quote.amountCents,
          receivedOn: quote.receivedOn,
          validUntil: quote.validUntil,
          workDate: quote.workDate,
          businessTag: quote.businessTag,
          sectionId,
          ...(statusChanged ? { status: quote.status } : {}),
          ...(notesChanged ? { notes: quote.notes?.doc ?? null, notesText: quote.notes?.text ?? "" } : {}),
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(quotes.id, quoteId))
        .returning({ id: quotes.id }),
    );
    if (words.length > 0) {
      await logActivity(tx, actor.id, {
        action: "quote.changed",
        entityType: "quote",
        entityId: quoteId,
        summary: `Changed the quote "${quote.project}" (${vendor.label}): ${words.join(", ")}`,
        data: { changes },
      });
    }
    if (statusChanged && quote.status) {
      await logActivity(tx, actor.id, {
        action: "quote.status_set",
        entityType: "quote",
        entityId: quoteId,
        summary: `Set the quote "${quote.project}" (${vendor.label}) to ${QUOTE_STATUS_LABELS[quote.status]}`,
        data: { from: row.status, to: quote.status },
      });
    }
    return { changed: true };
  });
}

/**
 * Set the status from the list or from the quote's page. Any Owner sets
 * any status, "Approved" included: it is a plain word. There is no check
 * for someone else's change here: the last press wins, and a press that
 * changes nothing is quietly accepted. Who set the status and when is
 * written by the database.
 */
export async function setQuoteStatus(actor: Actor, quoteId: string, status: unknown): Promise<void> {
  assertCan(actor, "manage_records");
  const wanted = parseStatus(status);
  await asUser(actor.id, async (tx) => {
    const row = await requireQuote(tx, quoteId);
    if (row.status === wanted) return;
    requireChanged(
      await tx
        .update(quotes)
        .set({ status: wanted, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(quotes.id, quoteId))
        .returning({ id: quotes.id }),
    );
    await logActivity(tx, actor.id, {
      action: "quote.status_set",
      entityType: "quote",
      entityId: quoteId,
      summary: `Set the quote ${await nameWithVendor(tx, row.project, row.vendorId)} to ${QUOTE_STATUS_LABELS[wanted]}`,
      data: { from: row.status, to: wanted },
    });
  });
}

/**
 * Remove a quote (soft: it is hidden, and can be restored). A payment
 * that names it keeps the link and names it with "(removed)". A second
 * press changes nothing.
 */
export async function removeQuote(actor: Actor, quoteId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireQuote(tx, quoteId, { allowRemoved: true });
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(quotes)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(quotes.id, quoteId))
        .returning({ id: quotes.id }),
    );
    await logActivity(tx, actor.id, {
      action: "quote.removed",
      entityType: "quote",
      entityId: quoteId,
      summary: `Removed the quote ${await nameWithVendor(tx, row.project, row.vendorId)}`,
    });
  });
}

/** Put a removed quote back, with everything it had. A second press changes nothing. */
export async function restoreQuote(actor: Actor, quoteId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requireQuote(tx, quoteId, { allowRemoved: true });
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(quotes)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(quotes.id, quoteId))
        .returning({ id: quotes.id }),
    );
    await logActivity(tx, actor.id, {
      action: "quote.restored",
      entityType: "quote",
      entityId: quoteId,
      summary: `Restored the quote ${await nameWithVendor(tx, row.project, row.vendorId)}`,
    });
  });
}
