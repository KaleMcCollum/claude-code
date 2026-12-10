import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, orderDeadlines, vendors } from "@/db/schema";
import {
  ORDER_LABELS,
  ORDER_STATUSES,
  ORDER_STATUS_LABELS,
  type OrderInput,
  addOrder,
  editOrder,
  isOverdue,
  listConfirmedOrders,
  listOrders,
  listOrdersOfVendor,
  listRemovedOrders,
  loadOrder,
  removeOrder,
  restoreOrder,
  setOrderStatus,
} from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { FORM_UNREADABLE, HOME_BLOCK_SHOWN, overdueWords } from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { changeUserRole } from "@/lib/users";
import { NEW_VENDOR, addVendor, listVendorChoices, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Order deadlines. The vendors and what is ordered are made up. "Today" is
 * always November 30, 2026 here: the readers are told which day it is.
 */

const TODAY = "2026-11-30";
const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const view = async (id: string) => (await asSystem((db) => loadOrder(db, id, TODAY)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
const shown = async (limit?: number) => (await asSystem((db) => listOrders(db, TODAY, limit))).rows.map((order) => order.what);
const vendorNames = async () => (await asSystem((db) => listVendorChoices(db))).map((choice) => choice.label);
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let roasters: string;
let greenhouse: string;

/** What the order deadline form sends, with `fields` filled in. */
const form = (fields: Partial<OrderInput> = {}): OrderInput => ({
  vendorId: roasters,
  newVendor: "",
  what: "Spring annuals",
  dueDate: "2026-12-10",
  businessTag: "",
  notes: null,
  ...fields,
});

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  roasters = (await addVendor(kale, { name: "", company: "Red River Roasters", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
  greenhouse = (await addVendor(kale, { name: "Lee", company: "Acme Greenhouse", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" })).id;
});

describe("adding an order deadline", () => {
  it("keeps what is ordered, from whom, by when, and starts as Not started", async () => {
    const { id, vendorId } = await addOrder(
      kale,
      form({ what: "  Spring   annuals ", vendorId: greenhouse, dueDate: "2026-12-10", businessTag: "garden_center", notes: doc("  Plugs, 72 trays.  ") }),
    );
    expect(vendorId).toBe(greenhouse);
    expect(await view(id)).toMatchObject({
      id,
      what: "Spring annuals",
      vendor: { id: greenhouse, label: "Lee, Acme Greenhouse", removed: false },
      dueDate: "2026-12-10",
      status: "not_started",
      statusByName: "Kale",
      overdue: false,
      businessTag: "garden_center",
      notes: doc("  Plugs, 72 trays.  "),
      removedAt: null,
    });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id, notesText: "Plugs, 72 trays." });
    // Who set the status and when start as who added it and when.
    expect(stored.statusAt).toEqual(stored.createdAt);
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["order.added", "order", 'Added the order "Spring annuals" (Lee, Acme Greenhouse)', kale.id],
    ]);
    expect((await logOf(id))[0].data).toEqual({ vendorId: greenhouse, dueDate: "2026-12-10", status: "not_started" });
  });

  it("can be recorded as already Submitted or Confirmed", async () => {
    const { id } = await addOrder(casey, form({ what: "Coffee cups, 12 oz", dueDate: "2026-12-03", status: "submitted", businessTag: "coffee_shop" }));
    expect(await view(id)).toMatchObject({ status: "submitted", statusByName: "Casey" });
    expect((await logOf(id))[0].summary).toBe('Added the order "Coffee cups, 12 oz" (Red River Roasters), already Submitted');
  });

  it("with New vendor chosen, the vendor is added in the same step, with its own line in the activity log", async () => {
    const { id, vendorId } = await addOrder(kale, form({ vendorId: NEW_VENDOR, newVendor: "  Dakota   Seed Co. ", what: "Vegetable seed", dueDate: "2027-01-15" }));
    expect(await asSystem((db) => loadVendor(db, vendorId))).toMatchObject({ label: "Dakota Seed Co.", name: null, company: "Dakota Seed Co.", phone: null, notes: null });
    expect((await view(id)).vendor).toEqual({ id: vendorId, label: "Dakota Seed Co.", removed: false });
    expect((await logOf(vendorId)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["vendor.added", 'Added the vendor "Dakota Seed Co."', kale.id],
    ]);
    expect((await logOf(id))[0].summary).toBe('Added the order "Vegetable seed" (Dakota Seed Co.)');
  });

  it("the new vendor and the order are saved together or not at all", async () => {
    // A stand-in for anything that can stop the order from being saved after the vendor was.
    await asSystem((db) => db.execute(sql`alter table order_deadlines add constraint only_for_this_test check (what <> 'Cannot be saved')`));
    try {
      await expect(addOrder(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", what: "Cannot be saved" }))).rejects.toThrow();
    } finally {
      await asSystem((db) => db.execute(sql`alter table order_deadlines drop constraint only_for_this_test`));
    }
    expect(await vendorNames()).not.toContain("Half Saved Supply");
    expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Half Saved Supply")))).toEqual([]);
    expect(await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.summary, 'Added the vendor "Half Saved Supply"')))).toEqual([]);
    // A form that is refused before anything is saved leaves no vendor behind either.
    await expect(addOrder(kale, form({ vendorId: NEW_VENDOR, newVendor: "Half Saved Supply", dueDate: "" }))).rejects.toThrow('Choose a date for "Order by".');
    expect(await vendorNames()).not.toContain("Half Saved Supply");
  });

  it("refuses a form that is not filled in, naming the field as it is labelled", async () => {
    await expect(addOrder(kale, form({ what: "   " }))).rejects.toThrow('Fill in "What is being ordered" before saving.');
    await expect(addOrder(kale, form({ what: "x".repeat(161) }))).rejects.toThrow('"What is being ordered" can be up to 160 characters. This is 161.');
    await expect(addOrder(kale, form({ dueDate: "" }))).rejects.toThrow('Choose a date for "Order by".');
    await expect(addOrder(kale, form({ dueDate: "next Friday" }))).rejects.toThrow('"Order by" is not a date the app can read.');
    await expect(addOrder(kale, form({ vendorId: "" }))).rejects.toThrow('Choose a vendor, or choose "New vendor" and type its name.');
    await expect(addOrder(kale, form({ vendorId: NEW_VENDOR, newVendor: "" }))).rejects.toThrow('Fill in "Company or name" before saving.');
    await expect(addOrder(kale, form({ vendorId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addOrder(kale, form({ status: "ordered" }))).rejects.toThrow("Choose Not started, Submitted or Confirmed.");
    await expect(addOrder(kale, form({ businessTag: "bakery" }))).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(addOrder(kale, form({ notes: 5 }))).rejects.toThrow("That text could not be read. Please try again.");
    await expect(addOrder(kale, null as unknown as OrderInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(ORDER_LABELS)).toEqual(["Vendor", "What is being ordered", "Order by", "Status", "Business", "Notes"]);
    expect(ORDER_STATUSES.map((status) => ORDER_STATUS_LABELS[status])).toEqual(["Not started", "Submitted", "Confirmed"]);
  });

  it("refuses a vendor that is not there or has been removed, and says to choose another", async () => {
    const gone = await addVendor(kale, { name: "", company: "Closed Down Nursery", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" });
    await removeVendor(kale, gone.id);
    await expect(addOrder(kale, form({ vendorId: gone.id }))).rejects.toThrow("Closed Down Nursery has been removed, so it can't be chosen. Choose another vendor.");
    await expect(addOrder(kale, form({ vendorId: NO_SUCH_ID }))).rejects.toThrow("That vendor could not be found. Choose another vendor.");
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(orderDeadlines))).length;
    await expect(addOrder(karen, form())).rejects.toThrow("You don't have permission to do that.");
    await expect(addOrder(karen, form({ vendorId: NEW_VENDOR, newVendor: "Sneaky Supplies" }))).rejects.toThrow("You don't have permission to do that.");
    expect((await asSystem((db) => db.select().from(orderDeadlines))).length).toBe(before);
    expect(await vendorNames()).not.toContain("Sneaky Supplies");
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    // Someone the database would let through (an Owner there), whose sign-in does not carry the
    // permission: the rules refuse on their own, so neither check is hidden behind the other.
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addOrder(kale, form({ what: "Checked twice", dueDate: "2027-06-01" }));
    const DENIED = "You don't have permission to do that.";
    await expect(addOrder(withoutIt, form({ what: "Sneaky order" }))).rejects.toThrow(DENIED);
    await expect(editOrder(withoutIt, id, form({ what: "Sneaky order", dueDate: "2027-06-01" }), await seenOf(id))).rejects.toThrow(DENIED);
    await expect(setOrderStatus(withoutIt, id, "confirmed")).rejects.toThrow(DENIED);
    await expect(removeOrder(withoutIt, id)).rejects.toThrow(DENIED);
    expect(await view(id)).toMatchObject({ what: "Checked twice", status: "not_started", removedAt: null });
    await removeOrder(kale, id);
    await expect(restoreOrder(withoutIt, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.what, "Sneaky order")))).toEqual([]);
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const { id } = await addOrder(kale, form({ what: "Last word", dueDate: "2027-06-02" }));
    const DENIED = "You don't have permission to do that.";
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(addOrder(casey, form({ what: "Sneaky order" }))).rejects.toThrow(DENIED);
      await expect(editOrder(casey, id, form({ what: "Sneaky order", dueDate: "2027-06-02" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setOrderStatus(casey, id, "confirmed")).rejects.toThrow(DENIED);
      await expect(removeOrder(casey, id)).rejects.toThrow(DENIED);
      await removeOrder(kale, id);
      await expect(restoreOrder(casey, id)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ what: "Last word", status: "not_started", removedByName: "Kale" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["order.added", kale.id],
      ["order.removed", kale.id],
    ]);
  });
});

describe("the list of order deadlines", () => {
  beforeAll(async () => {
    // (So far: Spring annuals Dec 10, Coffee cups Dec 3 and already Submitted, Vegetable seed Jan 15.)
    await addOrder(kale, form({ what: "Poinsettias", dueDate: "2026-11-20" })); // overdue
    await addOrder(kale, form({ what: "Wreath rings", dueDate: "2026-11-29" })); // overdue since yesterday
    await addOrder(kale, form({ what: "Due today", dueDate: TODAY })); // not overdue
    await addOrder(kale, form({ what: "Syrups", dueDate: "2026-11-10", status: "submitted" })); // past, but submitted
    await addOrder(kale, form({ what: "Seed potatoes", dueDate: "2026-11-01", status: "confirmed" }));
    await addOrder(kale, form({ what: "Bulbs", dueDate: "2026-10-01", status: "confirmed" }));
  });

  it("shows what is not Confirmed: the overdue ones first, then the rest, each soonest first", async () => {
    expect(await shown()).toEqual([
      "Poinsettias",
      "Wreath rings",
      "Syrups",
      "Due today",
      "Coffee cups, 12 oz",
      "Spring annuals",
      "Vegetable seed",
    ]);
    const { rows } = await asSystem((db) => listOrders(db, TODAY));
    expect(rows.map((order) => order.overdue)).toEqual([true, true, false, false, false, false, false]);
    // Overdue is said in words.
    expect(overdueWords(rows[0].dueDate, TODAY)).toBe("Overdue, was due Nov 20");
  });

  it("overdue means Not started with the date passed: an order that was submitted has met its deadline", () => {
    expect(isOverdue({ status: "not_started", dueDate: "2026-11-29" }, TODAY)).toBe(true);
    expect(isOverdue({ status: "not_started", dueDate: TODAY }, TODAY)).toBe(false);
    expect(isOverdue({ status: "submitted", dueDate: "2026-11-01" }, TODAY)).toBe(false);
    expect(isOverdue({ status: "confirmed", dueDate: "2026-11-01" }, TODAY)).toBe(false);
  });

  it("what is overdue depends on the day it is read", async () => {
    const earlier = await asSystem((db) => listOrders(db, "2026-11-15"));
    expect(earlier.rows.filter((order) => order.overdue).map((order) => order.what)).toEqual([]);
    expect(earlier.rows[0].what).toBe("Syrups");
    const later = await asSystem((db) => listOrders(db, "2026-12-11"));
    expect(later.rows.filter((order) => order.overdue).map((order) => order.what)).toEqual(["Poinsettias", "Wreath rings", "Due today", "Spring annuals"]);
  });

  it("the Confirmed ones are a list of their own, the latest date first", async () => {
    const confirmed = await asSystem((db) => listConfirmedOrders(db, TODAY));
    expect(confirmed.rows.map((order) => [order.what, order.status, order.overdue])).toEqual([
      ["Seed potatoes", "confirmed", false],
      ["Bulbs", "confirmed", false],
    ]);
    expect(confirmed.more).toBe(false);
    expect(await asSystem((db) => listConfirmedOrders(db, TODAY, 1))).toMatchObject({ more: true, rows: [{ what: "Seed potatoes" }] });
    // A removed one is in neither list.
    const { id } = await addOrder(kale, form({ what: "Confirmed, then removed", dueDate: "2026-11-15", status: "confirmed" }));
    expect((await asSystem((db) => listConfirmedOrders(db, TODAY))).rows.map((order) => order.what)).toEqual(["Confirmed, then removed", "Seed potatoes", "Bulbs"]);
    await removeOrder(kale, id);
    expect((await asSystem((db) => listConfirmedOrders(db, TODAY))).rows.map((order) => order.what)).toEqual(["Seed potatoes", "Bulbs"]);
    expect(await shown()).not.toContain("Confirmed, then removed");
  });

  it("stops at a number of rows and says there are more (a home section's page shows the first five)", async () => {
    expect(HOME_BLOCK_SHOWN).toBe(5);
    const first = await asSystem((db) => listOrders(db, TODAY, HOME_BLOCK_SHOWN));
    expect(first.rows.map((order) => order.what)).toEqual(["Poinsettias", "Wreath rings", "Syrups", "Due today", "Coffee cups, 12 oz"]);
    expect(first.more).toBe(true);
    expect((await asSystem((db) => listOrders(db, TODAY, 7))).more).toBe(false);
  });

  it("a vendor's order deadlines can be read on their own, whatever their status, and an Advisor reads everything", async () => {
    const ofRoasters = await asSystem((db) => listOrdersOfVendor(db, roasters, TODAY));
    expect(ofRoasters.map((order) => order.what)).toEqual(["Bulbs", "Seed potatoes", "Syrups", "Poinsettias", "Wreath rings", "Due today", "Coffee cups, 12 oz"]);
    expect((await asSystem((db) => listOrdersOfVendor(db, greenhouse, TODAY))).map((order) => order.what)).toEqual(["Spring annuals"]);
    expect(await asSystem((db) => listOrdersOfVendor(db, "not-an-id", TODAY))).toEqual([]);
    expect((await asUser(karen.id, (tx) => listOrders(tx, TODAY))).rows).toHaveLength(7);
    expect((await asUser(karen.id, (tx) => listConfirmedOrders(tx, TODAY))).rows).toHaveLength(2);
  });
});

describe("setting the status of an order deadline", () => {
  const idOf = async (what: string) => (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.what, what))))[0].id;

  it("records who set it and when, with a line of its own in the activity log", async () => {
    const id = await idOf("Poinsettias");
    const before = await row(id);
    await tick();
    await setOrderStatus(casey, id, "submitted");
    const after = await row(id);
    expect(after).toMatchObject({ status: "submitted", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(after.statusAt!.getTime()).toBeGreaterThan(before.statusAt!.getTime());
    expect(Math.abs(after.statusAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ status: "submitted", statusByName: "Casey", overdue: false });
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["order.added", 'Added the order "Poinsettias" (Red River Roasters)', kale.id],
      ["order.status_set", 'Set the order "Poinsettias" to Submitted', casey.id],
    ]);
    expect((await logOf(id))[1].data).toEqual({ from: "not_started", to: "submitted" });
    // It has left the overdue ones and stands among the rest by its date.
    expect((await shown()).slice(0, 3)).toEqual(["Wreath rings", "Syrups", "Poinsettias"]);
  });

  it("a press that changes nothing is quietly accepted, and nothing is written", async () => {
    const id = await idOf("Poinsettias");
    const before = await row(id);
    await setOrderStatus(kale, id, "submitted");
    expect(await row(id)).toEqual(before);
    expect(await logOf(id)).toHaveLength(2);
  });

  it("Confirmed moves it to the list of confirmed ones, and it can be set back", async () => {
    const id = await idOf("Poinsettias");
    await setOrderStatus(kale, id, "confirmed");
    expect(await shown()).not.toContain("Poinsettias");
    expect((await asSystem((db) => listConfirmedOrders(db, TODAY))).rows.map((order) => order.what)).toContain("Poinsettias");
    await setOrderStatus(kale, id, "not_started");
    expect((await shown())[0]).toBe("Poinsettias");
    expect((await logOf(id)).map((entry) => entry.summary).slice(2)).toEqual([
      'Set the order "Poinsettias" to Confirmed',
      'Set the order "Poinsettias" to Not started',
    ]);
  });

  it("is refused for a status that does not exist, a record that is not there or was removed, and anyone but an Owner", async () => {
    const id = await idOf("Wreath rings");
    await expect(setOrderStatus(kale, id, "ordered")).rejects.toThrow("Choose Not started, Submitted or Confirmed.");
    await expect(setOrderStatus(kale, id, null)).rejects.toThrow("Choose Not started, Submitted or Confirmed.");
    await expect(setOrderStatus(kale, NO_SUCH_ID, "submitted")).rejects.toThrow("That order deadline could not be found. Reload the page and try again.");
    await expect(setOrderStatus(kale, "not-an-id", "submitted")).rejects.toThrow("That order deadline could not be found. Reload the page and try again.");
    await expect(setOrderStatus(karen, id, "submitted")).rejects.toThrow("You don't have permission to do that.");
    await removeOrder(kale, id);
    await expect(setOrderStatus(kale, id, "submitted")).rejects.toThrow("That order deadline was removed. Restore it first.");
    await restoreOrder(kale, id);
    expect((await view(id)).status).toBe("not_started");
  });
});

describe("changing an order deadline", () => {
  let id: string;
  const current = (fields: Partial<OrderInput> = {}) =>
    form({ vendorId: greenhouse, what: "Spring annuals", dueDate: "2026-12-10", status: "not_started", businessTag: "garden_center", notes: doc("  Plugs, 72 trays.  "), ...fields });

  beforeAll(async () => {
    id = (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.what, "Spring annuals"))))[0].id;
  });

  it("saves what changed and says which fields in the activity log", async () => {
    await tick();
    expect(await editOrder(casey, id, current({ what: "Spring annuals, first round", dueDate: "2026-12-05", businessTag: "both" }), await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ what: "Spring annuals, first round", dueDate: "2026-12-05", businessTag: "both", status: "not_started", statusByName: "Kale" });
    expect(await row(id)).toMatchObject({ createdBy: kale.id, updatedBy: casey.id, statusBy: kale.id });
    const last = (await logOf(id)).at(-1)!;
    expect(last).toMatchObject({ action: "order.changed", userId: casey.id });
    expect(last.summary).toBe('Changed the order "Spring annuals, first round" (Lee, Acme Greenhouse): what is being ordered, order by, business');
    expect(last.data).toEqual({
      changes: {
        what: { from: "Spring annuals", to: "Spring annuals, first round" },
        dueDate: { from: "2026-12-10", to: "2026-12-05" },
        businessTag: { from: "garden_center", to: "both" },
      },
    });
  });

  it("a change of status from the form gets a line of its own, and the database stamps who set it", async () => {
    const now = current({ what: "Spring annuals, first round", dueDate: "2026-12-05", businessTag: "both" });
    await tick();
    const lines = (await logOf(id)).length;
    await editOrder(casey, id, { ...now, status: "submitted", notes: doc("Plugs, 80 trays.") }, await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "submitted", statusByName: "Casey", notes: doc("Plugs, 80 trays.") });
    const added = (await logOf(id)).slice(lines);
    expect(added.map((entry) => [entry.action, entry.summary])).toEqual([
      ["order.changed", 'Changed the order "Spring annuals, first round" (Lee, Acme Greenhouse): notes'],
      ["order.status_set", 'Set the order "Spring annuals, first round" to Submitted'],
    ]);
    // The words of the notes never go into the log.
    expect(added[0].data).toEqual({ changes: { notes: { changed: true } } });
    expect(JSON.stringify(added)).not.toContain("80 trays");
    // Only the status: one line, the status line.
    await tick();
    await editOrder(kale, id, { ...now, status: "not_started", notes: doc("Plugs, 80 trays.") }, await seenOf(id));
    expect((await logOf(id)).slice(lines + 2).map((entry) => entry.summary)).toEqual(['Set the order "Spring annuals, first round" to Not started']);
    expect(await view(id)).toMatchObject({ status: "not_started", statusByName: "Kale" });
  });

  it("saving exactly what is stored changes nothing; a form that leaves the status or the notes out leaves them alone", async () => {
    const now = current({ what: "Spring annuals, first round", dueDate: "2026-12-05", businessTag: "both", notes: doc("Plugs, 80 trays.") });
    const before = await row(id);
    expect(await editOrder(kale, id, now, await seenOf(id))).toEqual({ changed: false });
    // A second press that arrives after the first went through.
    expect(await editOrder(kale, id, now, before.createdAt.toISOString())).toEqual({ changed: false });
    const bare = { ...now };
    delete bare.status;
    delete bare.notes;
    expect(await editOrder(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    // Left out means "as it is", whatever it is: not "back to Not started".
    await setOrderStatus(casey, id, "submitted");
    expect(await editOrder(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    expect(await view(id)).toMatchObject({ status: "submitted", statusByName: "Casey" });
    await tick();
    expect(await editOrder(kale, id, { ...bare, dueDate: "2026-12-06" }, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ status: "submitted", statusByName: "Casey", dueDate: "2026-12-06" });
    await tick();
    await editOrder(kale, id, now, await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "not_started", dueDate: "2026-12-05" });
  });

  it("is refused when someone else changed it while the form was open (a status set from the list counts), then goes through", async () => {
    const now = current({ what: "Spring annuals, first round", dueDate: "2026-12-05", businessTag: "both", notes: doc("Plugs, 80 trays.") });
    const kaleSaw = await seenOf(id);
    await tick();
    await setOrderStatus(casey, id, "submitted");
    const kaleForm = { ...now, dueDate: "2026-12-08" };
    await expect(editOrder(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this order deadline while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-05", status: "submitted" });
    // With the time of the page as drawn again, the same form replaces Casey's change.
    await tick();
    expect(await editOrder(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-08", status: "not_started", statusByName: "Kale" });
  });

  it("New vendor on the edit form adds the vendor and moves the order to it; a refused save leaves no vendor behind", async () => {
    const now = current({ what: "Spring annuals, first round", dueDate: "2026-12-08", businessTag: "both", notes: doc("Plugs, 80 trays.") });
    const staleSeen = (await row(id)).createdAt.toISOString();
    await expect(editOrder(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Never Saved Growers" }, staleSeen)).rejects.toThrow("changed this order deadline");
    expect(await vendorNames()).not.toContain("Never Saved Growers");

    await tick();
    await editOrder(kale, id, { ...now, vendorId: NEW_VENDOR, newVendor: "Valley Growers" }, await seenOf(id));
    const moved = await view(id);
    expect(moved.vendor.label).toBe("Valley Growers");
    expect(await vendorNames()).toContain("Valley Growers");
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe('Changed the order "Spring annuals, first round" (Valley Growers): vendor');
    expect(last.data).toEqual({ changes: { vendorId: { from: greenhouse, to: moved.vendor.id } } });
    expect((await logOf(moved.vendor.id)).map((entry) => entry.summary)).toEqual(['Added the vendor "Valley Growers"']);
  });

  it("a vendor that has not changed is kept, also after it was removed; only a new pick has to be on offer", async () => {
    const valley = (await view(id)).vendor.id;
    const now = current({ vendorId: valley, what: "Spring annuals, first round", dueDate: "2026-12-08", businessTag: "both", notes: doc("Plugs, 80 trays.") });
    await removeVendor(casey, valley);
    // The record keeps the link and names the vendor with "(removed)".
    expect((await view(id)).vendor).toEqual({ id: valley, label: "Valley Growers (removed)", removed: true });
    expect(await vendorNames()).not.toContain("Valley Growers");
    // Saving another field leaves the vendor where it is.
    await tick();
    expect(await editOrder(kale, id, { ...now, dueDate: "2026-12-09" }, await seenOf(id))).toEqual({ changed: true });
    expect((await view(id)).vendor.id).toBe(valley);
    expect((await logOf(id)).at(-1)!.summary).toBe('Changed the order "Spring annuals, first round" (Valley Growers): order by');
    // Moving it to another removed vendor is refused; to one that is there, accepted.
    const closed = (await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Closed Down Nursery"))))[0].id;
    await expect(editOrder(kale, id, { ...now, dueDate: "2026-12-09", vendorId: closed }, await seenOf(id))).rejects.toThrow(
      "Closed Down Nursery has been removed, so it can't be chosen. Choose another vendor.",
    );
    await expect(editOrder(kale, id, { ...now, dueDate: "2026-12-09", vendorId: NO_SUCH_ID }, await seenOf(id))).rejects.toThrow("That vendor could not be found. Choose another vendor.");
    await tick();
    await editOrder(kale, id, { ...now, dueDate: "2026-12-09", vendorId: greenhouse }, await seenOf(id));
    expect((await view(id)).vendor).toEqual({ id: greenhouse, label: "Lee, Acme Greenhouse", removed: false });
    await restoreVendor(casey, valley);
  });

  it("is refused in its own sentence when it was removed meanwhile, cannot be found, or the form cannot be read", async () => {
    const now = current({ what: "Spring annuals, first round", dueDate: "2026-12-09", businessTag: "both", notes: doc("Plugs, 80 trays.") });
    const saw = await seenOf(id);
    await tick();
    await removeOrder(casey, id);
    await expect(editOrder(kale, id, { ...now, what: "Annuals" }, saw)).rejects.toThrow(
      "Casey removed this order deadline while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await restoreOrder(casey, id);
    const GONE = "That order deadline could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editOrder(kale, NO_SUCH_ID, now, saw)).rejects.toThrow(GONE);
    await expect(editOrder(kale, "not-an-id", now, saw)).rejects.toThrow(GONE);
    await expect(editOrder(kale, id, { ...now, what: "Annuals" }, "yesterday")).rejects.toThrow(FORM_UNREADABLE);
    await expect(editOrder(kale, id, { ...now, what: "" }, await seenOf(id))).rejects.toThrow('Fill in "What is being ordered" before saving.');
    await expect(editOrder(karen, id, now, await seenOf(id))).rejects.toThrow("You don't have permission to do that.");
    expect((await view(id)).what).toBe("Spring annuals, first round");
  });
});

describe("removing an order deadline", () => {
  it("hides it from every list without deleting anything, and restoring brings it back", async () => {
    const { id } = await addOrder(kale, form({ what: "Gift cards", dueDate: "2026-12-20", notes: doc("500 to start.") }));
    await removeOrder(casey, id);
    expect(await shown()).not.toContain("Gift cards");
    expect((await asSystem((db) => listOrdersOfVendor(db, roasters, TODAY))).map((order) => order.what)).not.toContain("Gift cards");
    const removed = await row(id);
    expect(removed).toMatchObject({ what: "Gift cards", removedBy: casey.id, updatedBy: casey.id, statusBy: kale.id });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ what: "Gift cards", removedByName: "Casey" });
    // The most recently removed comes first (three others were removed by tests further up).
    expect((await asSystem((db) => listRemovedOrders(db, TODAY))).map((order) => order.what)).toEqual([
      "Gift cards",
      "Confirmed, then removed",
      "Last word",
      "Checked twice",
    ]);
    expect((await asSystem((db) => listRemovedOrders(db, TODAY, 2))).map((order) => order.what)).toEqual(["Gift cards", "Confirmed, then removed"]);
    await removeOrder(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreOrder(kale, id);
    await restoreOrder(kale, id);
    expect(await view(id)).toMatchObject({ what: "Gift cards", notes: doc("500 to start."), removedAt: null, removedByName: null, status: "not_started" });
    expect(await shown()).toContain("Gift cards");
    expect((await asSystem((db) => listRemovedOrders(db, TODAY))).map((order) => order.what)).not.toContain("Gift cards");
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["order.added", 'Added the order "Gift cards" (Red River Roasters)', kale.id],
      ["order.removed", 'Removed the order "Gift cards" (Red River Roasters)', casey.id],
      ["order.restored", 'Restored the order "Gift cards" (Red River Roasters)', kale.id],
    ]);
  });

  it("is for Owners only, and a record that is not there cannot be removed, restored or read", async () => {
    const id = (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.what, "Gift cards"))))[0].id;
    await expect(removeOrder(karen, id)).rejects.toThrow("You don't have permission to do that.");
    await expect(restoreOrder(karen, id)).rejects.toThrow("You don't have permission to do that.");
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removeOrder(kale, bad)).rejects.toThrow("That order deadline could not be found. Reload the page and try again.");
      await expect(restoreOrder(kale, bad)).rejects.toThrow("That order deadline could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadOrder(db, bad, TODAY))).toBeNull();
    }
  });
});

describe("a change to an order deadline that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    // (Added last in this file, so that the lists the tests above count are as they left them.)
    const { id } = await addOrder(kale, form({ what: "Not changed by the database", dueDate: "2027-07-01" }));
    const removed = await addOrder(kale, form({ what: "Stays removed", dueDate: "2027-07-02" }));
    await removeOrder(kale, removed.id);
    const DENIED = "You don't have permission to do that.";
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to an order deadline is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on order_deadlines for each row execute function skip_for_this_test()`));
    try {
      await expect(editOrder(kale, id, form({ what: "Not changed by the database", dueDate: "2027-07-09" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setOrderStatus(kale, id, "submitted")).rejects.toThrow(DENIED);
      await expect(removeOrder(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreOrder(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on order_deadlines`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ dueDate: "2027-07-01", status: "not_started", removedAt: null });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["order.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["order.added", "order.removed"]);
    // With the stand-in gone, the same change goes through.
    expect(await editOrder(kale, id, form({ what: "Not changed by the database", dueDate: "2027-07-09" }), await seenOf(id))).toEqual({ changed: true });
  });
});
