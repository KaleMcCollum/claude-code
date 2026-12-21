import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, payments, vendors } from "@/db/schema";
import {
  NO_QUOTE_CHOICE,
  PAID_TO_TYPED,
  PAID_TO_TYPED_CHOICE,
  PAID_TO_TYPED_LABEL,
  PAYMENT_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentInput,
  RANGE_RUNS_BACKWARDS,
  addPayment,
  dateRangeWords,
  editPayment,
  listPayments,
  listPaymentsOfQuote,
  listPaymentsOfVendor,
  listRemovedPayments,
  loadPayment,
  newPaymentKey,
  paymentTitle,
  paymentTotals,
  readDateRange,
  removePayment,
  restorePayment,
} from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote, restoreQuote } from "@/lib/quotes";
import { FORM_UNREADABLE } from "@/lib/records";
import { changeUserRole } from "@/lib/users";
import { NEW_VENDOR, addVendor, listVendorChoices, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Payments. The vendors, amounts and purposes are made up.
 */

const view = async (id: string) => (await asSystem((db) => loadPayment(db, id)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(payments).where(eq(payments.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
/** The list as `day amount payee`, with the filters given. */
const shown = async (...args: Parameters<typeof listPayments> extends [unknown, ...infer Rest] ? Rest : never) =>
  (await asSystem((db) => listPayments(db, ...args))).rows.map((payment) => `${payment.paidOn} ${payment.amount} ${payment.paidTo.label}`);
const vendorNames = async () => (await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label);
/** The four sums of a range of dates, as they are shown. */
const sums = async (range?: { from?: string | null; to?: string | null }) => {
  const totals = await asSystem((db) => paymentTotals(db, range));
  return [totals.gardenCenter, totals.coffeeShop, totals.both, totals.all, totals.count];
};
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A time in the past, a number of minutes after noon on November 2, 2026 (so that the order of same-day payments is known). */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let electric: string;
let roasters: string;
/** The quote "Greenhouse wiring" from Northside Electric. */
let wiring: string;

/** What the payment form sends, with `fields` filled in. */
const form = (fields: Partial<PaymentInput> & { addKey?: unknown; now?: Date } = {}): PaymentInput & { addKey?: unknown; now?: Date } => ({
  paidOn: "2026-11-10",
  vendorId: electric,
  newVendor: "",
  paidTo: "",
  amount: "1200",
  method: "check",
  purpose: "",
  businessTag: "garden_center",
  quoteId: "",
  ...fields,
});

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
  electric = (await addVendor(kale, { ...blank, company: "Northside Electric" })).id;
  roasters = (await addVendor(kale, { ...blank, name: "Sam", company: "Red River Roasters" })).id;
  wiring = (
    await addQuote(kale, {
      project: "Greenhouse wiring",
      vendorId: electric,
      amount: "2400",
      receivedOn: "",
      validUntil: "",
      workDate: "",
      businessTag: "garden_center",
      sectionId: "",
    })
  ).id;
});

describe("adding a payment", () => {
  it("to a vendor: keeps the date, who was paid, the amount, the way it was paid, the purpose, the business and the quote", async () => {
    const { id, vendorId } = await addPayment(
      kale,
      form({ paidOn: "2026-11-10", amount: " $1,200 ", method: "check", purpose: "  Deposit,  half up front ", quoteId: wiring, now: at(0) }),
    );
    expect(vendorId).toBe(electric);
    expect(await view(id)).toMatchObject({
      id,
      paidOn: "2026-11-10",
      paidTo: { kind: "vendor", id: electric, label: "Northside Electric", removed: false },
      // An amount is a value: shown one way, whatever way it was typed.
      amount: "$1,200.00",
      amountCents: "120000",
      method: "check",
      purpose: "Deposit, half up front",
      businessTag: "garden_center",
      quote: { id: wiring, label: "Greenhouse wiring (Northside Electric)", removed: false },
      removedAt: null,
      removedByName: null,
    });
    const stored = await row(id);
    // The vendor is a link, never a copy of its name.
    expect(stored).toMatchObject({ vendorId: electric, paidTo: null, amountCents: BigInt(120000), createdBy: kale.id, updatedBy: kale.id });
    expect(stored.createdAt).toEqual(at(0));
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["payment.added", "payment", "Added the payment of $1,200.00 to Northside Electric", kale.id],
    ]);
    // The amount travels as the text of its cents.
    expect((await logOf(id))[0].data).toEqual({
      amountCents: "120000",
      paidOn: "2026-11-10",
      vendorId: electric,
      paidTo: null,
      method: "check",
      businessTag: "garden_center",
      quoteId: wiring,
    });
  });

  it("to someone who is not a vendor: the name that was typed is kept, tidied to one line, and no vendor is made", async () => {
    const before = await vendorNames();
    const { id, vendorId } = await addPayment(
      casey,
      form({ vendorId: PAID_TO_TYPED, paidTo: "  County   permit office ", amount: "85.5", method: "card", purpose: "Sign permit", businessTag: "both", paidOn: "2026-11-12", now: at(1) }),
    );
    expect(vendorId).toBeNull();
    expect(await view(id)).toMatchObject({
      paidTo: { kind: "typed", label: "County permit office" },
      amount: "$85.50",
      method: "card",
      purpose: "Sign permit",
      businessTag: "both",
      quote: null,
    });
    expect(await row(id)).toMatchObject({ vendorId: null, paidTo: "County permit office" });
    expect((await logOf(id))[0].summary).toBe("Added the payment of $85.50 to County permit office");
    expect((await logOf(id))[0].data).toMatchObject({ vendorId: null, paidTo: "County permit office", quoteId: null });
    expect(await vendorNames()).toEqual(before);
    // What was typed for the other choices of the box is not read.
    const other = await addPayment(casey, form({ vendorId: roasters, paidTo: "Ignored", newVendor: "Ignored too", amount: "310.25", method: "bank_transfer", businessTag: "coffee_shop", paidOn: "2026-11-12", now: at(2) }));
    expect(await row(other.id)).toMatchObject({ vendorId: roasters, paidTo: null });
    expect((await view(other.id)).paidTo).toEqual({ kind: "vendor", id: roasters, label: "Sam, Red River Roasters", removed: false });
  });

  it("with New vendor chosen, the vendor is added in the same step, with its own line in the activity log", async () => {
    const { id, vendorId } = await addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "  Dakota   Seed Co. ", amount: "64", method: "cash", businessTag: "garden_center", paidOn: "2026-11-05", now: at(3) }));
    expect(await asSystem((db) => loadVendor(db, vendorId!))).toMatchObject({ label: "Dakota Seed Co.", name: null, company: "Dakota Seed Co." });
    expect((await view(id)).paidTo).toEqual({ kind: "vendor", id: vendorId, label: "Dakota Seed Co.", removed: false });
    expect((await logOf(vendorId!)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["vendor.added", 'Added the vendor "Dakota Seed Co."', kale.id],
    ]);
    expect((await logOf(id))[0].summary).toBe("Added the payment of $64.00 to Dakota Seed Co.");
  });

  it("the new vendor and the payment are saved together or not at all", async () => {
    // A stand-in for anything that can stop the payment from being saved after the vendor was.
    await asSystem((db) => db.execute(sql`alter table payments add constraint only_for_this_test check (purpose <> 'Cannot be saved')`));
    try {
      await expect(addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", purpose: "Cannot be saved" }))).rejects.toThrow();
    } finally {
      await asSystem((db) => db.execute(sql`alter table payments drop constraint only_for_this_test`));
    }
    expect(await vendorNames()).not.toContain("Half Saved Supply");
    expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Half Saved Supply")))).toEqual([]);
    expect(await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.summary, 'Added the vendor "Half Saved Supply"')))).toEqual([]);
    // A form that is refused before anything is saved leaves no vendor behind either.
    await expect(addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", quoteId: NO_SUCH_ID }))).rejects.toThrow("That quote could not be found.");
    expect(await vendorNames()).not.toContain("Half Saved Supply");
  });

  it("refuses a form that is not filled in or cannot be read, naming the field as it is labelled", async () => {
    await expect(addPayment(kale, form({ paidOn: "" }))).rejects.toThrow('Choose a date for "Paid on".');
    await expect(addPayment(kale, form({ paidOn: "last Friday" }))).rejects.toThrow('"Paid on" is not a date the app can read.');
    const WHO = 'Choose who was paid: a vendor, "New vendor", or "Someone else (type the name)".';
    await expect(addPayment(kale, form({ vendorId: "" }))).rejects.toThrow(WHO);
    await expect(addPayment(kale, form({ vendorId: null }))).rejects.toThrow(WHO);
    await expect(addPayment(kale, form({ vendorId: PAID_TO_TYPED, paidTo: "  " }))).rejects.toThrow('Fill in "Who was paid" before saving.');
    await expect(addPayment(kale, form({ vendorId: PAID_TO_TYPED, paidTo: "x".repeat(161) }))).rejects.toThrow('"Who was paid" can be up to 160 characters. This is 161.');
    await expect(addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "" }))).rejects.toThrow('Fill in "Company or name" before saving.');
    await expect(addPayment(kale, form({ vendorId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    // A payment has an amount, and it is above zero.
    await expect(addPayment(kale, form({ amount: "" }))).rejects.toThrow('Fill in "Amount" before saving.');
    await expect(addPayment(kale, form({ amount: "0" }))).rejects.toThrow("A payment has to be for more than $0.00. Type the amount that was paid.");
    await expect(addPayment(kale, form({ amount: "$0.00" }))).rejects.toThrow("A payment has to be for more than $0.00.");
    await expect(addPayment(kale, form({ amount: "twelve hundred" }))).rejects.toThrow("That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50.");
    await expect(addPayment(kale, form({ amount: "-1200" }))).rejects.toThrow("An amount can't be below zero. Type it without a minus sign.");
    await expect(addPayment(kale, form({ amount: "12.345" }))).rejects.toThrow("An amount has at most two digits after the point, like 4200.50.");
    await expect(addPayment(kale, form({ amount: "1,000,000,000" }))).rejects.toThrow("That amount is too large. The most that can be entered is $999,999,999.99.");
    const HOW = "Choose a payment method: Check, Card, Cash, Bank transfer or Other.";
    await expect(addPayment(kale, form({ method: "" }))).rejects.toThrow(HOW);
    await expect(addPayment(kale, form({ method: "barter" }))).rejects.toThrow(HOW);
    await expect(addPayment(kale, form({ purpose: "x".repeat(201) }))).rejects.toThrow('"Purpose" can be up to 200 characters. This is 201.');
    // The business is required on a payment.
    await expect(addPayment(kale, form({ businessTag: "" }))).rejects.toThrow("Choose a business: Garden Center, Coffee Shop or Both.");
    await expect(addPayment(kale, form({ businessTag: "bakery" }))).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(addPayment(kale, form({ quoteId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addPayment(kale, null as unknown as PaymentInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(PAYMENT_LABELS)).toEqual(["Paid on", "Paid to", "Amount", "Payment method", "Purpose", "Business", "Quote"]);
    expect(PAYMENT_METHODS.map((method) => PAYMENT_METHOD_LABELS[method])).toEqual(["Check", "Card", "Cash", "Bank transfer", "Other"]);
    expect([PAID_TO_TYPED, PAID_TO_TYPED_CHOICE, PAID_TO_TYPED_LABEL, NO_QUOTE_CHOICE]).toEqual(["typed", "Someone else (type the name)", "Who was paid", "No quote"]);
  });

  it("refuses a vendor or a quote that is not there or has been removed, and says what to choose instead", async () => {
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const gone = await addVendor(kale, { ...blank, company: "Closed Down Wiring" });
    const oldQuote = await addQuote(kale, { project: "Old shed", vendorId: gone.id, amount: "500", receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "" });
    await removeVendor(kale, gone.id);
    await removeQuote(kale, oldQuote.id);
    await expect(addPayment(kale, form({ vendorId: gone.id }))).rejects.toThrow("Closed Down Wiring has been removed, so it can't be chosen. Choose another vendor.");
    await expect(addPayment(kale, form({ vendorId: NO_SUCH_ID }))).rejects.toThrow("That vendor could not be found. Choose another vendor.");
    await expect(addPayment(kale, form({ quoteId: oldQuote.id }))).rejects.toThrow(
      'The quote Old shed (Closed Down Wiring) has been removed, so it can\'t be chosen. Choose another quote, or "No quote".',
    );
    await expect(addPayment(kale, form({ quoteId: NO_SUCH_ID }))).rejects.toThrow('That quote could not be found. Choose another quote, or "No quote".');
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(payments))).length;
    await expect(addPayment(karen, form())).rejects.toThrow(DENIED);
    await expect(addPayment(karen, form({ vendorId: NEW_VENDOR, newVendor: "Sneaky Supplies" }))).rejects.toThrow(DENIED);
    await expect(addPayment(karen, form({ vendorId: PAID_TO_TYPED, paidTo: "Sneaky" }))).rejects.toThrow(DENIED);
    expect((await asSystem((db) => db.select().from(payments))).length).toBe(before);
    expect(await vendorNames()).not.toContain("Sneaky Supplies");
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    // Someone the database would let through (an Owner there), whose sign-in does not carry the
    // permission: the rules refuse on their own, so neither check is hidden behind the other.
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addPayment(kale, form({ purpose: "Checked twice", paidOn: "2026-10-01", amount: "10", now: at(4) }));
    await expect(addPayment(withoutIt, form({ purpose: "Sneaky payment" }))).rejects.toThrow(DENIED);
    await expect(editPayment(withoutIt, id, form({ purpose: "Sneaky payment", paidOn: "2026-10-01", amount: "10" }), await seenOf(id))).rejects.toThrow(DENIED);
    await expect(removePayment(withoutIt, id)).rejects.toThrow(DENIED);
    expect(await view(id)).toMatchObject({ purpose: "Checked twice", removedAt: null });
    await removePayment(kale, id);
    await expect(restorePayment(withoutIt, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await asSystem((db) => db.select().from(payments).where(eq(payments.purpose, "Sneaky payment")))).toEqual([]);
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const { id } = await addPayment(kale, form({ purpose: "Last word", paidOn: "2026-10-02", amount: "20", now: at(5) }));
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(addPayment(casey, form({ purpose: "Sneaky payment" }))).rejects.toThrow(DENIED);
      await expect(addPayment(casey, form({ purpose: "Sneaky payment", vendorId: NEW_VENDOR, newVendor: "Sneaky Supplies" }))).rejects.toThrow(DENIED);
      await expect(addPayment(casey, form({ purpose: "Sneaky payment", vendorId: PAID_TO_TYPED, paidTo: "Sneaky" }))).rejects.toThrow(DENIED);
      await expect(editPayment(casey, id, form({ purpose: "Sneaky payment", paidOn: "2026-10-02", amount: "20" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(removePayment(casey, id)).rejects.toThrow(DENIED);
      await removePayment(kale, id);
      await expect(restorePayment(casey, id)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ purpose: "Last word", removedByName: "Kale" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["payment.added", kale.id],
      ["payment.removed", kale.id],
    ]);
    expect(await vendorNames()).not.toContain("Sneaky Supplies");
  });
});

describe("the list of payments", () => {
  // So far (two more were removed):
  //   Nov 10  $1,200.00  Northside Electric      garden center  (for the quote)
  //   Nov 12  $85.50     County permit office    both
  //   Nov 12  $310.25    Sam, Red River Roasters coffee shop
  //   Nov 5   $64.00     Dakota Seed Co.         garden center
  beforeAll(async () => {
    await addPayment(kale, form({ paidOn: "2026-12-01", amount: "1200", method: "check", purpose: "Balance", quoteId: wiring, now: at(6) }));
    await addPayment(kale, form({ paidOn: "2026-10-28", vendorId: roasters, amount: "0.10", method: "cash", businessTag: "coffee_shop", now: at(7) }));
    await addPayment(kale, form({ paidOn: "2026-10-28", vendorId: roasters, amount: "0.20", method: "cash", businessTag: "coffee_shop", now: at(8) }));
  });

  it("shows the newest payment date first (the later added first on the same day), and leaves out what was removed", async () => {
    expect(await shown()).toEqual([
      "2026-12-01 $1,200.00 Northside Electric",
      "2026-11-12 $310.25 Sam, Red River Roasters",
      "2026-11-12 $85.50 County permit office",
      "2026-11-10 $1,200.00 Northside Electric",
      "2026-11-05 $64.00 Dakota Seed Co.",
      "2026-10-28 $0.20 Sam, Red River Roasters",
      "2026-10-28 $0.10 Sam, Red River Roasters",
    ]);
    expect((await asSystem((db) => listPayments(db))).more).toBe(false);
  });

  it("can be narrowed to a business: a payment tagged Both shows under either", async () => {
    expect(await shown({ business: "coffee_shop" })).toEqual([
      "2026-11-12 $310.25 Sam, Red River Roasters",
      "2026-11-12 $85.50 County permit office",
      "2026-10-28 $0.20 Sam, Red River Roasters",
      "2026-10-28 $0.10 Sam, Red River Roasters",
    ]);
    expect(await shown({ business: "garden_center" })).toEqual([
      "2026-12-01 $1,200.00 Northside Electric",
      "2026-11-12 $85.50 County permit office",
      "2026-11-10 $1,200.00 Northside Electric",
      "2026-11-05 $64.00 Dakota Seed Co.",
    ]);
    expect(await shown({ business: "both" })).toEqual(["2026-11-12 $85.50 County permit office"]);
  });

  it("can be narrowed to a range of dates, both ends included; an end left out is open", async () => {
    expect(await shown({ from: "2026-11-05", to: "2026-11-12" })).toEqual([
      "2026-11-12 $310.25 Sam, Red River Roasters",
      "2026-11-12 $85.50 County permit office",
      "2026-11-10 $1,200.00 Northside Electric",
      "2026-11-05 $64.00 Dakota Seed Co.",
    ]);
    expect(await shown({ from: "2026-11-12" })).toEqual([
      "2026-12-01 $1,200.00 Northside Electric",
      "2026-11-12 $310.25 Sam, Red River Roasters",
      "2026-11-12 $85.50 County permit office",
    ]);
    expect(await shown({ to: "2026-11-04" })).toEqual(["2026-10-28 $0.20 Sam, Red River Roasters", "2026-10-28 $0.10 Sam, Red River Roasters"]);
    expect(await shown({ from: "2026-11-10", to: "2026-11-10" })).toEqual(["2026-11-10 $1,200.00 Northside Electric"]);
    expect(await shown({ from: "2026-11-06", to: "2026-11-09" })).toEqual([]);
    // A range that runs backwards holds no day.
    expect(await shown({ from: "2026-11-12", to: "2026-11-05" })).toEqual([]);
    expect(await shown({ from: "2026-11-05", to: "2026-11-12", business: "coffee_shop" })).toEqual([
      "2026-11-12 $310.25 Sam, Red River Roasters",
      "2026-11-12 $85.50 County permit office",
    ]);
    // An end that is not a day (the address can hold anything) is left open, never handed to the database.
    expect(await shown({ from: "soon", to: "2026-13-45" })).toHaveLength(7);
    expect(await shown({ from: null, to: null, business: null })).toHaveLength(7);
  });

  it("stops at a number of rows and says there are more", async () => {
    const first = await asSystem((db) => listPayments(db, {}, 3));
    expect(first.rows.map((payment) => payment.paidOn)).toEqual(["2026-12-01", "2026-11-12", "2026-11-12"]);
    expect(first.more).toBe(true);
    expect((await asSystem((db) => listPayments(db, {}, 7))).more).toBe(false);
  });

  it("an Advisor reads everything, amounts included", async () => {
    const seen = await asUser(karen.id, (tx) => listPayments(tx));
    expect(seen.rows).toHaveLength(7);
    expect(seen.rows[0]).toMatchObject({ amount: "$1,200.00", paidTo: { label: "Northside Electric" }, quote: { label: "Greenhouse wiring (Northside Electric)" } });
    expect((await asUser(karen.id, (tx) => paymentTotals(tx))).all).toBe("$2,860.05");
  });

  it("a vendor's payments can be read on their own; a payment to a typed name belongs to no vendor", async () => {
    const ofRoasters = await asSystem((db) => listPaymentsOfVendor(db, roasters));
    expect(ofRoasters.rows.map((payment) => [payment.paidOn, payment.amount])).toEqual([
      ["2026-11-12", "$310.25"],
      ["2026-10-28", "$0.20"],
      ["2026-10-28", "$0.10"],
    ]);
    expect(ofRoasters.more).toBe(false);
    expect(await asSystem((db) => listPaymentsOfVendor(db, roasters, 1))).toMatchObject({ more: true, rows: [{ amount: "$310.25" }] });
    expect((await asSystem((db) => listPaymentsOfVendor(db, electric))).rows.map((payment) => payment.purpose)).toEqual(["Balance", "Deposit, half up front"]);
    expect(await asSystem((db) => listPaymentsOfVendor(db, "not-an-id"))).toEqual({ rows: [], more: false });
    expect(await asSystem((db) => listPaymentsOfVendor(db, NO_SUCH_ID))).toEqual({ rows: [], more: false });
  });

  it("a quote's payments come with how many there are and what they add up to, worked out over all of them", async () => {
    const ofWiring = await asSystem((db) => listPaymentsOfQuote(db, wiring));
    expect(ofWiring.rows.map((payment) => [payment.paidOn, payment.amount, payment.purpose])).toEqual([
      ["2026-12-01", "$1,200.00", "Balance"],
      ["2026-11-10", "$1,200.00", "Deposit, half up front"],
    ]);
    expect(ofWiring).toMatchObject({ more: false, count: 2, total: "$2,400.00", totalCents: "240000" });
    // The sum is not the sum of the rows handed back: with room for one row it is still over both.
    expect(await asSystem((db) => listPaymentsOfQuote(db, wiring, 1))).toMatchObject({ more: true, count: 2, total: "$2,400.00", rows: [{ purpose: "Balance" }] });
    // A removed payment is not listed and not counted; restored, it is again.
    const balance = ofWiring.rows[0].id;
    await removePayment(kale, balance);
    expect(await asSystem((db) => listPaymentsOfQuote(db, wiring))).toMatchObject({ count: 1, total: "$1,200.00", totalCents: "120000", rows: [{ purpose: "Deposit, half up front" }] });
    await restorePayment(kale, balance);
    expect((await asUser(karen.id, (tx) => listPaymentsOfQuote(tx, wiring))).total).toBe("$2,400.00");
    // A quote nobody has paid yet, and an id that is none.
    const unpaid = await addQuote(kale, { project: "Fence", vendorId: electric, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" });
    const nothing = { rows: [], more: false, count: 0, total: "$0.00", totalCents: "0" };
    expect(await asSystem((db) => listPaymentsOfQuote(db, unpaid.id))).toEqual(nothing);
    expect(await asSystem((db) => listPaymentsOfQuote(db, "not-an-id"))).toEqual(nothing);
  });
});

describe("what the payments page says in words", () => {
  it("a payment is named by its amount and who was paid, as the activity log names it", async () => {
    const titles = (await asSystem((db) => listPayments(db))).rows.map(paymentTitle);
    expect(titles.slice(0, 3)).toEqual([
      "$1,200.00 to Northside Electric",
      "$310.25 to Sam, Red River Roasters",
      "$85.50 to County permit office",
    ]);
    // Who was paid already says so when that vendor has been removed since.
    expect(paymentTitle({ amount: "$340.00", paidTo: { kind: "vendor", id: NO_SUCH_ID, label: "Old Mill Pottery (removed)", removed: true } })).toBe(
      "$340.00 to Old Mill Pottery (removed)",
    );
  });

  it("the dates of the filter are read from the address: only a real day counts, anything else is an open end", () => {
    expect(readDateRange("2026-11-05", "2026-11-12")).toEqual({ from: "2026-11-05", to: "2026-11-12", backwards: false });
    expect(readDateRange("2026-11-05", "")).toEqual({ from: "2026-11-05", to: null, backwards: false });
    expect(readDateRange("", "2026-11-12")).toEqual({ from: null, to: "2026-11-12", backwards: false });
    expect(readDateRange("", "")).toEqual({ from: null, to: null, backwards: false });
    expect(readDateRange("soon", "2026-13-45")).toEqual({ from: null, to: null, backwards: false });
    expect(readDateRange(undefined, ["2026-11-12"])).toEqual({ from: null, to: null, backwards: false });
    expect(readDateRange("2026-11-12'--", null)).toEqual({ from: null, to: null, backwards: false });
  });

  it("a range that runs backwards is noticed (one day is not backwards), and the page has a sentence for it", async () => {
    expect(readDateRange("2026-11-12", "2026-11-05")).toEqual({ from: "2026-11-12", to: "2026-11-05", backwards: true });
    expect(readDateRange("2026-11-10", "2026-11-10").backwards).toBe(false);
    expect(readDateRange("2026-11-10", "2026-11-09").backwards).toBe(true);
    // An end that is no day is open, so nothing runs backwards.
    expect(readDateRange("2026-11-12", "never").backwards).toBe(false);
    // Such a range holds no day: the list is empty and every sum is zero, which is what the sentence says.
    const asked = readDateRange("2026-11-12", "2026-11-05");
    expect(await shown(asked)).toEqual([]);
    expect(await sums(asked)).toEqual(["$0.00", "$0.00", "$0.00", "$0.00", 0]);
    expect(RANGE_RUNS_BACKWARDS).toBe(
      'The "From" date is later than the "To" date, so no payment can be in these dates. Change one of the two dates.',
    );
    expect(RANGE_RUNS_BACKWARDS.toLowerCase()).not.toContain("reload");
  });

  it("the chosen dates are said in words, to follow the word Totals", () => {
    expect(dateRangeWords({})).toBe("for all dates");
    expect(dateRangeWords({ from: null, to: null })).toBe("for all dates");
    expect(dateRangeWords({ from: "2026-11-01", to: "2026-11-30" })).toBe("from Nov 1, 2026 to Nov 30, 2026");
    expect(dateRangeWords({ from: "2026-11-10", to: "2026-11-10" })).toBe("for Nov 10, 2026");
    expect(dateRangeWords({ from: "2026-11-01" })).toBe("from Nov 1, 2026 onward");
    expect(dateRangeWords({ to: "2026-11-30" })).toBe("up to Nov 30, 2026");
    // What is no day is an open end here too, as in the list and the sums.
    expect(dateRangeWords({ from: "soon", to: "2026-11-30" })).toBe("up to Nov 30, 2026");
    expect(dateRangeWords({ from: "2026-11-01", to: "2026-13-45" })).toBe("from Nov 1, 2026 onward");
    expect(dateRangeWords({ from: "soon", to: "later" })).toBe("for all dates");
  });
});

describe("the totals of the payments", () => {
  it("are four sums: Garden Center, Coffee Shop, Both, and All; no payment is counted twice", async () => {
    const totals = await asSystem((db) => paymentTotals(db));
    expect(totals).toEqual({
      gardenCenter: "$2,464.00",
      coffeeShop: "$310.55",
      both: "$85.50",
      all: "$2,860.05",
      cents: { gardenCenter: "246400", coffeeShop: "31055", both: "8550", all: "286005" },
      count: 7,
    });
    // "All" is the three added up: a payment tagged Both is in neither business's own sum.
    const { cents } = totals;
    expect(BigInt(cents.gardenCenter) + BigInt(cents.coffeeShop) + BigInt(cents.both)).toBe(BigInt(cents.all));
    // Ten cents and twenty cents are thirty cents, to the cent.
    expect(await sums({ to: "2026-10-31" })).toEqual(["$0.00", "$0.30", "$0.00", "$0.30", 2]);
  });

  it("are over the chosen dates, both ends included, and are never narrowed by the business the list is narrowed to", async () => {
    expect(await sums({ from: "2026-11-05", to: "2026-11-12" })).toEqual(["$1,264.00", "$310.25", "$85.50", "$1,659.75", 4]);
    expect(await sums({ from: "2026-11-12" })).toEqual(["$1,200.00", "$310.25", "$85.50", "$1,595.75", 3]);
    expect(await sums({ from: "2026-11-06", to: "2026-11-09" })).toEqual(["$0.00", "$0.00", "$0.00", "$0.00", 0]);
    expect(await sums({ from: "soon", to: null })).toEqual(["$2,464.00", "$310.55", "$85.50", "$2,860.05", 7]);
    // The list narrowed to the coffee shop shows two rows of these dates; the sums are still all four, over all four payments.
    const range = { from: "2026-11-05", to: "2026-11-12" };
    expect((await asSystem((db) => listPayments(db, { ...range, business: "coffee_shop" }))).rows).toHaveLength(2);
    // (`paymentTotals` takes the dates only; a business handed to it by mistake changes nothing.)
    expect(await sums({ ...range, business: "coffee_shop" } as never)).toEqual(["$1,264.00", "$310.25", "$85.50", "$1,659.75", 4]);
  });

  it("are worked out by the database over every payment, however few rows the list shows", async () => {
    const list = await asSystem((db) => listPayments(db, {}, 2));
    expect(list.rows).toHaveLength(2);
    expect(list.more).toBe(true);
    expect((await asSystem((db) => paymentTotals(db))).all).toBe("$2,860.05");
    // Sums stay exact where a plain number would not: three payments of the largest amount there is.
    const big: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      big.push((await addPayment(kale, form({ paidOn: "2031-01-01", amount: "999,999,999.99", businessTag: "both" }))).id);
    }
    expect(await sums({ from: "2031-01-01" })).toEqual(["$0.00", "$0.00", "$2,999,999,999.97", "$2,999,999,999.97", 3]);
    expect((await asSystem((db) => paymentTotals(db, { from: "2031-01-01" }))).cents.all).toBe("299999999997");
    for (const id of big) await removePayment(kale, id);
  });

  it("leave out a removed payment, and count it again when it is restored", async () => {
    const id = (await asSystem((db) => listPayments(db, { business: "both" }))).rows[0].id;
    await removePayment(casey, id);
    expect(await sums()).toEqual(["$2,464.00", "$310.55", "$0.00", "$2,774.55", 6]);
    await restorePayment(casey, id);
    expect(await sums()).toEqual(["$2,464.00", "$310.55", "$85.50", "$2,860.05", 7]);
  });
});

describe("changing a payment", () => {
  let id: string;
  const current = (fields: Partial<PaymentInput> = {}) =>
    form({ paidOn: "2026-11-10", vendorId: electric, amount: "$1,200.00", method: "check", purpose: "Deposit, half up front", businessTag: "garden_center", quoteId: wiring, ...fields });

  beforeAll(async () => {
    id = (await asSystem((db) => db.select().from(payments).where(eq(payments.purpose, "Deposit, half up front"))))[0].id;
  });

  it("saves what changed and says which fields in the activity log", async () => {
    expect(await editPayment(casey, id, current({ amount: "1,250", purpose: "Deposit" }), await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ amount: "$1,250.00", amountCents: "125000", purpose: "Deposit", paidTo: { label: "Northside Electric" } });
    expect(await row(id)).toMatchObject({ createdBy: kale.id, updatedBy: casey.id });
    const last = (await logOf(id)).at(-1)!;
    expect(last).toMatchObject({ action: "payment.changed", userId: casey.id });
    expect(last.summary).toBe("Changed the payment of $1,250.00 to Northside Electric: amount, purpose");
    expect(last.data).toEqual({
      changes: {
        amountCents: { from: "120000", to: "125000" },
        purpose: { from: "Deposit, half up front", to: "Deposit" },
      },
    });
    // The sums follow at once.
    expect((await asSystem((db) => paymentTotals(db))).gardenCenter).toBe("$2,514.00");
  });

  it("every field can change, and each is named in the words of the form", async () => {
    await tick();
    await editPayment(kale, id, current({ paidOn: "2026-11-11", amount: "1,250", method: "bank_transfer", purpose: "", businessTag: "both", quoteId: "" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ paidOn: "2026-11-11", method: "bank_transfer", purpose: null, businessTag: "both", quote: null });
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe("Changed the payment of $1,250.00 to Northside Electric: paid on, payment method, purpose, business, quote");
    expect(last.data).toEqual({
      changes: {
        paidOn: { from: "2026-11-10", to: "2026-11-11" },
        method: { from: "check", to: "bank_transfer" },
        purpose: { from: "Deposit", to: null },
        businessTag: { from: "garden_center", to: "both" },
        quoteId: { from: wiring, to: null },
      },
    });
    await tick();
    await editPayment(kale, id, current({ amount: "1,250", purpose: "Deposit" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ paidOn: "2026-11-10", method: "check", businessTag: "garden_center", quote: { id: wiring } });
  });

  it("who was paid can change from a vendor to a typed name, to a new vendor and back; exactly one of the two is ever stored", async () => {
    const now = current({ amount: "1,250", purpose: "Deposit" });
    await tick();
    await editPayment(kale, id, { ...now, vendorId: PAID_TO_TYPED, paidTo: "County permit office" }, await seenOf(id));
    expect(await row(id)).toMatchObject({ vendorId: null, paidTo: "County permit office" });
    expect((await view(id)).paidTo).toEqual({ kind: "typed", label: "County permit office" });
    let last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe("Changed the payment of $1,250.00 to County permit office: paid to");
    expect(last.data).toEqual({ changes: { paidTo: { from: { vendorId: electric, paidTo: null }, to: { vendorId: null, paidTo: "County permit office" } } } });
    // The same typed name again is no change; another name is.
    expect(await editPayment(kale, id, { ...now, vendorId: PAID_TO_TYPED, paidTo: " County  permit office " }, await seenOf(id))).toEqual({ changed: false });
    await tick();
    expect(await editPayment(kale, id, { ...now, vendorId: PAID_TO_TYPED, paidTo: "County clerk" }, await seenOf(id))).toEqual({ changed: true });
    expect(await row(id)).toMatchObject({ vendorId: null, paidTo: "County clerk" });

    await tick();
    await editPayment(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Valley Wiring" }, await seenOf(id));
    const moved = await view(id);
    expect(moved.paidTo).toMatchObject({ kind: "vendor", label: "Valley Wiring", removed: false });
    expect(await row(id)).toMatchObject({ paidTo: null });
    expect(await vendorNames()).toContain("Valley Wiring");
    last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe("Changed the payment of $1,250.00 to Valley Wiring: paid to");

    await tick();
    await editPayment(kale, id, now, await seenOf(id));
    expect(await row(id)).toMatchObject({ vendorId: electric, paidTo: null });
  });

  it("saving exactly what is stored changes nothing, however the amount is typed", async () => {
    const now = current({ amount: "1,250", purpose: "Deposit" });
    const before = await row(id);
    for (const amount of ["$1,250.00", "1250", "1250.0", " 1,250.00 "]) {
      expect(await editPayment(kale, id, { ...now, amount }, await seenOf(id))).toEqual({ changed: false });
    }
    // A second press that arrives after the first went through.
    expect(await editPayment(kale, id, now, before.createdAt.toISOString())).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
  });

  it("is refused when someone else changed it while the form was open, then goes through", async () => {
    const now = current({ amount: "1,250", purpose: "Deposit" });
    const kaleSaw = await seenOf(id);
    await tick();
    await editPayment(casey, id, { ...now, method: "card" }, kaleSaw);
    const kaleForm = { ...now, amount: "1,300" };
    await expect(editPayment(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this payment while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ amount: "$1,250.00", method: "card" });
    // With the time of the page as drawn again, the same form replaces Casey's change.
    await tick();
    expect(await editPayment(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ amount: "$1,300.00", method: "check" });
    // A refused save with New vendor leaves no vendor behind.
    await expect(editPayment(kale, id, { ...kaleForm, vendorId: NEW_VENDOR, newVendor: "Never Saved Wiring" }, kaleSaw)).rejects.toThrow("changed this payment");
    await expect(editPayment(kale, id, { ...kaleForm, vendorId: NEW_VENDOR, newVendor: "Never Saved Wiring", quoteId: NO_SUCH_ID }, await seenOf(id))).rejects.toThrow("That quote could not be found.");
    expect(await vendorNames()).not.toContain("Never Saved Wiring");
  });

  it("a vendor and a quote that have not changed are kept, also after they were removed; only a new pick has to be on offer", async () => {
    const now = current({ amount: "1,300", purpose: "Deposit" });
    await removeVendor(casey, electric);
    await removeQuote(casey, wiring);
    try {
      // The payment keeps both links and names them with "(removed)".
      expect(await view(id)).toMatchObject({
        paidTo: { kind: "vendor", id: electric, label: "Northside Electric (removed)", removed: true },
        quote: { id: wiring, label: "Greenhouse wiring (Northside Electric) (removed)", removed: true },
      });
      // Saving another field leaves both where they are.
      await tick();
      expect(await editPayment(kale, id, { ...now, purpose: "Deposit, paid by check" }, await seenOf(id))).toEqual({ changed: true });
      expect(await row(id)).toMatchObject({ vendorId: electric, quoteId: wiring });
      expect((await logOf(id)).at(-1)!.summary).toBe("Changed the payment of $1,300.00 to Northside Electric: purpose");
      // A payment that does not have them cannot be given them now.
      const other = (await asSystem((db) => db.select().from(payments).where(eq(payments.amountCents, BigInt(31025)))))[0].id;
      const otherForm = form({ paidOn: "2026-11-12", vendorId: roasters, amount: "310.25", method: "bank_transfer", businessTag: "coffee_shop" });
      await expect(editPayment(kale, other, { ...otherForm, vendorId: electric }, await seenOf(other))).rejects.toThrow("Northside Electric has been removed, so it can't be chosen. Choose another vendor.");
      await expect(editPayment(kale, other, { ...otherForm, quoteId: wiring }, await seenOf(other))).rejects.toThrow("The quote Greenhouse wiring (Northside Electric) has been removed, so it can't be chosen.");
      expect(await row(other)).toMatchObject({ vendorId: roasters, quoteId: null });
    } finally {
      await restoreVendor(casey, electric);
      await restoreQuote(casey, wiring);
    }
    expect(await view(id)).toMatchObject({ paidTo: { label: "Northside Electric", removed: false }, quote: { label: "Greenhouse wiring (Northside Electric)", removed: false } });
  });

  it("is refused in its own sentence when it was removed meanwhile, cannot be found, or the form cannot be read", async () => {
    const now = current({ amount: "1,300", purpose: "Deposit, paid by check" });
    const saw = await seenOf(id);
    await tick();
    await removePayment(casey, id);
    await expect(editPayment(kale, id, { ...now, purpose: "Changed" }, saw)).rejects.toThrow(
      "Casey removed this payment while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await restorePayment(casey, id);
    const GONE = "That payment could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editPayment(kale, NO_SUCH_ID, now, saw)).rejects.toThrow(GONE);
    await expect(editPayment(kale, "not-an-id", now, saw)).rejects.toThrow(GONE);
    await expect(editPayment(kale, id, { ...now, purpose: "Changed" }, "yesterday")).rejects.toThrow(FORM_UNREADABLE);
    await expect(editPayment(kale, id, { ...now, amount: "" }, await seenOf(id))).rejects.toThrow('Fill in "Amount" before saving.');
    await expect(editPayment(kale, id, { ...now, amount: "0" }, await seenOf(id))).rejects.toThrow("A payment has to be for more than $0.00.");
    await expect(editPayment(karen, id, now, await seenOf(id))).rejects.toThrow(DENIED);
    expect((await view(id)).purpose).toBe("Deposit, paid by check");
  });
});

describe("a change to a payment that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, not in the sums, and the person is told", async () => {
    const { id } = await addPayment(kale, form({ paidOn: "2032-02-02", amount: "100", purpose: "Not changed by the database" }));
    const removed = await addPayment(kale, form({ paidOn: "2032-02-02", amount: "7", purpose: "Stays removed" }));
    await removePayment(kale, removed.id);
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to a payment is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on payments for each row execute function skip_for_this_test()`));
    try {
      await expect(editPayment(kale, id, form({ paidOn: "2032-02-02", amount: "200", purpose: "Not changed by the database" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(removePayment(kale, id)).rejects.toThrow(DENIED);
      await expect(restorePayment(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on payments`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ amount: "$100.00", removedAt: null });
    expect(await sums({ from: "2032-02-02", to: "2032-02-02" })).toEqual(["$100.00", "$0.00", "$0.00", "$100.00", 1]);
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["payment.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["payment.added", "payment.removed"]);
    // With the stand-in gone, the same changes go through.
    expect(await editPayment(kale, id, form({ paidOn: "2032-02-02", amount: "200", purpose: "Not changed by the database" }), await seenOf(id))).toEqual({ changed: true });
    await removePayment(kale, id);
  });
});

describe("removing a payment", () => {
  it("hides it from every list and every sum without deleting anything, and restoring brings it back", async () => {
    const { id } = await addPayment(kale, form({ paidOn: "2026-12-20", amount: "42", method: "other", purpose: "Gift cards", businessTag: "coffee_shop" }));
    expect((await shown())[0]).toBe("2026-12-20 $42.00 Northside Electric");
    await removePayment(casey, id);
    expect(await shown()).not.toContain("2026-12-20 $42.00 Northside Electric");
    expect(await sums({ from: "2026-12-20", to: "2026-12-20" })).toEqual(["$0.00", "$0.00", "$0.00", "$0.00", 0]);
    expect((await asSystem((db) => listPaymentsOfVendor(db, electric))).rows.map((payment) => payment.purpose)).not.toContain("Gift cards");
    const removed = await row(id);
    expect(removed).toMatchObject({ purpose: "Gift cards", removedBy: casey.id, updatedBy: casey.id });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ purpose: "Gift cards", removedByName: "Casey", amount: "$42.00" });
    // The most recently removed comes first.
    expect((await asSystem((db) => listRemovedPayments(db))).map((payment) => payment.purpose).slice(0, 1)).toEqual(["Gift cards"]);
    expect(await asSystem((db) => listRemovedPayments(db, 1))).toHaveLength(1);
    expect((await asSystem((db) => listRemovedPayments(db))).map((payment) => payment.purpose)).toEqual(expect.arrayContaining(["Checked twice", "Last word"]));
    await removePayment(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restorePayment(kale, id);
    await restorePayment(kale, id);
    expect(await view(id)).toMatchObject({ purpose: "Gift cards", removedAt: null, removedByName: null });
    expect(await sums({ from: "2026-12-20", to: "2026-12-20" })).toEqual(["$0.00", "$42.00", "$0.00", "$42.00", 1]);
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["payment.added", "Added the payment of $42.00 to Northside Electric", kale.id],
      ["payment.removed", "Removed the payment of $42.00 to Northside Electric", casey.id],
      ["payment.restored", "Restored the payment of $42.00 to Northside Electric", kale.id],
    ]);
    // A payment to a typed name is named by that name.
    const typed = (await asSystem((db) => db.select().from(payments).where(eq(payments.paidTo, "County permit office"))))[0].id;
    await removePayment(kale, typed);
    await restorePayment(kale, typed);
    expect((await logOf(typed)).map((entry) => entry.summary).slice(-2)).toEqual([
      "Removed the payment of $85.50 to County permit office",
      "Restored the payment of $85.50 to County permit office",
    ]);
  });

  it("is for Owners only, and a record that is not there cannot be removed, restored or read", async () => {
    const id = (await asSystem((db) => db.select().from(payments).where(eq(payments.purpose, "Gift cards"))))[0].id;
    await expect(removePayment(karen, id)).rejects.toThrow(DENIED);
    await expect(restorePayment(karen, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removePayment(kale, bad)).rejects.toThrow("That payment could not be found. Reload the page and try again.");
      await expect(restorePayment(kale, bad)).rejects.toThrow("That payment could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadPayment(db, bad))).toBeNull();
    }
  });
});

describe("Add payment pressed twice", () => {
  /** How many payments there are, the sum of all of them, and how many lines the log has about adding one. */
  const state = async () => [
    (await asSystem((db) => db.select().from(payments))).length,
    (await asSystem((db) => paymentTotals(db))).cents.all,
    (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "payment.added")))).length,
  ];

  it("the page's key is a fresh id each time it is drawn", () => {
    const keys = [newPaymentKey(), newPaymentKey()];
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("with the same key is one payment: the second press is answered with the first one's id, and nothing is counted or logged twice", async () => {
    const addKey = newPaymentKey();
    const before = await state();
    const first = await addPayment(kale, form({ amount: "310", purpose: "Sent twice", addKey }));
    expect(first.id).toBe(addKey);
    const after = await state();
    expect(after).toEqual([Number(before[0]) + 1, String(BigInt(before[1] as string) + BigInt(31000)), Number(before[2]) + 1]);
    // The answer was lost on the way; the person presses again, with the form as it was.
    expect(await addPayment(kale, form({ amount: "310", purpose: "Sent twice", addKey }))).toEqual(first);
    // (However the key is written.)
    expect(await addPayment(kale, form({ amount: "310", purpose: "Sent twice", addKey: addKey.toUpperCase() }))).toEqual(first);
    expect(await state()).toEqual(after);
    expect((await logOf(first.id)).map((entry) => entry.action)).toEqual(["payment.added"]);
    // Whatever has happened to it since: changed, or removed.
    await editPayment(kale, first.id, form({ amount: "320", purpose: "Sent twice" }), await seenOf(first.id));
    expect(await addPayment(kale, form({ amount: "310", purpose: "Sent twice", addKey }))).toEqual(first);
    expect((await view(first.id)).amount).toBe("$320.00");
    await removePayment(kale, first.id);
    expect(await addPayment(kale, form({ amount: "310", purpose: "Sent twice", addKey }))).toEqual(first);
    // Also when the form as it was could no longer be saved afresh (it names a quote that has been removed since).
    const paid = await addPayment(kale, form({ amount: "15", quoteId: wiring, addKey: newPaymentKey() }));
    await removeQuote(kale, wiring);
    try {
      await expect(addPayment(kale, form({ amount: "15", quoteId: wiring }))).rejects.toThrow("has been removed, so it can't be chosen");
      expect(await addPayment(kale, form({ amount: "15", quoteId: wiring, addKey: paid.id }))).toEqual(paid);
    } finally {
      await restoreQuote(kale, wiring);
    }
    await removePayment(kale, paid.id);
    expect((await view(first.id)).removedAt).not.toBeNull();
    expect((await asSystem((db) => db.select().from(payments))).length).toBe(Number(after[0]) + 1);
  });

  it("with New vendor chosen, the second press adds no second vendor either", async () => {
    const addKey = newPaymentKey();
    const first = await addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "Twice Pressed Supply", amount: "12", addKey }));
    const second = await addPayment(kale, form({ vendorId: NEW_VENDOR, newVendor: "Twice Pressed Supply", amount: "12", addKey }));
    expect(second).toEqual(first);
    expect(first.vendorId).not.toBeNull();
    expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Twice Pressed Supply")))).toHaveLength(1);
  });

  it("a new page has a new key, so the same payment typed in again on purpose is a second payment; so is one sent with no key", async () => {
    const before = await state();
    const first = await addPayment(kale, form({ amount: "45", purpose: "Monthly", addKey: newPaymentKey() }));
    const second = await addPayment(kale, form({ amount: "45", purpose: "Monthly", addKey: newPaymentKey() }));
    const third = await addPayment(kale, form({ amount: "45", purpose: "Monthly" }));
    const fourth = await addPayment(kale, form({ amount: "45", purpose: "Monthly", addKey: "" }));
    expect(new Set([first.id, second.id, third.id, fourth.id]).size).toBe(4);
    expect((await state())[0]).toBe(Number(before[0]) + 4);
  });

  it("a key that cannot be read, or that is another person's payment, saves nothing", async () => {
    const before = await state();
    for (const addKey of ["not-a-key", 7, { id: newPaymentKey() }, `${newPaymentKey()} `]) {
      await expect(addPayment(kale, form({ addKey })), String(addKey)).rejects.toThrow(FORM_UNREADABLE);
    }
    // Casey sends the key of a payment Kale added: she is not handed his payment, and none is added.
    const addKey = newPaymentKey();
    const mine = await addPayment(kale, form({ amount: "5", addKey }));
    await expect(addPayment(casey, form({ amount: "5", addKey }))).rejects.toThrow(DENIED);
    await expect(addPayment(casey, form({ amount: "5", vendorId: NEW_VENDOR, newVendor: "Borrowed Key Supply", addKey }))).rejects.toThrow(DENIED);
    expect((await row(mine.id)).createdBy).toBe(kale.id);
    expect(await vendorNames()).not.toContain("Borrowed Key Supply");
    expect((await state())[0]).toBe(Number(before[0]) + 1);
    // An Advisor is told so before the key is looked at.
    await expect(addPayment(karen, form({ addKey }))).rejects.toThrow(DENIED);
    await expect(addPayment(karen, form({ addKey: "not-a-key" }))).rejects.toThrow(DENIED);
  });
});
