import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, quotes, sections, vendors } from "@/db/schema";
import type { Actor } from "@/lib/permissions";
import {
  QUOTE_COMPARE_ORDER,
  QUOTE_HINTS,
  QUOTE_LABELS,
  QUOTE_LIST_ORDER,
  QUOTE_ORDERS,
  QUOTE_ORDER_LABELS,
  QUOTE_STATUSES,
  QUOTE_STATUS_LABELS,
  type QuoteInput,
  addQuote,
  compareQuotes,
  compareWords,
  editQuote,
  isQuoteOrder,
  listProjectNames,
  listQuoteChoices,
  listQuotes,
  listQuotesOfVendor,
  listRemovedQuotes,
  loadQuote,
  projectKey,
  quoteCompareOrderPath,
  quoteComparePath,
  quoteDateWords,
  quoteLabel,
  quoteLabelFor,
  quoteListWords,
  removeQuote,
  restoreQuote,
  setQuoteStatus,
} from "@/lib/quotes";
import { FORM_UNREADABLE, statusSetLine } from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import { changeUserRole } from "@/lib/users";
import { NEW_VENDOR, addVendor, listVendorChoices, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Quotes. The vendors, projects and amounts are made up.
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const view = async (id: string) => (await asSystem((db) => loadQuote(db, id)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(quotes).where(eq(quotes.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
/** The list as `project / vendor`, with the filters given. */
const shown = async (...args: Parameters<typeof listQuotes> extends [unknown, ...infer Rest] ? Rest : never) =>
  (await asSystem((db) => listQuotes(db, ...args))).rows.map((quote) => `${quote.project} / ${quote.vendor.label}`);
const vendorNames = async () => (await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label);
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A time in the past, a number of minutes after noon on November 2, 2026 (so that "newest first" is known). */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signs: string;
let electric: string;
let signage: string;
let construction: string;
let offices: string;
/** A section's number and name as they are right now ("5.2 Signage"). A section that is restored comes back last in its group. */
const numbered = async (id: string) => {
  const node = flattenTree(await asSystem((db) => loadTree(db))).find((section) => section.id === id)!;
  return `${node.number} ${node.title}`;
};

/** What the quote form sends, with `fields` filled in. */
const form = (fields: Partial<QuoteInput> & { now?: Date } = {}): QuoteInput & { now?: Date } => ({
  project: "Parking lot striping",
  vendorId: signs,
  newVendor: "",
  amount: "",
  receivedOn: "",
  validUntil: "",
  workDate: "",
  businessTag: "garden_center",
  sectionId: "",
  notes: null,
  ...fields,
});

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const blank = { phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
  signs = (await addVendor(kale, { ...blank, name: "", company: "Prairie Sign Works" })).id;
  electric = (await addVendor(kale, { ...blank, name: "Ann", company: "Northside Electric" })).id;
  const tree = flattenTree(await asSystem((db) => loadTree(db)));
  signage = tree.find((node) => node.title === "Signage")!.id;
  construction = tree.find((node) => node.title === "Construction")!.id;
  offices = tree.find((node) => node.title === "Offices and Finishing")!.id;
});

describe("adding a quote", () => {
  it("keeps the project, the vendor, the amount, the three dates, the business, the section and the notes, and starts as Requested", async () => {
    const before = (await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0];
    const { id, vendorId } = await addQuote(
      kale,
      form({
        project: "  Parking  lot striping ",
        amount: " $4,200.5 ",
        receivedOn: "2026-11-03",
        validUntil: "2026-12-15",
        workDate: "2027-04-12",
        businessTag: "both",
        sectionId: signage,
        notes: doc("  Two coats.  Includes arrows. "),
        now: at(0),
      }),
    );
    expect(vendorId).toBe(signs);
    expect(await view(id)).toMatchObject({
      id,
      project: "Parking lot striping",
      vendor: { id: signs, label: "Prairie Sign Works", removed: false },
      // An amount is a value: shown one way, whatever way it was typed.
      amount: "$4,200.50",
      amountCents: "420050",
      receivedOn: "2026-11-03",
      validUntil: "2026-12-15",
      workDate: "2027-04-12",
      status: "requested",
      statusByName: "Kale",
      businessTag: "both",
      section: { id: signage, label: "5.2 Signage", archived: false },
      notes: doc("  Two coats.  Includes arrows. "),
      sameProject: 1,
      removedAt: null,
      removedByName: null,
    });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id, notesText: "Two coats.  Includes arrows.", amountCents: BigInt(420050) });
    // Who set the status and when start as who added it and when.
    expect(stored.statusAt).toEqual(stored.createdAt);
    expect(stored.createdAt).toEqual(at(0));
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["quote.added", "quote", 'Added the quote "Parking lot striping" (Prairie Sign Works)', kale.id],
    ]);
    // The amount travels as the text of its cents, never as a number that could lose a cent.
    expect((await logOf(id))[0].data).toEqual({ vendorId: signs, amountCents: "420050", status: "requested", businessTag: "both", sectionId: signage });
    // Linking a quote to a section is not a change to the section.
    expect((await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0]).toEqual(before);
  });

  it("the amount, the dates, the section and the notes can all be left empty; an amount of zero is an amount", async () => {
    const { id } = await addQuote(casey, form({ project: "Greenhouse fan repair", vendorId: electric, businessTag: "garden_center", now: at(1) }));
    expect(await view(id)).toMatchObject({ amount: null, amountCents: null, receivedOn: null, validUntil: null, workDate: null, section: null, notes: null, status: "requested" });
    expect((await logOf(id))[0].data).toMatchObject({ amountCents: null, sectionId: null });
    const free = await addQuote(casey, form({ project: "Sample banner", amount: "0", businessTag: "coffee_shop", now: at(2) }));
    expect(await view(free.id)).toMatchObject({ amount: "$0.00", amountCents: "0" });
  });

  it("can be recorded as already Received, Approved or Declined", async () => {
    const { id } = await addQuote(casey, form({ vendorId: electric, amount: "3,950", status: "received", receivedOn: "2026-11-05", now: at(3) }));
    expect(await view(id)).toMatchObject({ status: "received", statusByName: "Casey", amount: "$3,950.00", sameProject: 2 });
    expect((await logOf(id))[0].summary).toBe('Added the quote "Parking lot striping" (Ann, Northside Electric), already Received');
  });

  it("with New vendor chosen, the vendor is added in the same step, with its own line in the activity log", async () => {
    const { id, vendorId } = await addQuote(kale, form({ project: "Coffee bar counter", vendorId: NEW_VENDOR, newVendor: "  Dakota   Millwork ", amount: "8800", businessTag: "coffee_shop", now: at(4) }));
    expect(await asSystem((db) => loadVendor(db, vendorId))).toMatchObject({ label: "Dakota Millwork", name: null, company: "Dakota Millwork" });
    expect((await view(id)).vendor).toEqual({ id: vendorId, label: "Dakota Millwork", removed: false });
    expect((await logOf(vendorId)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["vendor.added", 'Added the vendor "Dakota Millwork"', kale.id],
    ]);
    expect((await logOf(id))[0].summary).toBe('Added the quote "Coffee bar counter" (Dakota Millwork)');
  });

  it("the new vendor and the quote are saved together or not at all", async () => {
    // A stand-in for anything that can stop the quote from being saved after the vendor was.
    await asSystem((db) => db.execute(sql`alter table quotes add constraint only_for_this_test check (project <> 'Cannot be saved')`));
    try {
      await expect(addQuote(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", project: "Cannot be saved" }))).rejects.toThrow();
    } finally {
      await asSystem((db) => db.execute(sql`alter table quotes drop constraint only_for_this_test`));
    }
    expect(await vendorNames()).not.toContain("Half Saved Supply");
    expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Half Saved Supply")))).toEqual([]);
    expect(await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.summary, 'Added the vendor "Half Saved Supply"')))).toEqual([]);
    // A form that is refused before anything is saved leaves no vendor behind either.
    await expect(addQuote(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", sectionId: NO_SUCH_ID }))).rejects.toThrow("That section can no longer be chosen");
    expect(await vendorNames()).not.toContain("Half Saved Supply");
  });

  it("refuses a form that is not filled in or cannot be read, naming the field as it is labelled", async () => {
    await expect(addQuote(kale, form({ project: "   " }))).rejects.toThrow('Fill in "Project" before saving.');
    await expect(addQuote(kale, form({ project: "x".repeat(161) }))).rejects.toThrow('"Project" can be up to 160 characters. This is 161.');
    await expect(addQuote(kale, form({ vendorId: "" }))).rejects.toThrow('Choose a vendor, or choose "New vendor" and type its name.');
    await expect(addQuote(kale, form({ vendorId: NEW_VENDOR, newVendor: "" }))).rejects.toThrow('Fill in "Company or name" before saving.');
    await expect(addQuote(kale, form({ vendorId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addQuote(kale, form({ amount: "about 4000" }))).rejects.toThrow("That amount could not be read. Type it in dollars and cents, like 4200 or $4,200.50.");
    await expect(addQuote(kale, form({ amount: "4200.555" }))).rejects.toThrow("An amount has at most two digits after the point, like 4200.50.");
    await expect(addQuote(kale, form({ amount: "-50" }))).rejects.toThrow("An amount can't be below zero. Type it without a minus sign.");
    await expect(addQuote(kale, form({ amount: "1000000000" }))).rejects.toThrow("That amount is too large. The most that can be entered is $999,999,999.99.");
    await expect(addQuote(kale, form({ amount: 4200 }))).rejects.toThrow("That amount could not be read.");
    await expect(addQuote(kale, form({ receivedOn: "last week" }))).rejects.toThrow('"Date received" is not a date the app can read.');
    await expect(addQuote(kale, form({ validUntil: "2026-02-30" }))).rejects.toThrow('"Valid until" is not a date the app can read.');
    await expect(addQuote(kale, form({ workDate: "spring" }))).rejects.toThrow('"Work date" is not a date the app can read.');
    await expect(addQuote(kale, form({ status: "accepted" }))).rejects.toThrow("Choose Requested, Received, Approved or Declined.");
    // The business is required on a quote.
    await expect(addQuote(kale, form({ businessTag: "" }))).rejects.toThrow("Choose a business: Garden Center, Coffee Shop or Both.");
    await expect(addQuote(kale, form({ businessTag: null }))).rejects.toThrow("Choose a business: Garden Center, Coffee Shop or Both.");
    await expect(addQuote(kale, form({ businessTag: "bakery" }))).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(addQuote(kale, form({ sectionId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addQuote(kale, form({ sectionId: 12 }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addQuote(kale, form({ notes: 5 }))).rejects.toThrow("That text could not be read. Please try again.");
    await expect(addQuote(kale, null as unknown as QuoteInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(QUOTE_LABELS)).toEqual(["Project", "Vendor", "Amount", "Date received", "Valid until", "Work date", "Status", "Business", "Linked section", "Notes"]);
    expect(QUOTE_STATUSES.map((status) => QUOTE_STATUS_LABELS[status])).toEqual(["Requested", "Received", "Approved", "Declined"]);
    expect(QUOTE_HINTS.workDate).toBe("When the work or delivery is planned");
  });

  it("refuses a vendor that is not there or has been removed, and a section that is not among the sections in use", async () => {
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const gone = await addVendor(kale, { ...blank, company: "Closed Down Paving" });
    await removeVendor(kale, gone.id);
    await expect(addQuote(kale, form({ vendorId: gone.id }))).rejects.toThrow("Closed Down Paving has been removed, so it can't be chosen. Choose another vendor.");
    await expect(addQuote(kale, form({ vendorId: NO_SUCH_ID }))).rejects.toThrow("That vendor could not be found. Choose another vendor.");
    const NOT_ON_OFFER = 'That section can no longer be chosen (it may have been archived). Choose another section, or "No section".';
    await expect(addQuote(kale, form({ sectionId: NO_SUCH_ID }))).rejects.toThrow(NOT_ON_OFFER);
    await archiveSection(kale, offices);
    try {
      await expect(addQuote(kale, form({ sectionId: offices }))).rejects.toThrow(NOT_ON_OFFER);
    } finally {
      await restoreSection(kale, offices);
    }
    const { id } = await addQuote(kale, form({ project: "Loading dock door", sectionId: offices, amount: "2100", now: at(5) }));
    expect((await view(id)).section).toEqual({ id: offices, label: "5.3 Offices and Finishing", archived: false });
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(quotes))).length;
    await expect(addQuote(karen, form())).rejects.toThrow(DENIED);
    await expect(addQuote(karen, form({ vendorId: NEW_VENDOR, newVendor: "Sneaky Supplies" }))).rejects.toThrow(DENIED);
    expect((await asSystem((db) => db.select().from(quotes))).length).toBe(before);
    expect(await vendorNames()).not.toContain("Sneaky Supplies");
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    // Someone the database would let through (an Owner there), whose sign-in does not carry the
    // permission: the rules refuse on their own, so neither check is hidden behind the other.
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addQuote(kale, form({ project: "Checked twice", now: at(6) }));
    await expect(addQuote(withoutIt, form({ project: "Sneaky quote" }))).rejects.toThrow(DENIED);
    await expect(editQuote(withoutIt, id, form({ project: "Sneaky quote" }), await seenOf(id))).rejects.toThrow(DENIED);
    await expect(setQuoteStatus(withoutIt, id, "approved")).rejects.toThrow(DENIED);
    await expect(removeQuote(withoutIt, id)).rejects.toThrow(DENIED);
    expect(await view(id)).toMatchObject({ project: "Checked twice", status: "requested", removedAt: null });
    await removeQuote(kale, id);
    await expect(restoreQuote(withoutIt, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await asSystem((db) => db.select().from(quotes).where(eq(quotes.project, "Sneaky quote")))).toEqual([]);
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const { id } = await addQuote(kale, form({ project: "Last word", now: at(7) }));
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(addQuote(casey, form({ project: "Sneaky quote" }))).rejects.toThrow(DENIED);
      await expect(addQuote(casey, form({ project: "Sneaky quote", vendorId: NEW_VENDOR, newVendor: "Sneaky Supplies" }))).rejects.toThrow(DENIED);
      await expect(editQuote(casey, id, form({ project: "Sneaky quote" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setQuoteStatus(casey, id, "approved")).rejects.toThrow(DENIED);
      await expect(removeQuote(casey, id)).rejects.toThrow(DENIED);
      await removeQuote(kale, id);
      await expect(restoreQuote(casey, id)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ project: "Last word", status: "requested", removedByName: "Kale" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["quote.added", kale.id],
      ["quote.removed", kale.id],
    ]);
    expect(await vendorNames()).not.toContain("Sneaky Supplies");
  });
});

describe("the list of quotes", () => {
  // So far, oldest first: Parking lot striping / Prairie Sign Works (both), Greenhouse fan repair /
  // Northside Electric (garden center), Sample banner / Prairie Sign Works (coffee shop), Parking lot
  // striping / Northside Electric (garden center, received), Coffee bar counter / Dakota Millwork
  // (coffee shop), Loading dock door / Prairie Sign Works (garden center). Two more were removed.

  it("shows the newest date received first, a quote with no date received at the day it was added, and leaves out what was removed", async () => {
    // Two have a date received (November 5 and November 3); the other four were added on November 2.
    const inDateOrder = [
      "Parking lot striping / Ann, Northside Electric",
      "Parking lot striping / Prairie Sign Works",
      "Loading dock door / Prairie Sign Works",
      "Coffee bar counter / Dakota Millwork",
      "Sample banner / Prairie Sign Works",
      "Greenhouse fan repair / Ann, Northside Electric",
    ];
    expect(await shown()).toEqual(inDateOrder);
    expect(await shown({ order: "date" })).toEqual(inDateOrder);
    expect(await shown({ order: null })).toEqual(inDateOrder);
    expect((await asSystem((db) => listQuotes(db))).more).toBe(false);
    // Each quote says the day it was added, and the line of its row says which day it stands at.
    const rows = (await asSystem((db) => listQuotes(db))).rows;
    expect(rows.map((quote) => [quote.receivedOn, quote.addedOn])).toEqual([
      ["2026-11-05", "2026-11-02"],
      ["2026-11-03", "2026-11-02"],
      [null, "2026-11-02"],
      [null, "2026-11-02"],
      [null, "2026-11-02"],
      [null, "2026-11-02"],
    ]);
    expect(quoteDateWords(rows[0], "2026-11-30")).toBe("Date received Nov 5");
    expect(quoteDateWords(rows[2], "2026-11-30")).toBe("No date received, added Nov 2");
    expect(quoteDateWords(rows[0], "2027-01-04")).toBe("Date received Nov 5, 2026");
  });

  it("can be ordered by price instead: the lowest amount first, quotes with no amount yet last", async () => {
    const byPrice = (await asSystem((db) => listQuotes(db, { order: "price" }))).rows.map((quote) => [quote.project, quote.vendor.label, quote.amount]);
    const amounts = byPrice.map(([, , amount]) => amount);
    // Every amount there is comes before every quote without one, and the amounts never go down.
    const cents = amounts.filter((amount): amount is string => amount !== null).map((amount) => Number(amount.replace(/[$,]/g, "")));
    expect(cents.length).toBeGreaterThan(1);
    expect(cents).toEqual([...cents].sort((a, b) => a - b));
    expect(amounts.slice(cents.length).every((amount) => amount === null)).toBe(true);
    expect(amounts.slice(0, cents.length)).not.toContain(null);
    // (An amount of zero is an amount, and the lowest there can be.)
    expect(byPrice[0]).toEqual(["Sample banner", "Prairie Sign Works", "$0.00"]);
    // The same six quotes as by date, and the filters narrow them the same way.
    expect([...(await shown({ order: "price" }))].sort()).toEqual([...(await shown())].sort());
    expect(await shown({ order: "price", status: "received" })).toEqual(["Parking lot striping / Ann, Northside Electric"]);
    // Quotes with the same amount, or with none, stand in date order among themselves.
    const without = (await asSystem((db) => listQuotes(db, { order: "price" }))).rows.filter((quote) => quote.amount === null).map((quote) => quote.project);
    const dated = (await asSystem((db) => listQuotes(db))).rows.filter((quote) => quote.amount === null).map((quote) => quote.project);
    expect(without).toEqual(dated);
  });

  it("says in words which order it is in, and reads the order from the address", () => {
    expect(QUOTE_ORDERS).toEqual(["date", "price"]);
    expect(QUOTE_ORDER_LABELS).toEqual({ date: "Date", price: "Price" });
    expect(QUOTE_LIST_ORDER).toBe("date");
    expect(QUOTE_COMPARE_ORDER).toBe("price");
    expect(isQuoteOrder("date")).toBe(true);
    expect(isQuoteOrder("price")).toBe(true);
    for (const other of ["", "Price", "amount", undefined, null, 1, ["price"]]) expect(isQuoteOrder(other)).toBe(false);
    expect(quoteListWords("date")).toBe("Newest date received first. Where a project has more than one quote, Compare shows them side by side.");
    expect(quoteListWords("price")).toBe(
      "Lowest amount first; quotes with no amount yet are last. Where a project has more than one quote, Compare shows them side by side.",
    );
    expect(compareWords(3, "price")).toBe("3 quotes for this project, side by side, lowest amount first.");
    expect(compareWords(2, "date")).toBe("2 quotes for this project, side by side, newest date received first.");
    expect(quoteCompareOrderPath("Parking lot striping", "price")).toBe("/quotes/compare?project=Parking%20lot%20striping");
    expect(quoteCompareOrderPath("Parking lot striping", "date")).toBe("/quotes/compare?project=Parking%20lot%20striping&order=date");
  });

  it("can be narrowed to a business (a quote tagged Both shows under either) and to a status", async () => {
    expect(await shown({ business: "coffee_shop" })).toEqual([
      "Parking lot striping / Prairie Sign Works",
      "Coffee bar counter / Dakota Millwork",
      "Sample banner / Prairie Sign Works",
    ]);
    expect(await shown({ business: "garden_center" })).toEqual([
      "Parking lot striping / Ann, Northside Electric",
      "Parking lot striping / Prairie Sign Works",
      "Loading dock door / Prairie Sign Works",
      "Greenhouse fan repair / Ann, Northside Electric",
    ]);
    expect(await shown({ business: "both" })).toEqual(["Parking lot striping / Prairie Sign Works"]);
    expect(await shown({ status: "received" })).toEqual(["Parking lot striping / Ann, Northside Electric"]);
    expect(await shown({ status: "declined" })).toEqual([]);
    expect(await shown({ business: "garden_center", status: "requested" })).toEqual([
      "Parking lot striping / Prairie Sign Works",
      "Loading dock door / Prairie Sign Works",
      "Greenhouse fan repair / Ann, Northside Electric",
    ]);
    expect(await shown({ business: null, status: null })).toHaveLength(6);
  });

  it("stops at a number of rows and says there are more", async () => {
    const first = await asSystem((db) => listQuotes(db, {}, 2));
    expect(first.rows.map((quote) => `${quote.project} / ${quote.vendor.label}`)).toEqual(["Parking lot striping / Ann, Northside Electric", "Parking lot striping / Prairie Sign Works"]);
    expect(await asSystem((db) => listQuotes(db, { order: "price" }, 1))).toMatchObject({ more: true, rows: [{ amount: "$0.00" }] });
    expect(first.more).toBe(true);
    expect((await asSystem((db) => listQuotes(db, {}, 6))).more).toBe(false);
    expect((await asSystem((db) => listQuotes(db, { business: "coffee_shop" }, 2))).more).toBe(true);
  });

  it("an Advisor reads everything, amounts included", async () => {
    const seen = await asUser(karen.id, (tx) => listQuotes(tx));
    expect(seen.rows).toHaveLength(6);
    expect(seen.rows.find((quote) => quote.project === "Coffee bar counter")).toMatchObject({ amount: "$8,800.00", vendor: { label: "Dakota Millwork" } });
  });

  it("a vendor's quotes can be read on their own, newest first, whatever their status", async () => {
    const ofSigns = await asSystem((db) => listQuotesOfVendor(db, signs));
    expect(ofSigns.rows.map((quote) => quote.project)).toEqual(["Loading dock door", "Sample banner", "Parking lot striping"]);
    expect(ofSigns.more).toBe(false);
    expect(await asSystem((db) => listQuotesOfVendor(db, signs, 2))).toMatchObject({ more: true, rows: [{ project: "Loading dock door" }, { project: "Sample banner" }] });
    expect((await asSystem((db) => listQuotesOfVendor(db, electric))).rows.map((quote) => [quote.project, quote.status])).toEqual([
      ["Parking lot striping", "received"],
      ["Greenhouse fan repair", "requested"],
    ]);
    expect(await asSystem((db) => listQuotesOfVendor(db, "not-an-id"))).toEqual({ rows: [], more: false });
    expect(await asSystem((db) => listQuotesOfVendor(db, NO_SUCH_ID))).toEqual({ rows: [], more: false });
  });
});

describe("quotes for the same project", () => {
  let shouting: string;

  it("are the ones with the same project text, capitals ignored", async () => {
    expect(projectKey("Parking Lot STRIPING")).toBe(projectKey("parking lot striping"));
    expect(projectKey("Parking lot striping")).not.toBe(projectKey("Parking lot stripes"));
    shouting = (await addQuote(kale, form({ project: "PARKING LOT striping", vendorId: NEW_VENDOR, newVendor: "Valley Line Painting", amount: "3600", businessTag: "garden_center", now: at(10) }))).id;
    const { rows } = await asSystem((db) => listQuotes(db));
    // Each of the three says how many there are, itself included; the list offers "Compare (3)" from that.
    expect(rows.filter((quote) => quote.sameProject === 3).map((quote) => quote.vendor.label)).toEqual(["Ann, Northside Electric", "Prairie Sign Works", "Valley Line Painting"]);
    expect(rows.filter((quote) => quote.sameProject === 1).map((quote) => quote.project)).toEqual(["Loading dock door", "Coffee bar counter", "Sample banner", "Greenhouse fan repair"]);
    // The count does not shrink with the filters: it is over every quote that is not removed.
    expect((await asSystem((db) => listQuotes(db, { status: "received" }))).rows.map((quote) => quote.sameProject)).toEqual([3]);
    expect((await view(shouting)).sameProject).toBe(3);
    expect(quoteComparePath("Parking lot striping & arrows")).toBe("/quotes/compare?project=Parking%20lot%20striping%20%26%20arrows");
  });

  it("are handed over together, the lowest amount first, under the name the first one gave the project", async () => {
    const compared = await asSystem((db) => compareQuotes(db, "parking LOT striping"));
    // (The first quote added spelled it so; it is not the cheapest, and so not the first column.)
    expect(compared.project).toBe("Parking lot striping");
    expect(compared.more).toBe(false);
    expect(compared.order).toBe("price");
    expect(compared.quotes.map((quote) => [quote.vendor.label, quote.amount, quote.receivedOn, quote.validUntil, quote.workDate, quote.status])).toEqual([
      ["Valley Line Painting", "$3,600.00", null, null, null, "requested"],
      ["Ann, Northside Electric", "$3,950.00", "2026-11-05", null, null, "received"],
      ["Prairie Sign Works", "$4,200.50", "2026-11-03", "2026-12-15", "2027-04-12", "requested"],
    ]);
    for (const usual of [{}, { order: null }, { order: "price" as const }]) {
      expect((await asSystem((db) => compareQuotes(db, "Parking lot striping", usual))).quotes.map((quote) => quote.amount)).toEqual(["$3,600.00", "$3,950.00", "$4,200.50"]);
    }
    // Asked for by date: the newest date received first, and the one with no date received at the day it was added.
    const byDate = await asSystem((db) => compareQuotes(db, "Parking lot striping", { order: "date" }));
    expect(byDate).toMatchObject({ project: "Parking lot striping", order: "date", more: false });
    expect(byDate.quotes.map((quote) => quote.vendor.label)).toEqual(["Ann, Northside Electric", "Prairie Sign Works", "Valley Line Painting"]);
    // The long parts come with each quote too.
    expect(compared.quotes[2]).toMatchObject({ notes: doc("  Two coats.  Includes arrows. "), businessTag: "both", section: { label: "5.2 Signage" } });
    // Spaces around and between the words in the address do not matter.
    expect((await asSystem((db) => compareQuotes(db, "  Parking   lot striping "))).quotes).toHaveLength(3);
    expect((await asUser(karen.id, (tx) => compareQuotes(tx, "Parking lot striping"))).quotes).toHaveLength(3);
    expect(await asSystem((db) => compareQuotes(db, "Parking lot striping", { limit: 2 }))).toMatchObject({
      project: "Parking lot striping",
      more: true,
      quotes: [{ vendor: { label: "Valley Line Painting" } }, { vendor: { label: "Ann, Northside Electric" } }],
    });
    expect((await asSystem((db) => compareQuotes(db, "Parking lot striping", { limit: 3 }))).more).toBe(false);
  });

  it("a project with one quote, with none, or an address that names no project", async () => {
    expect((await asSystem((db) => compareQuotes(db, "Coffee bar counter"))).quotes.map((quote) => quote.vendor.label)).toEqual(["Dakota Millwork"]);
    expect(await asSystem((db) => compareQuotes(db, "Parking lot"))).toEqual({ project: "Parking lot", quotes: [], order: "price", more: false });
    for (const nothing of ["", "   ", undefined, null, 7, ["Parking lot striping"], "x".repeat(500)]) {
      expect(await asSystem((db) => compareQuotes(db, nothing))).toEqual({ project: "", quotes: [], order: "price", more: false });
    }
    expect(await asSystem((db) => compareQuotes(db, "", { order: "date" }))).toEqual({ project: "", quotes: [], order: "date", more: false });
  });

  it("a removed quote is not compared and not counted, and is back when it is restored", async () => {
    await removeQuote(casey, shouting);
    expect((await asSystem((db) => compareQuotes(db, "Parking lot striping"))).quotes.map((quote) => quote.vendor.label)).toEqual(["Ann, Northside Electric", "Prairie Sign Works"]);
    expect((await asSystem((db) => listQuotes(db, { status: "received" }))).rows[0].sameProject).toBe(2);
    // The removed one's own page says how many are left to compare with.
    expect((await view(shouting)).sameProject).toBe(2);
    await restoreQuote(casey, shouting);
    expect((await asSystem((db) => compareQuotes(db, "Parking lot striping"))).quotes).toHaveLength(3);
  });

  it("the project names in use are offered once each, A to Z, as their first quote spelled them", async () => {
    expect(await asSystem((db) => listProjectNames(db))).toEqual([
      "Coffee bar counter",
      "Greenhouse fan repair",
      "Loading dock door",
      "Parking lot striping",
      "Sample banner",
    ]);
    // A name only a removed quote has is no longer offered ("Checked twice" and "Last word" were removed).
    const { id } = await addQuote(kale, form({ project: "awning", now: at(11) }));
    expect((await asSystem((db) => listProjectNames(db)))[0]).toBe("awning");
    await removeQuote(kale, id);
    expect(await asSystem((db) => listProjectNames(db))).not.toContain("awning");
    expect(await asUser(karen.id, (tx) => listProjectNames(tx))).toHaveLength(5);
  });

  it("the quotes a payment can be for are listed A to Z by project, then by vendor, each with its amount", async () => {
    const choices = await asSystem((db) => listQuoteChoices(db));
    expect(choices.map((choice) => choice.label)).toEqual([
      "Coffee bar counter (Dakota Millwork), $8,800.00",
      "Greenhouse fan repair (Ann, Northside Electric)",
      "Loading dock door (Prairie Sign Works), $2,100.00",
      "Parking lot striping (Ann, Northside Electric), $3,950.00",
      "Parking lot striping (Prairie Sign Works), $4,200.50",
      "PARKING LOT striping (Valley Line Painting), $3,600.00",
      "Sample banner (Prairie Sign Works), $0.00",
    ]);
    expect(choices[3]).toMatchObject({ vendorId: electric });
    expect(quoteLabel("Parking lot striping", { name: "Ann", company: "Northside Electric" })).toBe("Parking lot striping (Ann, Northside Electric)");
    expect(quoteLabelFor("Parking lot striping", { name: null, company: "Prairie Sign Works" }, new Date())).toBe("Parking lot striping (Prairie Sign Works) (removed)");
    expect(quoteLabelFor("Parking lot striping", { name: null, company: "Prairie Sign Works" }, null)).toBe("Parking lot striping (Prairie Sign Works)");
  });
});

describe("setting the status of a quote", () => {
  const idOf = async (project: string) => (await asSystem((db) => db.select().from(quotes).where(eq(quotes.project, project))))[0].id;

  it("records who set it and when, with a line of its own in the activity log that names the vendor", async () => {
    const id = await idOf("Coffee bar counter");
    const before = await row(id);
    await setQuoteStatus(casey, id, "received");
    const after = await row(id);
    expect(after).toMatchObject({ status: "received", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(after.statusAt!.getTime()).toBeGreaterThan(before.statusAt!.getTime());
    expect(Math.abs(after.statusAt!.getTime() - Date.now())).toBeLessThan(60_000);
    const now = await view(id);
    expect(now).toMatchObject({ status: "received", statusByName: "Casey" });
    // The quiet line on its page says who set the status it has now.
    expect(statusSetLine(now, now.history)).toMatch(/^Status set by Casey, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/);
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["quote.added", 'Added the quote "Coffee bar counter" (Dakota Millwork)', kale.id],
      ["quote.status_set", 'Set the quote "Coffee bar counter" (Dakota Millwork) to Received', casey.id],
    ]);
    expect((await logOf(id))[1].data).toEqual({ from: "requested", to: "received" });
  });

  it("a press that changes nothing is quietly accepted, and nothing is written", async () => {
    const id = await idOf("Coffee bar counter");
    const before = await row(id);
    await setQuoteStatus(kale, id, "received");
    expect(await row(id)).toEqual(before);
    expect(await logOf(id)).toHaveLength(2);
  });

  it("Approved is a plain word: any Owner sets it, on their own quote too, and can set it back", async () => {
    const id = await idOf("Coffee bar counter");
    // Kale added this quote, and Kale approves it. No second person is needed.
    await setQuoteStatus(kale, id, "approved");
    expect(await view(id)).toMatchObject({ status: "approved", statusByName: "Kale" });
    await setQuoteStatus(casey, id, "declined");
    await setQuoteStatus(casey, id, "requested");
    expect((await logOf(id)).map((entry) => entry.summary).slice(2)).toEqual([
      'Set the quote "Coffee bar counter" (Dakota Millwork) to Approved',
      'Set the quote "Coffee bar counter" (Dakota Millwork) to Declined',
      'Set the quote "Coffee bar counter" (Dakota Millwork) to Requested',
    ]);
    expect(await view(id)).toMatchObject({ status: "requested", statusByName: "Casey" });
  });

  it("is refused for a status that does not exist, a record that is not there or was removed, and anyone but an Owner", async () => {
    const id = await idOf("Sample banner");
    await expect(setQuoteStatus(kale, id, "accepted")).rejects.toThrow("Choose Requested, Received, Approved or Declined.");
    await expect(setQuoteStatus(kale, id, null)).rejects.toThrow("Choose Requested, Received, Approved or Declined.");
    await expect(setQuoteStatus(kale, NO_SUCH_ID, "received")).rejects.toThrow("That quote could not be found. Reload the page and try again.");
    await expect(setQuoteStatus(kale, "not-an-id", "received")).rejects.toThrow("That quote could not be found. Reload the page and try again.");
    await expect(setQuoteStatus(karen, id, "approved")).rejects.toThrow(DENIED);
    await removeQuote(kale, id);
    await expect(setQuoteStatus(kale, id, "received")).rejects.toThrow("That quote was removed. Restore it first.");
    await restoreQuote(kale, id);
    expect((await view(id)).status).toBe("requested");
  });
});

describe("changing a quote", () => {
  let id: string;
  const current = (fields: Partial<QuoteInput> = {}) =>
    form({
      project: "Parking lot striping",
      vendorId: signs,
      amount: "$4,200.50",
      receivedOn: "2026-11-03",
      validUntil: "2026-12-15",
      workDate: "2027-04-12",
      status: "requested",
      businessTag: "both",
      sectionId: signage,
      notes: doc("  Two coats.  Includes arrows. "),
      ...fields,
    });

  beforeAll(async () => {
    id = (await asSystem((db) => db.select().from(quotes).where(eq(quotes.project, "Parking lot striping")).orderBy(asc(quotes.createdAt))))[0].id;
  });

  it("saves what changed and says which fields in the activity log", async () => {
    expect(await editQuote(casey, id, current({ amount: "4,350", validUntil: "2026-12-31" }), await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ amount: "$4,350.00", amountCents: "435000", validUntil: "2026-12-31", status: "requested", statusByName: "Kale" });
    expect(await row(id)).toMatchObject({ createdBy: kale.id, updatedBy: casey.id, statusBy: kale.id });
    const last = (await logOf(id)).at(-1)!;
    expect(last).toMatchObject({ action: "quote.changed", userId: casey.id });
    expect(last.summary).toBe('Changed the quote "Parking lot striping" (Prairie Sign Works): amount, valid until');
    // What changed, from what to what; the amounts as the text of their cents.
    expect(last.data).toEqual({
      changes: {
        amountCents: { from: "420050", to: "435000" },
        validUntil: { from: "2026-12-15", to: "2026-12-31" },
      },
    });
  });

  it("every field can change, and each is named in the words of the form", async () => {
    const now = current({ amount: "4,350", validUntil: "2026-12-31" });
    await tick();
    await editQuote(kale, id, { ...now, project: "Parking lot striping and arrows", amount: "", receivedOn: "", workDate: "2027-05-03", businessTag: "garden_center", sectionId: construction }, await seenOf(id));
    expect(await view(id)).toMatchObject({
      project: "Parking lot striping and arrows",
      amount: null,
      receivedOn: null,
      workDate: "2027-05-03",
      businessTag: "garden_center",
      section: { id: construction, label: "5.1 Construction", archived: false },
      sameProject: 1,
    });
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe('Changed the quote "Parking lot striping and arrows" (Prairie Sign Works): project, amount, date received, work date, business, linked section');
    expect(last.data).toEqual({
      changes: {
        project: { from: "Parking lot striping", to: "Parking lot striping and arrows" },
        amountCents: { from: "435000", to: null },
        receivedOn: { from: "2026-11-03", to: null },
        workDate: { from: "2027-04-12", to: "2027-05-03" },
        businessTag: { from: "both", to: "garden_center" },
        sectionId: { from: signage, to: construction },
      },
    });
    // The section can be taken off again, and the project put back.
    await tick();
    await editQuote(kale, id, { ...now, receivedOn: "", workDate: "2027-05-03", sectionId: "" }, await seenOf(id));
    expect(await view(id)).toMatchObject({ project: "Parking lot striping", section: null, amount: "$4,350.00", sameProject: 3 });
    await tick();
    await editQuote(kale, id, now, await seenOf(id));
    expect(await view(id)).toMatchObject({ section: { id: signage }, workDate: "2027-04-12", receivedOn: "2026-11-03", businessTag: "both" });
  });

  it("a change of status from the form gets a line of its own, and the database stamps who set it", async () => {
    const now = current({ amount: "4,350", validUntil: "2026-12-31" });
    await tick();
    const lines = (await logOf(id)).length;
    await editQuote(casey, id, { ...now, status: "approved", notes: doc("Two coats, arrows included.") }, await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "approved", statusByName: "Casey", notes: doc("Two coats, arrows included.") });
    const added = (await logOf(id)).slice(lines);
    expect(added.map((entry) => [entry.action, entry.summary])).toEqual([
      ["quote.changed", 'Changed the quote "Parking lot striping" (Prairie Sign Works): notes'],
      ["quote.status_set", 'Set the quote "Parking lot striping" (Prairie Sign Works) to Approved'],
    ]);
    // The words of the notes never go into the log.
    expect(added[0].data).toEqual({ changes: { notes: { changed: true } } });
    expect(JSON.stringify(added)).not.toContain("arrows included");
    expect(added[1].data).toEqual({ from: "requested", to: "approved" });
    // Only the status: one line, the status line.
    await tick();
    await editQuote(kale, id, { ...now, status: "requested", notes: doc("Two coats, arrows included.") }, await seenOf(id));
    expect((await logOf(id)).slice(lines + 2).map((entry) => entry.summary)).toEqual(['Set the quote "Parking lot striping" (Prairie Sign Works) to Requested']);
    expect(await view(id)).toMatchObject({ status: "requested", statusByName: "Kale" });
  });

  it("saving exactly what is stored changes nothing, however the amount is typed; a form that leaves the status or the notes out leaves them alone", async () => {
    const now = current({ amount: "4,350", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    const before = await row(id);
    expect(await editQuote(kale, id, now, await seenOf(id))).toEqual({ changed: false });
    // The amount as the page shows it, and as a person might retype it: the same amount.
    for (const amount of ["$4,350.00", "4350", "4350.0", " 4,350.00 "]) {
      expect(await editQuote(kale, id, { ...now, amount }, await seenOf(id))).toEqual({ changed: false });
    }
    // A second press that arrives after the first went through.
    expect(await editQuote(kale, id, now, before.createdAt.toISOString())).toEqual({ changed: false });
    const bare = { ...now };
    delete bare.status;
    delete bare.notes;
    expect(await editQuote(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    // Left out means "as it is", whatever it is: not "back to Requested".
    await setQuoteStatus(casey, id, "received");
    expect(await editQuote(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    await tick();
    expect(await editQuote(kale, id, { ...bare, workDate: "2027-04-19" }, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ status: "received", statusByName: "Casey", workDate: "2027-04-19", notes: doc("Two coats, arrows included.") });
    await tick();
    await editQuote(kale, id, now, await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "requested", workDate: "2027-04-12" });
  });

  it("is refused when someone else changed it while the form was open (a status set from the list counts), then goes through", async () => {
    const now = current({ amount: "4,350", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    const kaleSaw = await seenOf(id);
    await tick();
    await setQuoteStatus(casey, id, "received");
    const kaleForm = { ...now, amount: "4,400" };
    await expect(editQuote(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this quote while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ amount: "$4,350.00", status: "received" });
    // Kale's own change from another window is told as such.
    await tick();
    await setQuoteStatus(kale, id, "approved");
    await expect(editQuote(kale, id, kaleForm, kaleSaw)).rejects.toThrow("You changed this quote somewhere else while you had it open here.");
    // With the time of the page as drawn again, the same form replaces the changes.
    await tick();
    expect(await editQuote(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ amount: "$4,400.00", status: "requested", statusByName: "Kale" });
  });

  it("New vendor on the edit form adds the vendor and moves the quote to it; a refused save leaves no vendor behind", async () => {
    const now = current({ amount: "4,400", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    const staleSeen = (await row(id)).createdAt.toISOString();
    await expect(editQuote(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Never Saved Paving" }, staleSeen)).rejects.toThrow("changed this quote");
    expect(await vendorNames()).not.toContain("Never Saved Paving");
    // Refused after the two-people check, by a section that cannot be chosen: still no vendor.
    await expect(editQuote(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Never Saved Paving", sectionId: NO_SUCH_ID }, await seenOf(id))).rejects.toThrow("That section can no longer be chosen");
    expect(await vendorNames()).not.toContain("Never Saved Paving");

    await tick();
    await editQuote(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Red River Paving" }, await seenOf(id));
    const moved = await view(id);
    expect(moved.vendor.label).toBe("Red River Paving");
    expect(await vendorNames()).toContain("Red River Paving");
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe('Changed the quote "Parking lot striping" (Red River Paving): vendor');
    expect(last.data).toEqual({ changes: { vendorId: { from: signs, to: moved.vendor.id } } });
    expect((await logOf(moved.vendor.id)).map((entry) => entry.summary)).toEqual(['Added the vendor "Red River Paving"']);
  });

  it("a vendor that has not changed is kept, also after it was removed; only a new pick has to be on offer", async () => {
    const paving = (await view(id)).vendor.id;
    const now = current({ vendorId: paving, amount: "4,400", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    await removeVendor(casey, paving);
    // The quote keeps the link and names the vendor with "(removed)".
    expect((await view(id)).vendor).toEqual({ id: paving, label: "Red River Paving (removed)", removed: true });
    // Saving another field leaves the vendor where it is.
    await tick();
    expect(await editQuote(kale, id, { ...now, amount: "4,450" }, await seenOf(id))).toEqual({ changed: true });
    expect((await view(id)).vendor.id).toBe(paving);
    expect((await logOf(id)).at(-1)!.summary).toBe('Changed the quote "Parking lot striping" (Red River Paving): amount');
    // Moving it to another removed vendor is refused; to one that is there, accepted.
    const closed = (await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Closed Down Paving"))))[0].id;
    await expect(editQuote(kale, id, { ...now, amount: "4,450", vendorId: closed }, await seenOf(id))).rejects.toThrow(
      "Closed Down Paving has been removed, so it can't be chosen. Choose another vendor.",
    );
    await expect(editQuote(kale, id, { ...now, amount: "4,450", vendorId: NO_SUCH_ID }, await seenOf(id))).rejects.toThrow("That vendor could not be found. Choose another vendor.");
    await tick();
    await editQuote(kale, id, { ...now, amount: "4,450", vendorId: signs }, await seenOf(id));
    expect((await view(id)).vendor).toEqual({ id: signs, label: "Prairie Sign Works", removed: false });
    await restoreVendor(casey, paving);
  });

  it("a section that has not changed is kept, also after it was archived; only a new pick has to be among the sections in use", async () => {
    const now = current({ amount: "4,450", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    await archiveSection(casey, signage);
    await archiveSection(casey, construction);
    try {
      // The quote keeps the link and names the section with "(archived)".
      expect((await view(id)).section).toEqual({ id: signage, label: "Signage (archived)", archived: true });
      expect((await asSystem((db) => listQuotes(db))).rows.find((quote) => quote.id === id)!.section).toEqual({ id: signage, label: "Signage (archived)", archived: true });
      // Saving another field leaves the section where it is.
      await tick();
      expect(await editQuote(kale, id, { ...now, amount: "4,500" }, await seenOf(id))).toEqual({ changed: true });
      expect((await row(id)).sectionId).toBe(signage);
      expect((await logOf(id)).at(-1)!.summary).toBe('Changed the quote "Parking lot striping" (Prairie Sign Works): amount');
      // Moving it to another archived section is refused, and nothing is saved.
      await expect(editQuote(kale, id, { ...now, amount: "4,600", sectionId: construction }, await seenOf(id))).rejects.toThrow(
        'That section can no longer be chosen (it may have been archived). Choose another section, or "No section".',
      );
      expect(await view(id)).toMatchObject({ amount: "$4,500.00", section: { id: signage } });
    } finally {
      await restoreSection(casey, signage);
      await restoreSection(casey, construction);
    }
    // Back among the sections, it is named with its number again (a restored section comes back last in its group).
    expect(await numbered(signage)).toBe("5.2 Signage");
    expect((await view(id)).section).toEqual({ id: signage, label: "5.2 Signage", archived: false });
    // A section under an archived one is not in use either.
    const facility = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Facility and Buildout")!.id;
    await archiveSection(casey, facility);
    try {
      expect((await view(id)).section).toEqual({ id: signage, label: "Signage (archived)", archived: true });
    } finally {
      await restoreSection(casey, facility);
    }
  });

  it("is refused in its own sentence when it was removed meanwhile, cannot be found, or the form cannot be read", async () => {
    const now = current({ amount: "4,500", validUntil: "2026-12-31", notes: doc("Two coats, arrows included.") });
    const saw = await seenOf(id);
    await tick();
    await removeQuote(casey, id);
    await expect(editQuote(kale, id, { ...now, project: "Striping" }, saw)).rejects.toThrow(
      "Casey removed this quote while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await restoreQuote(casey, id);
    const GONE = "That quote could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editQuote(kale, NO_SUCH_ID, now, saw)).rejects.toThrow(GONE);
    await expect(editQuote(kale, "not-an-id", now, saw)).rejects.toThrow(GONE);
    await expect(editQuote(kale, id, { ...now, project: "Striping" }, "yesterday")).rejects.toThrow(FORM_UNREADABLE);
    await expect(editQuote(kale, id, { ...now, project: "" }, await seenOf(id))).rejects.toThrow('Fill in "Project" before saving.');
    await expect(editQuote(kale, id, { ...now, businessTag: "" }, await seenOf(id))).rejects.toThrow("Choose a business: Garden Center, Coffee Shop or Both.");
    await expect(editQuote(karen, id, now, await seenOf(id))).rejects.toThrow(DENIED);
    expect((await view(id)).project).toBe("Parking lot striping");
  });
});

describe("a change to a quote that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    const { id } = await addQuote(kale, form({ project: "Not changed by the database", amount: "100", now: at(20) }));
    const removed = await addQuote(kale, form({ project: "Stays removed", now: at(21) }));
    await removeQuote(kale, removed.id);
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to a quote is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on quotes for each row execute function skip_for_this_test()`));
    try {
      await expect(editQuote(kale, id, form({ project: "Not changed by the database", amount: "200" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(editQuote(kale, id, form({ project: "Not changed by the database", amount: "100", status: "approved" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setQuoteStatus(kale, id, "approved")).rejects.toThrow(DENIED);
      await expect(removeQuote(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreQuote(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on quotes`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ amount: "$100.00", status: "requested", removedAt: null });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["quote.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["quote.added", "quote.removed"]);
    // With the stand-in gone, the same changes go through.
    expect(await editQuote(kale, id, form({ project: "Not changed by the database", amount: "200" }), await seenOf(id))).toEqual({ changed: true });
    await removeQuote(kale, id);
  });
});

describe("removing a quote", () => {
  it("hides it from every list without deleting anything, and restoring brings it back", async () => {
    const { id } = await addQuote(kale, form({ project: "Gift card printing", vendorId: signs, amount: "640", businessTag: "coffee_shop", notes: doc("500 to start.") }));
    await removeQuote(casey, id);
    expect(await shown()).not.toContain("Gift card printing / Prairie Sign Works");
    expect((await asSystem((db) => listQuotesOfVendor(db, signs))).rows.map((quote) => quote.project)).not.toContain("Gift card printing");
    expect((await asSystem((db) => listQuoteChoices(db))).map((choice) => choice.label)).not.toContain("Gift card printing (Prairie Sign Works), $640.00");
    expect(await asSystem((db) => listProjectNames(db))).not.toContain("Gift card printing");
    expect((await asSystem((db) => compareQuotes(db, "Gift card printing"))).quotes).toEqual([]);
    const removed = await row(id);
    expect(removed).toMatchObject({ project: "Gift card printing", removedBy: casey.id, updatedBy: casey.id, statusBy: kale.id });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ project: "Gift card printing", removedByName: "Casey", sameProject: 0 });
    // The most recently removed comes first (five others were removed by tests further up).
    expect((await asSystem((db) => listRemovedQuotes(db))).map((quote) => quote.project)).toEqual([
      "Gift card printing",
      "Not changed by the database",
      "Stays removed",
      "awning",
      "Last word",
      "Checked twice",
    ]);
    expect((await asSystem((db) => listRemovedQuotes(db, 2))).map((quote) => quote.project)).toEqual(["Gift card printing", "Not changed by the database"]);
    await removeQuote(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreQuote(kale, id);
    await restoreQuote(kale, id);
    expect(await view(id)).toMatchObject({ project: "Gift card printing", amount: "$640.00", notes: doc("500 to start."), removedAt: null, removedByName: null, status: "requested", sameProject: 1 });
    expect((await shown())[0]).toBe("Gift card printing / Prairie Sign Works");
    expect((await asSystem((db) => listRemovedQuotes(db))).map((quote) => quote.project)).not.toContain("Gift card printing");
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["quote.added", 'Added the quote "Gift card printing" (Prairie Sign Works)', kale.id],
      ["quote.removed", 'Removed the quote "Gift card printing" (Prairie Sign Works)', casey.id],
      ["quote.restored", 'Restored the quote "Gift card printing" (Prairie Sign Works)', kale.id],
    ]);
  });

  it("is for Owners only, and a record that is not there cannot be removed, restored or read", async () => {
    const id = (await asSystem((db) => db.select().from(quotes).where(eq(quotes.project, "Gift card printing"))))[0].id;
    await expect(removeQuote(karen, id)).rejects.toThrow(DENIED);
    await expect(restoreQuote(karen, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removeQuote(kale, bad)).rejects.toThrow("That quote could not be found. Reload the page and try again.");
      await expect(restoreQuote(kale, bad)).rejects.toThrow("That quote could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadQuote(db, bad))).toBeNull();
    }
  });
});

describe("the two orders of quotes, side by side", () => {
  // Four quotes for one project, added on November 2 (US Central) one after the other:
  //   Early   received November 1, $300
  //   Undated no date received (so it stands at November 2), no amount yet
  //   Late    received November 3, $100
  //   Latest  received November 4, $100
  const PROJECT = "Order of quotes";
  const names = (rows: { notes: RichDoc | null }[]) => rows.map((quote) => (quote.notes?.content?.[0] as { content: { text: string }[] }).content[0].text);

  beforeAll(async () => {
    const add = (name: string, more: { receivedOn?: string; amount?: string }, minutes: number) =>
      addQuote(kale, form({ project: PROJECT, receivedOn: more.receivedOn ?? "", amount: more.amount ?? "", notes: doc(name), now: at(minutes) }));
    await add("Early", { receivedOn: "2026-11-01", amount: "300" }, 40);
    await add("Undated", {}, 41);
    await add("Late", { receivedOn: "2026-11-03", amount: "100" }, 42);
    await add("Latest", { receivedOn: "2026-11-04", amount: "100" }, 43);
  });

  it("by date: the newest date received first, the quote with no date received at the day it was added", async () => {
    const listed = (await asSystem((db) => listQuotes(db))).rows.filter((quote) => quote.project === PROJECT);
    expect(names(listed)).toEqual(["Latest", "Late", "Undated", "Early"]);
    expect(names((await asSystem((db) => compareQuotes(db, PROJECT, { order: "date" }))).quotes)).toEqual(["Latest", "Late", "Undated", "Early"]);
  });

  it("by price: the lowest amount first, the same amount in date order, no amount last", async () => {
    const listed = (await asSystem((db) => listQuotes(db, { order: "price" }))).rows.filter((quote) => quote.project === PROJECT);
    expect(names(listed)).toEqual(["Latest", "Late", "Early", "Undated"]);
    expect(names((await asSystem((db) => compareQuotes(db, PROJECT))).quotes)).toEqual(["Latest", "Late", "Early", "Undated"]);
    // Cut short, the side-by-side page keeps the cheapest ones (not the ones added first), and the list its first rows in order.
    expect(await asSystem((db) => compareQuotes(db, PROJECT, { limit: 3 }))).toMatchObject({ more: true, quotes: [{ amount: "$100.00" }, { amount: "$100.00" }, { amount: "$300.00" }] });
    const cheapestTwo = await asSystem((db) => compareQuotes(db, PROJECT, { limit: 2 }));
    expect(names(cheapestTwo.quotes)).toEqual(["Latest", "Late"]);
    expect(cheapestTwo.more).toBe(true);
    const newestTwo = await asSystem((db) => compareQuotes(db, PROJECT, { order: "date", limit: 2 }));
    expect(names(newestTwo.quotes)).toEqual(["Latest", "Late"]);
    const firstByPrice = await asSystem((db) => listQuotes(db, { order: "price" }, 1));
    expect(firstByPrice).toMatchObject({ more: true, rows: [{ amount: "$0.00" }] });
  });

  it("quotes added on the same day with no date received stand newest added first", async () => {
    const first = await addQuote(kale, form({ project: "Same day", notes: doc("First"), now: at(50) }));
    const second = await addQuote(kale, form({ project: "Same day", notes: doc("Second"), now: at(51) }));
    expect(first.id).not.toBe(second.id);
    expect(names((await asSystem((db) => compareQuotes(db, "Same day", { order: "date" }))).quotes)).toEqual(["Second", "First"]);
    expect(names((await asSystem((db) => compareQuotes(db, "Same day"))).quotes)).toEqual(["Second", "First"]);
  });
});
