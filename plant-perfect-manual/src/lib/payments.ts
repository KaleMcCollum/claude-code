import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Queryable, type Tx, asUser } from "@/db/client";
import { payments, quotes, users, vendors } from "@/db/schema";
import { logActivity } from "./activity";
import type { BusinessTag } from "./business";
import { formatMoney, parseMoney } from "./money";
import { businessFilterTags } from "./notes";
import { type Actor, AppError, assertCan } from "./permissions";
import { quoteLabel, quoteLabelFor } from "./quotes";
import {
  NAME_MAX,
  NO_QUOTE_CHOICE,
  PAID_TO_TYPED,
  PAID_TO_TYPED_CHOICE,
  PAID_TO_TYPED_LABEL,
  PAYMENT_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  SHORT_LINE_MAX,
  isPaymentMethod,
} from "./record-fields";
import {
  FORM_UNREADABLE,
  LIST_SHOWN,
  NO_PERMISSION,
  type RecordHistory,
  type RecordList,
  cleanLine,
  cutList,
  goneSentence,
  goneWhileEditing,
  notAllowedByDatabase,
  parseDay,
  parseSeen,
  personName,
  recordHistory,
  removedWhileEditing,
  requireBusinessTag,
  requireChanged,
  requireNotChangedSince,
} from "./records";
import { isUuid } from "./sections";
import { formatDateKey, isDateKey } from "./time";
import { NEW_VENDOR_CHOICE, type VendorPick, parseVendorPick, vendorForRecord, vendorLabel, vendorLabelFor } from "./vendors";

export {
  NO_QUOTE_CHOICE,
  PAID_TO_TYPED,
  PAID_TO_TYPED_CHOICE,
  PAID_TO_TYPED_LABEL,
  PAYMENT_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  isPaymentMethod,
} from "./record-fields";

/**
 * Payments (Phase 4): the log of what was paid, to whom, when and how.
 *
 * A payment is paid to either a vendor (a link: it never copies the
 * vendor's name) or a name typed in (a permit office), exactly one of the
 * two. Its amount is whole cents, above zero. The business is required,
 * so that the two businesses' payments can be told apart and added up
 * separately. It can name the quote it pays.
 *
 * The sums over a range of dates are always worked out by the database
 * (`paymentTotals`), never from the rows a page shows.
 *
 * Owners add, change, remove and restore (the `manage_records`
 * permission); Advisors read, amounts included. Removing is soft and can
 * be undone; a removed payment is not counted in any sum.
 */

/** How a payment is called in a sentence to a person. */
const THING = "payment";

/** Who a payment was paid to: a vendor, or a name that was typed in. */
export type PaidTo =
  /** A removed vendor keeps the link; its label then ends in "(removed)". */
  | { kind: "vendor"; id: string; label: string; removed: boolean }
  | { kind: "typed"; label: string };

export type PaymentView = {
  id: string;
  /** The day it was paid, "2026-11-10". */
  paidOn: string;
  paidTo: PaidTo;
  /** The amount, ready to show ("$1,200.00"). Put this in the edit form's amount box. */
  amount: string;
  /** The same amount as the text of its whole cents ("120000"). */
  amountCents: string;
  method: PaymentMethod;
  purpose: string | null;
  businessTag: BusinessTag;
  /** The quote it pays, if any. A removed quote keeps the link; its label then ends in "(removed)". */
  quote: { id: string; label: string; removed: boolean } | null;
  /**
   * When it was last changed. An edit page hands this to its form, written
   * out with `toISOString()`, and the form sends it back as `seen`.
   */
  updatedAt: Date;
  /** Who added it and who last changed it, for the quiet line on its page. */
  history: RecordHistory;
  /** Set when it has been removed (it is then hidden from lists and left out of every sum). */
  removedAt: Date | null;
  removedByName: string | null;
};

/** What the payment form sends. Every value comes from a browser and is checked here. */
export type PaymentInput = {
  /** "2026-11-10". */
  paidOn: unknown;
  /**
   * The "Paid to" box: a vendor's id, `NEW_VENDOR` when "New vendor" was
   * chosen, or `PAID_TO_TYPED` when the payment went to someone who is not
   * a vendor.
   */
  vendorId: unknown;
  /** What was typed in "Company or name" (read only for "New vendor"). */
  newVendor?: unknown;
  /** What was typed in "Who was paid" (read only with `PAID_TO_TYPED`). */
  paidTo?: unknown;
  /** The amount as typed ("1200", "$1,200.00"). */
  amount: unknown;
  /** One of `PAYMENT_METHODS`. */
  method: unknown;
  purpose: unknown;
  /** A business tag. Required. */
  businessTag: unknown;
  /** The id of the quote it pays, or empty for none. */
  quoteId: unknown;
};

/**
 * What makes "Add payment" happen once. The New payment page is drawn with
 * a fresh random id (`newPaymentKey`), the form sends it back with every
 * press, and the payment is saved under it. A press that arrives a second
 * time (the answer to the first was lost on a phone with a poor
 * connection, and the person pressed again) finds that payment and is
 * answered with it: no second payment, no second line in the activity
 * log, nothing counted twice in a sum.
 */
export function newPaymentKey(): string {
  return randomUUID();
}

/** Read the key a new payment is sent with: an id, or nothing (then nothing guards against a second press). */
function parseAddKey(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(FORM_UNREADABLE);
  return value.toLowerCase();
}

/**
 * The payment that was already saved under this key by this person, or
 * null when there is none. (A key that someone else's payment has can only
 * come from a page that is not the app's: it is refused.)
 */
async function savedUnderKey(tx: Tx, actor: Actor, key: string): Promise<{ id: string; vendorId: string | null } | null> {
  const [found] = await tx
    .select({ id: payments.id, vendorId: payments.vendorId, createdBy: payments.createdBy })
    .from(payments)
    .where(eq(payments.id, key));
  if (!found) return null;
  if (found.createdBy !== actor.id) throw new AppError(NO_PERMISSION);
  return { id: found.id, vendorId: found.vendorId };
}

/** Thrown inside `addPayment` to undo everything of a press whose twin saved the payment in the very same moment. */
class SavedInThisMoment extends Error {}

// ------------------------------------------------------------------ readers

const payee = alias(vendors, "payee");
const quoteVendor = alias(vendors, "quote_vendor");
const creator = alias(users, "creator");
const changer = alias(users, "changer");
const remover = alias(users, "remover");

const paymentColumns = {
  id: payments.id,
  paidOn: payments.paidOn,
  vendorId: payments.vendorId,
  vendorName: payee.name,
  vendorCompany: payee.company,
  vendorRemovedAt: payee.removedAt,
  paidTo: payments.paidTo,
  amountCents: payments.amountCents,
  method: payments.method,
  purpose: payments.purpose,
  businessTag: payments.businessTag,
  quoteId: payments.quoteId,
  quoteProject: quotes.project,
  quoteRemovedAt: quotes.removedAt,
  quoteVendorName: quoteVendor.name,
  quoteVendorCompany: quoteVendor.company,
  createdAt: payments.createdAt,
  createdByName: creator.name,
  updatedAt: payments.updatedAt,
  updatedByName: changer.name,
  removedAt: payments.removedAt,
  removedByName: remover.name,
};

type PaymentRow = {
  id: string;
  paidOn: string;
  vendorId: string | null;
  vendorName: string | null;
  vendorCompany: string | null;
  vendorRemovedAt: Date | null;
  paidTo: string | null;
  amountCents: bigint;
  method: PaymentMethod;
  purpose: string | null;
  businessTag: BusinessTag;
  quoteId: string | null;
  quoteProject: string | null;
  quoteRemovedAt: Date | null;
  quoteVendorName: string | null;
  quoteVendorCompany: string | null;
  createdAt: Date;
  createdByName: string | null;
  updatedAt: Date;
  updatedByName: string | null;
  removedAt: Date | null;
  removedByName: string | null;
};

/** Payments joined with who was paid, the quote they pay, and who added, changed and removed them. */
function selectPayments(q: Queryable) {
  return q
    .select(paymentColumns)
    .from(payments)
    .innerJoin(creator, eq(creator.id, payments.createdBy))
    .leftJoin(payee, eq(payee.id, payments.vendorId))
    .leftJoin(quotes, eq(quotes.id, payments.quoteId))
    .leftJoin(quoteVendor, eq(quoteVendor.id, quotes.vendorId))
    .leftJoin(changer, eq(changer.id, payments.updatedBy))
    .leftJoin(remover, eq(remover.id, payments.removedBy));
}

function toView(row: PaymentRow): PaymentView {
  return {
    id: row.id,
    paidOn: row.paidOn,
    paidTo: row.vendorId
      ? {
          kind: "vendor",
          id: row.vendorId,
          label: vendorLabelFor({ name: row.vendorName, company: row.vendorCompany, removedAt: row.vendorRemovedAt }),
          removed: row.vendorRemovedAt !== null,
        }
      : { kind: "typed", label: row.paidTo ?? "" },
    amount: formatMoney(row.amountCents),
    amountCents: String(row.amountCents),
    method: row.method,
    purpose: row.purpose,
    businessTag: row.businessTag,
    quote:
      row.quoteId && row.quoteProject !== null
        ? {
            id: row.quoteId,
            label: quoteLabelFor(
              row.quoteProject,
              { name: row.quoteVendorName, company: row.quoteVendorCompany },
              row.quoteRemovedAt,
            ),
            removed: row.quoteRemovedAt !== null,
          }
        : null,
    updatedAt: row.updatedAt,
    history: recordHistory(row),
    removedAt: row.removedAt,
    removedByName: row.removedByName,
  };
}

/**
 * How a payment is named where one line has to say which payment it is:
 * the heading of its own page, its row in a list. `$1,200.00 to Northside
 * Electric`, as the activity log names it. (A payment has no name of its
 * own; who was paid already reads "(removed)" for a removed vendor.)
 */
export function paymentTitle(payment: Pick<PaymentView, "amount" | "paidTo">): string {
  return `${payment.amount} to ${payment.paidTo.label}`;
}

/** A range of payment dates, both ends included. An end that is left out (or is not a day) is open. */
export type DateRange = { from?: string | null; to?: string | null };

/** The range of dates a page was asked for, as the lists and the sums will use it. */
export type AskedRange = {
  /** "2026-11-01", or null for an open end. */
  from: string | null;
  to: string | null;
  /** "From" is a later day than "To": no day is in such a range, so the list is empty and every sum is zero. */
  backwards: boolean;
};

/**
 * Read the two ends of a range of dates from a page's address, where they
 * may be anything: only a real day is kept, anything else is an open end
 * (which is how `listPayments` and `paymentTotals` read them too).
 */
export function readDateRange(from: unknown, to: unknown): AskedRange {
  const range = { from: isDateKey(from) ? from : null, to: isDateKey(to) ? to : null };
  return { ...range, backwards: range.from !== null && range.to !== null && range.from > range.to };
}

/** Said on the page when the two dates of the filter run backwards. */
export const RANGE_RUNS_BACKWARDS =
  'The "From" date is later than the "To" date, so no payment can be in these dates. Change one of the two dates.';

/**
 * The chosen dates in words, to follow "Totals": "for all dates", "from
 * Nov 1, 2026 to Nov 30, 2026", "for Nov 10, 2026" (one day), "from Nov 1,
 * 2026 onward", "up to Nov 30, 2026".
 */
export function dateRangeWords(range: DateRange): string {
  const { from, to } = readDateRange(range.from, range.to);
  if (from && to) return from === to ? `for ${formatDateKey(from)}` : `from ${formatDateKey(from)} to ${formatDateKey(to)}`;
  if (from) return `from ${formatDateKey(from)} onward`;
  if (to) return `up to ${formatDateKey(to)}`;
  return "for all dates";
}

export type PaymentFilters = DateRange & {
  /** Garden Center or Coffee Shop also shows the payments tagged Both. This narrows the list only, never the sums. */
  business?: BusinessTag | null;
};

/** Paid within the range. (The two ends come from a page's address: only a real day is used.) */
function paidWithin(range: DateRange) {
  return and(
    isDateKey(range.from) ? gte(payments.paidOn, range.from) : undefined,
    isDateKey(range.to) ? lte(payments.paidOn, range.to) : undefined,
  );
}

const newestFirst = [desc(payments.paidOn), desc(payments.createdAt), desc(payments.id)];

/**
 * The payments, the newest payment date first. Removed ones are left out.
 * Stops at `limit` rows; `more` says there are more. The sums for the same
 * dates come from `paymentTotals`, never from these rows.
 */
export async function listPayments(
  q: Queryable,
  filters: PaymentFilters = {},
  limit: number = LIST_SHOWN,
): Promise<RecordList<PaymentView>> {
  const rows = await selectPayments(q)
    .where(
      and(
        isNull(payments.removedAt),
        paidWithin(filters),
        filters.business ? inArray(payments.businessTag, businessFilterTags(filters.business)) : undefined,
      ),
    )
    .orderBy(...newestFirst)
    .limit(limit + 1);
  return cutList(rows.map(toView), limit);
}

/**
 * The sums of the payments in a range of dates: one for each business
 * tag, and one for all of them. Each is ready to show ("$4,200.50"), and
 * `cents` has the same four as the text of their whole cents.
 */
export type PaymentTotals = {
  /** The payments tagged Garden Center (those tagged Both are not in here). */
  gardenCenter: string;
  /** The payments tagged Coffee Shop (those tagged Both are not in here). */
  coffeeShop: string;
  /** The payments tagged Both. */
  both: string;
  /** Every payment, each counted once: the three above added up. */
  all: string;
  cents: { gardenCenter: string; coffeeShop: string; both: string; all: string };
  /** How many payments the sums are over. */
  count: number;
};

/**
 * The four sums for the chosen dates, worked out by the database over
 * every payment in those dates that is not removed: however many there
 * are (the list on screen stops at a number of rows), and whatever
 * business the list is narrowed to. No payment is counted twice: a
 * payment tagged Both is in "Both" and in "All", and in neither of the
 * two businesses' own sums.
 */
export async function paymentTotals(q: Queryable, range: DateRange = {}): Promise<PaymentTotals> {
  const sumOf = (tag: BusinessTag) =>
    sql<string>`coalesce(sum(${payments.amountCents}) filter (where ${payments.businessTag} = ${tag}), 0)::text`;
  const [row] = await q
    .select({
      gardenCenter: sumOf("garden_center"),
      coffeeShop: sumOf("coffee_shop"),
      both: sumOf("both"),
      all: sql<string>`coalesce(sum(${payments.amountCents}), 0)::text`,
      count: sql<number>`count(*)::int`,
    })
    .from(payments)
    .where(and(isNull(payments.removedAt), paidWithin(range)));
  // (A sum comes back from the database as text; `BigInt` checks that it is a whole number.)
  const cents = {
    gardenCenter: BigInt(row.gardenCenter),
    coffeeShop: BigInt(row.coffeeShop),
    both: BigInt(row.both),
    all: BigInt(row.all),
  };
  return {
    gardenCenter: formatMoney(cents.gardenCenter),
    coffeeShop: formatMoney(cents.coffeeShop),
    both: formatMoney(cents.both),
    all: formatMoney(cents.all),
    cents: {
      gardenCenter: String(cents.gardenCenter),
      coffeeShop: String(cents.coffeeShop),
      both: String(cents.both),
      all: String(cents.all),
    },
    count: Number(row.count),
  };
}

/** The payments of one quote, with how many there are and what they add up to. */
export type QuotePayments = RecordList<PaymentView> & {
  /** How many payments (not removed) name this quote, the ones past `rows` included. */
  count: number;
  /** What they add up to, ready to show ("$2,400.00"), worked out by the database over all of them. */
  total: string;
  /** The same sum as the text of its whole cents. */
  totalCents: string;
};

/**
 * The payments that name this quote (not removed), the newest payment
 * date first, and their sum, for the quote's page. The sum is worked out
 * by the database over all of them, not over the rows handed back.
 */
export async function listPaymentsOfQuote(q: Queryable, quoteId: string, limit: number = LIST_SHOWN): Promise<QuotePayments> {
  if (!isUuid(quoteId)) return { rows: [], more: false, count: 0, total: formatMoney(BigInt(0)), totalCents: "0" };
  const ofQuote = and(eq(payments.quoteId, quoteId), isNull(payments.removedAt));
  const rows = await selectPayments(q)
    .where(ofQuote)
    .orderBy(...newestFirst)
    .limit(limit + 1);
  const [sum] = await q
    .select({ total: sql<string>`coalesce(sum(${payments.amountCents}), 0)::text`, count: sql<number>`count(*)::int` })
    .from(payments)
    .where(ofQuote);
  const total = BigInt(sum.total);
  return { ...cutList(rows.map(toView), limit), count: Number(sum.count), total: formatMoney(total), totalCents: String(total) };
}

/** The payments made to one vendor (not removed), the newest payment date first, for the vendor's page. */
export async function listPaymentsOfVendor(
  q: Queryable,
  vendorId: string,
  limit: number = LIST_SHOWN,
): Promise<RecordList<PaymentView>> {
  if (!isUuid(vendorId)) return { rows: [], more: false };
  const rows = await selectPayments(q)
    .where(and(eq(payments.vendorId, vendorId), isNull(payments.removedAt)))
    .orderBy(...newestFirst)
    .limit(limit + 1);
  return cutList(rows.map(toView), limit);
}

/** Removed payments, the most recently removed first, for the "Removed (n)" fold. */
export async function listRemovedPayments(q: Queryable, limit: number = LIST_SHOWN): Promise<PaymentView[]> {
  const rows = await selectPayments(q)
    .where(isNotNull(payments.removedAt))
    .orderBy(desc(payments.removedAt), desc(payments.id))
    .limit(limit);
  return rows.map(toView);
}

/** One payment, whether or not it has been removed (check `removedAt`). */
export async function loadPayment(q: Queryable, paymentId: string): Promise<PaymentView | null> {
  if (!isUuid(paymentId)) return null;
  const [row] = await selectPayments(q).where(eq(payments.id, paymentId));
  return row ? toView(row) : null;
}

// ------------------------------------------------------------------- checks

/** What the "Paid to" box of the form chose: a vendor there is, "New vendor", or a name typed in. */
type PayeePick = VendorPick | { kind: "typed"; name: string };

const CHOOSE_WHO_WAS_PAID = `Choose who was paid: a vendor, "${NEW_VENDOR_CHOICE}", or "${PAID_TO_TYPED_CHOICE}".`;

/** Read the "Paid to" box. Nothing is saved or looked up here. */
function parsePayee(vendorId: unknown, newVendor: unknown, paidTo: unknown): PayeePick {
  if (vendorId === PAID_TO_TYPED) {
    return { kind: "typed", name: cleanLine(paidTo, { label: PAID_TO_TYPED_LABEL, max: NAME_MAX, required: true }) };
  }
  if (vendorId === null || vendorId === undefined || vendorId === "") throw new AppError(CHOOSE_WHO_WAS_PAID);
  return parseVendorPick(vendorId, newVendor);
}

/** Read the amount of a payment: required, and above zero. */
function parseAmount(value: unknown): bigint {
  const cents = parseMoney(value);
  if (cents === null) throw new AppError(`Fill in "${PAYMENT_LABELS.amount}" before saving.`);
  if (cents <= BigInt(0)) throw new AppError("A payment has to be for more than $0.00. Type the amount that was paid.");
  return cents;
}

function parseMethod(value: unknown): PaymentMethod {
  if (isPaymentMethod(value)) return value;
  const words = PAYMENT_METHODS.map((method) => PAYMENT_METHOD_LABELS[method]);
  throw new AppError(`Choose a payment method: ${words.slice(0, -1).join(", ")} or ${words.at(-1)}.`);
}

/** Read the "Quote" box: a quote's id, or empty for none. Nothing is looked up here. */
function parseQuotePick(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(FORM_UNREADABLE);
  return value;
}

/** Read and check everything the payment form sent. Nothing is saved here. */
function readPayment(input: PaymentInput) {
  if (typeof input !== "object" || input === null) throw new AppError(FORM_UNREADABLE);
  return {
    paidOn: parseDay(input.paidOn, PAYMENT_LABELS.paidOn, { required: true }),
    pick: parsePayee(input.vendorId, input.newVendor, input.paidTo),
    amountCents: parseAmount(input.amount),
    method: parseMethod(input.method),
    purpose: cleanLine(input.purpose, { label: PAYMENT_LABELS.purpose, max: SHORT_LINE_MAX }),
    businessTag: requireBusinessTag(input.businessTag),
    quoteId: parseQuotePick(input.quoteId),
  };
}

/**
 * The quote a payment being saved will name, inside the payment's
 * transaction. A pick that has not changed (`current`, the quote the
 * payment already names) is always kept, also when that quote has been
 * removed since. Any other pick must be a quote that is there and not
 * removed.
 */
async function quoteForPayment(tx: Tx, pick: string | null, options: { current?: string | null } = {}): Promise<string | null> {
  if (pick === null || pick === options.current) return pick;
  const [row] = await tx
    .select({ project: quotes.project, removedAt: quotes.removedAt, name: vendors.name, company: vendors.company })
    .from(quotes)
    .innerJoin(vendors, eq(vendors.id, quotes.vendorId))
    .where(eq(quotes.id, pick));
  if (!row) throw new AppError(`That quote could not be found. Choose another quote, or "${NO_QUOTE_CHOICE}".`);
  if (row.removedAt) {
    throw new AppError(
      `The quote ${quoteLabel(row.project, row)} has been removed, so it can't be chosen. Choose another quote, or "${NO_QUOTE_CHOICE}".`,
    );
  }
  return pick;
}

/**
 * Who a payment being saved is paid to, inside the payment's transaction:
 * the two columns to store (exactly one of them is filled) and the name
 * for the activity line. A vendor goes through `vendorForRecord`: "New
 * vendor" is added right here, and a vendor that has not changed is kept
 * also when it has been removed since.
 */
async function payeeForPayment(
  tx: Tx,
  actor: Actor,
  pick: PayeePick,
  options: { current?: string | null; now: Date },
): Promise<{ vendorId: string | null; paidTo: string | null; label: string }> {
  if (pick.kind === "typed") return { vendorId: null, paidTo: pick.name, label: pick.name };
  const vendor = await vendorForRecord(tx, actor, pick, options);
  return { vendorId: vendor.id, paidTo: null, label: vendor.label };
}

/**
 * The payment row, removed or not, or a plain-English error if it is
 * missing. For the Remove and Restore buttons, not for the edit form.
 *
 * The row is always held until the press is done, so that two presses on
 * the same payment at the same moment go one after the other: the second
 * then sees what the first one did (already removed, already restored,
 * already that status) and quietly changes nothing.
 */
async function requirePayment(tx: Tx, paymentId: string) {
  if (!isUuid(paymentId)) throw new AppError(goneSentence(THING));
  const [row] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
  if (!row) {
    // A row the person may read but not hold is a matter of permission, not a missing record.
    const [there] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.id, paymentId));
    throw new AppError(there ? NO_PERMISSION : goneSentence(THING));
  }
  return row;
}

/** How an activity line names a payment: `of $1,200.00 to Northside Electric`. */
async function amountAndPayee(
  tx: Tx,
  row: { amountCents: bigint; vendorId: string | null; paidTo: string | null },
): Promise<string> {
  let name = row.paidTo;
  if (row.vendorId) {
    const [vendor] = await tx
      .select({ name: vendors.name, company: vendors.company })
      .from(vendors)
      .where(eq(vendors.id, row.vendorId));
    name = vendor ? vendorLabel(vendor) : null;
  }
  return `of ${formatMoney(row.amountCents)}${name ? ` to ${name}` : ""}`;
}

// ------------------------------------------------------------------ changes

/**
 * Add a payment. With "New vendor" chosen in "Paid to", the vendor is
 * added in the same step: both are saved, or neither.
 *
 * With `addKey` (see `newPaymentKey`) the same press sent twice is one
 * payment: the second answer is the first one's id, whatever has happened
 * to that payment since.
 * (`now` exists for tests; the database checks that it is the real time.)
 */
export async function addPayment(
  actor: Actor,
  input: PaymentInput & { addKey?: unknown; now?: Date },
): Promise<{ id: string; vendorId: string | null }> {
  assertCan(actor, "manage_records");
  const payment = readPayment(input);
  const addKey = parseAddKey(input.addKey);
  const now = input.now ?? new Date();
  const added = await asUser(actor.id, async (tx) => {
    // (Asked before anything is written: a second press must not add "New vendor" a second time either.)
    const before = addKey ? await savedUnderKey(tx, actor, addKey) : null;
    if (before) return before;
    const quoteId = await quoteForPayment(tx, payment.quoteId);
    const paidTo = await payeeForPayment(tx, actor, payment.pick, { now });
    const [created] = await tx
      .insert(payments)
      .values({
        ...(addKey ? { id: addKey } : {}),
        paidOn: payment.paidOn,
        vendorId: paidTo.vendorId,
        paidTo: paidTo.paidTo,
        amountCents: payment.amountCents,
        method: payment.method,
        purpose: payment.purpose,
        businessTag: payment.businessTag,
        quoteId,
        createdAt: now,
        createdBy: actor.id,
        updatedAt: now,
        updatedBy: actor.id,
      })
      // (Two presses with one key in the very same moment: the database lets one of them in.)
      .onConflictDoNothing({ target: payments.id })
      .returning({ id: payments.id })
      .catch(notAllowedByDatabase);
    if (!created) throw new SavedInThisMoment();
    await logActivity(tx, actor.id, {
      action: "payment.added",
      entityType: "payment",
      entityId: created.id,
      summary: `Added the payment of ${formatMoney(payment.amountCents)} to ${paidTo.label}`,
      data: {
        // (An amount never travels as a bigint: the activity log keeps the text of its cents.)
        amountCents: String(payment.amountCents),
        paidOn: payment.paidOn,
        vendorId: paidTo.vendorId,
        paidTo: paidTo.paidTo,
        method: payment.method,
        businessTag: payment.businessTag,
        quoteId,
      },
    });
    return { id: created.id, vendorId: paidTo.vendorId };
  }).catch((error: unknown) => {
    // Everything this press did is undone (a vendor it added with "New vendor" as well).
    if (error instanceof SavedInThisMoment) return null;
    throw error;
  });
  if (added) return added;
  const saved = await asUser(actor.id, (tx) => savedUnderKey(tx, actor, addKey!));
  if (!saved) throw new AppError(NO_PERMISSION);
  return saved;
}

/** The fields of a payment that are plain values, with the words an activity line uses for each. */
const FIELD_WORDS = {
  paidOn: "paid on",
  method: "payment method",
  purpose: "purpose",
  businessTag: "business",
} as const;

/**
 * Save the payment's edit form. `seen` is the time it was last changed
 * when the form's page was drawn (`parseSeen`): if someone has changed it
 * since, the save is refused in a sentence that says who, and the same
 * press sent again (from the page as redrawn) replaces their changes.
 * Saving exactly what is stored changes nothing and is quietly accepted.
 */
export async function editPayment(
  actor: Actor,
  paymentId: string,
  input: PaymentInput,
  seen: unknown,
): Promise<{ changed: boolean }> {
  assertCan(actor, "manage_records");
  const payment = readPayment(input);
  const seenAt = parseSeen(seen);
  return asUser(actor.id, async (tx) => {
    if (!isUuid(paymentId)) throw new AppError(goneWhileEditing(THING));
    // Locked, so that two saves of the same payment go one after the other.
    const [row] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (!row) {
      // A row the person may read but not lock is a matter of permission, not a missing record.
      const [there] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.id, paymentId));
      throw new AppError(there ? NO_PERMISSION : goneWhileEditing(THING));
    }
    if (row.removedAt) throw new AppError(removedWhileEditing(THING, await personName(tx, row.removedBy)));

    const changes: Record<string, unknown> = {};
    const words: string[] = [];
    if (row.paidOn !== payment.paidOn) {
      changes.paidOn = { from: row.paidOn, to: payment.paidOn };
      words.push(FIELD_WORDS.paidOn);
    }
    const { pick } = payment;
    const payeeChanged = pick.kind === "typed" ? row.paidTo !== pick.name : pick.kind === "new" || pick.id !== row.vendorId;
    if (payeeChanged) words.push("paid to");
    if (row.amountCents !== payment.amountCents) {
      changes.amountCents = { from: String(row.amountCents), to: String(payment.amountCents) };
      words.push("amount");
    }
    for (const key of ["method", "purpose", "businessTag"] as const) {
      if (row[key] === payment[key]) continue;
      changes[key] = { from: row[key], to: payment[key] };
      words.push(FIELD_WORDS[key]);
    }
    if (row.quoteId !== payment.quoteId) {
      changes.quoteId = { from: row.quoteId, to: payment.quoteId };
      words.push("quote");
    }
    if (words.length === 0) return { changed: false };
    await requireNotChangedSince(tx, actor, row, seenAt, THING);

    // A quote and a vendor that have not changed are kept, also when they
    // have been removed since; "New vendor" adds the vendor here. (All of
    // this is one transaction: a save that is refused further down leaves
    // no vendor behind.)
    const now = new Date();
    const quoteId = await quoteForPayment(tx, payment.quoteId, { current: row.quoteId });
    const paidTo = await payeeForPayment(tx, actor, pick, { current: row.vendorId, now });
    if (payeeChanged) {
      changes.paidTo = {
        from: { vendorId: row.vendorId, paidTo: row.paidTo },
        to: { vendorId: paidTo.vendorId, paidTo: paidTo.paidTo },
      };
    }
    requireChanged(
      await tx
        .update(payments)
        .set({
          paidOn: payment.paidOn,
          vendorId: paidTo.vendorId,
          paidTo: paidTo.paidTo,
          amountCents: payment.amountCents,
          method: payment.method,
          purpose: payment.purpose,
          businessTag: payment.businessTag,
          quoteId,
          updatedAt: now,
          updatedBy: actor.id,
        })
        .where(eq(payments.id, paymentId))
        .returning({ id: payments.id }),
    );
    await logActivity(tx, actor.id, {
      action: "payment.changed",
      entityType: "payment",
      entityId: paymentId,
      summary: `Changed the payment of ${formatMoney(payment.amountCents)} to ${paidTo.label}: ${words.join(", ")}`,
      data: { changes },
    });
    return { changed: true };
  });
}

/**
 * Remove a payment (soft: it is hidden and left out of every sum, and can
 * be restored). A second press changes nothing.
 */
export async function removePayment(actor: Actor, paymentId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requirePayment(tx, paymentId);
    if (row.removedAt) return;
    const now = new Date();
    requireChanged(
      await tx
        .update(payments)
        .set({ removedAt: now, removedBy: actor.id, updatedAt: now, updatedBy: actor.id })
        .where(eq(payments.id, paymentId))
        .returning({ id: payments.id }),
    );
    await logActivity(tx, actor.id, {
      action: "payment.removed",
      entityType: "payment",
      entityId: paymentId,
      summary: `Removed the payment ${await amountAndPayee(tx, row)}`,
    });
  });
}

/** Put a removed payment back, with everything it had. It counts in the sums again. A second press changes nothing. */
export async function restorePayment(actor: Actor, paymentId: string): Promise<void> {
  assertCan(actor, "manage_records");
  await asUser(actor.id, async (tx) => {
    const row = await requirePayment(tx, paymentId);
    if (!row.removedAt) return;
    requireChanged(
      await tx
        .update(payments)
        .set({ removedAt: null, removedBy: null, updatedAt: new Date(), updatedBy: actor.id })
        .where(eq(payments.id, paymentId))
        .returning({ id: payments.id }),
    );
    await logActivity(tx, actor.id, {
      action: "payment.restored",
      entityType: "payment",
      entityId: paymentId,
      summary: `Restored the payment ${await amountAndPayee(tx, row)}`,
    });
  });
}
