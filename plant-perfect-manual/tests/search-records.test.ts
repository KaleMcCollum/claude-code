import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { milestones, orderDeadlines, payments, quotes, todos, vendors } from "@/db/schema";
import { addMilestone, removeMilestone, tieValue } from "@/lib/milestones";
import { addOrder, removeOrder } from "@/lib/orders";
import { addPayment, removePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote } from "@/lib/quotes";
import type { RichDoc } from "@/lib/richtext";
import { MAX_PER_TYPE, type SearchFilters, type SearchResults, search } from "@/lib/search";
import { archiveSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import { addTodo, removeTodo, restoreTodo, tickTodo } from "@/lib/todos";
import { addVendor, removeVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Search over the operations records: to-dos, quotes, vendors, payments,
 * order deadlines and the milestones of the timeline. Everything in here
 * is made up.
 *
 *   Kind           Words searched                          Date              Section   Business
 *   To-do          title, description                      due (else added)  linked    tag
 *   Quote          project, notes, vendor name + company   received (else added)  linked  tag
 *   Vendor         name, company, handles, notes, phone, email   none        none      tag
 *   Payment        paid to, purpose, the way it was paid   paid on           none      tag
 *   Order deadline what is ordered, notes, vendor          order by          none      tag
 *   Milestone      name                                    the date it shows none      none
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const run = (query: string, filters?: SearchFilters) => asSystem(async (db) => search(db, await loadTree(db), query, filters));
/** A time in the past, a number of minutes after noon (US Central) on November 5, 2026: "newest added first" is then known. */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 5, 18, minutes));

/** What each group found, by the name each kind is listed under. */
const found = (results: SearchResults) => ({
  todos: results.todos.map((hit) => hit.title),
  quotes: results.quotes.map((hit) => hit.project),
  vendors: results.vendors.map((hit) => hit.label),
  payments: results.payments.map((hit) => hit.title),
  orders: results.orders.map((hit) => hit.what),
  milestones: results.milestones.map((hit) => hit.name),
});
const NOTHING = { todos: [], quotes: [], vendors: [], payments: [], orders: [], milestones: [] };

let kale: Actor;
let casey: Actor;
let karen: Actor;
const ids: Record<string, string> = {};
const section: Record<string, string> = {};

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  for (const node of flattenTree(await asSystem((db) => loadTree(db)))) section[node.title] = node.id;

  const blank = { name: "", company: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
  ids.signs = (
    await addVendor(kale, {
      ...blank,
      name: "Sam Ortega",
      company: "Prairie Sign Works",
      phone: "(701) 555-0142",
      email: "sam@example.com",
      handles: "Signs and kumquat banners",
      businessTag: "garden_center",
      notes: doc("Ask about the walnut stain."),
      now: at(1),
    })
  ).id;
  ids.roasters = (await addVendor(casey, { ...blank, company: "Red River Roasters", businessTag: "coffee_shop", now: at(2) })).id;
  ids.pottery = (await addVendor(kale, { ...blank, company: "Old Mill Pottery", handles: "kumquat pots", now: at(3) })).id;
  await removeVendor(kale, ids.pottery);

  ids.grower = (
    await addTodo(kale, {
      title: "Call the kumquat grower",
      description: doc("Ask whether the walnut shelving fits in the cooler"),
      dueDate: "2026-12-04",
      businessTag: "garden_center",
      sectionId: section.Signage,
      now: at(10),
    })
  ).id;
  ids.aprons = (await addTodo(casey, { title: "Order aprons", description: doc("With the kumquat logo on the front"), now: at(11) })).id;
  ids.tasting = (await addTodo(kale, { title: "Kumquat tasting day", now: at(12) })).id;
  await removeTodo(kale, ids.tasting);
  ids.labels = (await addTodo(casey, { title: "Kumquat jam labels", dueDate: "2026-11-20", businessTag: "both", now: at(13) })).id;
  await tickTodo(casey, ids.labels, true);

  ids.fencing = (
    await addQuote(kale, {
      project: "Kumquat grove fencing",
      vendorId: ids.signs,
      amount: "4,200.50",
      receivedOn: "2026-11-20",
      validUntil: "",
      workDate: "2026-12-15",
      businessTag: "garden_center",
      sectionId: section.Construction,
      notes: doc("Includes the walnut gate"),
      now: at(20),
    })
  ).id;
  ids.espresso = (
    await addQuote(casey, {
      project: "Espresso bar",
      vendorId: ids.roasters,
      amount: "",
      receivedOn: "",
      validUntil: "",
      workDate: "",
      businessTag: "coffee_shop",
      sectionId: "",
      now: at(21),
    })
  ).id;
  ids.oldQuote = (
    await addQuote(kale, { project: "Kumquat press", vendorId: ids.signs, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "", now: at(22) })
  ).id;
  await removeQuote(kale, ids.oldQuote);

  ids.deposit = (
    await addPayment(casey, { paidOn: "2026-11-21", vendorId: ids.signs, amount: "1,200", method: "check", purpose: "Kumquat fence deposit", businessTag: "garden_center", quoteId: ids.fencing, now: at(30) })
  ).id;
  ids.permit = (
    await addPayment(kale, { paidOn: "2026-11-25", vendorId: "typed", paidTo: "County kumquat office", amount: "85.50", method: "bank_transfer", purpose: "Permit", businessTag: "both", quoteId: "", now: at(31) })
  ).id;
  ids.oldPayment = (
    await addPayment(kale, { paidOn: "2026-11-26", vendorId: "typed", paidTo: "Kumquat fair", amount: "20", method: "cash", purpose: "", businessTag: "both", quoteId: "", now: at(32) })
  ).id;
  await removePayment(kale, ids.oldPayment);

  ids.seedlings = (
    await addOrder(kale, { vendorId: ids.roasters, what: "Kumquat seedlings", dueDate: "2026-12-10", businessTag: "", notes: doc("In walnut crates"), now: at(40) })
  ).id;
  ids.oldOrder = (await addOrder(kale, { vendorId: ids.roasters, what: "Kumquat syrup", dueDate: "2026-12-11", businessTag: "", now: at(41) })).id;
  await removeOrder(kale, ids.oldOrder);

  ids.planted = (await addMilestone(kale, { name: "Kumquat grove planted", assignedTo: "", tiedTo: "", targetDate: "2027-01-15", now: at(50) })).id;
  ids.fenceUp = (await addMilestone(casey, { name: "Kumquat fence up", assignedTo: "", tiedTo: tieValue("quote", ids.fencing), now: at(51) })).id;
  ids.logo = (await addMilestone(kale, { name: "Kumquat logo chosen", assignedTo: "", tiedTo: tieValue("todo", ids.aprons), now: at(52) })).id;
  ids.oldMilestone = (await addMilestone(kale, { name: "Kumquat stand built", assignedTo: "", tiedTo: "", targetDate: "2026-12-20", now: at(53) })).id;
  await removeMilestone(kale, ids.oldMilestone);
});

describe("search over operations records", () => {
  it("finds each kind, the newest added first, and never one that was removed", async () => {
    const results = await run("kumquat");
    expect(found(results)).toEqual({
      // (A to-do that is done is still found: done is not removed.)
      todos: ["Kumquat jam labels", "Order aprons", "Call the kumquat grower"],
      quotes: ["Kumquat grove fencing"],
      vendors: ["Sam Ortega, Prairie Sign Works"],
      payments: ["$85.50 to County kumquat office", "$1,200.00 to Sam Ortega, Prairie Sign Works"],
      orders: ["Kumquat seedlings"],
      milestones: ["Kumquat logo chosen", "Kumquat fence up", "Kumquat grove planted"],
    });
    expect(results).toMatchObject({ moreTodos: false, moreQuotes: false, moreVendors: false, morePayments: false, moreOrders: false, moreMilestones: false });
    // Removed records stay out until they are restored.
    await restoreTodo(kale, ids.tasting);
    expect(found(await run("kumquat tasting")).todos).toEqual(["Kumquat tasting day"]);
    await removeTodo(kale, ids.tasting);
    expect(found(await run("kumquat tasting"))).toEqual(NOTHING);
  });

  it("hands over what each row shows and where it leads", async () => {
    const results = await run("kumquat");
    expect(results.todos[2]).toEqual({
      id: ids.grower,
      href: `/todo/${ids.grower}`,
      title: "Call the kumquat grower",
      // The words were found in the title: no piece of the description is shown.
      excerpt: null,
      dueDate: "2026-12-04",
      status: "open",
      businessTag: "garden_center",
      createdAt: at(10),
      addedByName: "Kale",
    });
    expect(results.todos[0]).toMatchObject({ title: "Kumquat jam labels", status: "done", dueDate: "2026-11-20", addedByName: "Casey" });
    expect(results.todos[1]).toMatchObject({ title: "Order aprons", excerpt: "With the kumquat logo on the front", dueDate: null, businessTag: null });
    expect(results.quotes[0]).toEqual({
      id: ids.fencing,
      href: `/quotes/${ids.fencing}`,
      project: "Kumquat grove fencing",
      vendor: "Sam Ortega, Prairie Sign Works",
      amount: "$4,200.50",
      status: "requested",
      receivedOn: "2026-11-20",
      excerpt: null,
      businessTag: "garden_center",
      createdAt: at(20),
      addedByName: "Kale",
    });
    expect(results.vendors[0]).toEqual({
      id: ids.signs,
      href: `/vendors/${ids.signs}`,
      label: "Sam Ortega, Prairie Sign Works",
      handles: "Signs and kumquat banners",
      phone: "(701) 555-0142",
      email: "sam@example.com",
      excerpt: null,
      businessTag: "garden_center",
      createdAt: at(1),
      addedByName: "Kale",
    });
    expect(results.payments[1]).toEqual({
      id: ids.deposit,
      href: `/payments/${ids.deposit}`,
      title: "$1,200.00 to Sam Ortega, Prairie Sign Works",
      paidOn: "2026-11-21",
      method: "check",
      purpose: "Kumquat fence deposit",
      excerpt: null,
      businessTag: "garden_center",
      createdAt: at(30),
      addedByName: "Casey",
    });
    expect(results.orders[0]).toEqual({
      id: ids.seedlings,
      href: `/orders/${ids.seedlings}`,
      what: "Kumquat seedlings",
      vendor: "Red River Roasters",
      dueDate: "2026-12-10",
      status: "not_started",
      excerpt: null,
      businessTag: null,
      createdAt: at(40),
      addedByName: "Kale",
    });
    // A milestone leads to its place on the timeline, and shows the date and status it has there:
    // its own, or those of the record it is tied to.
    expect(results.milestones).toEqual([
      { id: ids.logo, href: `/timeline#milestone-${ids.logo}`, name: "Kumquat logo chosen", date: null, statusWords: "Not started", excerpt: null, createdAt: at(52), addedByName: "Kale" },
      { id: ids.fenceUp, href: `/timeline#milestone-${ids.fenceUp}`, name: "Kumquat fence up", date: "2026-12-15", statusWords: "Requested", excerpt: null, createdAt: at(51), addedByName: "Casey" },
      { id: ids.planted, href: `/timeline#milestone-${ids.planted}`, name: "Kumquat grove planted", date: "2027-01-15", statusWords: "Not started", excerpt: null, createdAt: at(50), addedByName: "Kale" },
    ]);
  });

  it("looks in every field its kind is searched by, and the words may be spread over them", async () => {
    // A to-do: title and description.
    expect(found(await run("grower walnut shelving")).todos).toEqual(["Call the kumquat grower"]);
    expect((await run("walnut shelving")).todos[0].excerpt).toBe("Ask whether the walnut shelving fits in the cooler");
    // A quote: project, notes, and its vendor's name and company.
    expect(found(await run("fencing walnut gate")).quotes).toEqual(["Kumquat grove fencing"]);
    expect((await run("walnut gate")).quotes[0].excerpt).toBe("Includes the walnut gate");
    expect(found(await run("fencing prairie")).quotes).toEqual(["Kumquat grove fencing"]);
    expect(found(await run("ortega fencing")).quotes).toEqual(["Kumquat grove fencing"]);
    expect(found(await run("roasters espresso")).quotes).toEqual(["Espresso bar"]);
    // A vendor: name, company, what they handle, notes, phone, email.
    for (const words of ["ortega", "sign works", "banners", "walnut stain", "555-0142", "sam@example.com", "ortega banners stain 0142"]) {
      expect(found(await run(words)).vendors, words).toEqual(["Sam Ortega, Prairie Sign Works"]);
    }
    expect((await run("walnut stain")).vendors[0].excerpt).toBe("Ask about the walnut stain.");
    // A payment: who was paid (a vendor's name or company, or the name typed in), the purpose, and the way it was paid in the words on screen.
    expect(found(await run("prairie deposit")).payments).toEqual(["$1,200.00 to Sam Ortega, Prairie Sign Works"]);
    expect(found(await run("ortega check")).payments).toEqual(["$1,200.00 to Sam Ortega, Prairie Sign Works"]);
    expect(found(await run("county permit")).payments).toEqual(["$85.50 to County kumquat office"]);
    expect(found(await run("bank transfer")).payments).toEqual(["$85.50 to County kumquat office"]);
    // (The stored value of the way it was paid is not what a person reads.)
    expect(found(await run("bank_transfer")).payments).toEqual([]);
    // An order deadline: what is being ordered, notes, and its vendor.
    expect(found(await run("seedlings crates")).orders).toEqual(["Kumquat seedlings"]);
    expect((await run("walnut crates")).orders[0].excerpt).toBe("In walnut crates");
    expect(found(await run("roasters seedlings")).orders).toEqual(["Kumquat seedlings"]);
    // A milestone: its name only (not the record it is tied to).
    expect(found(await run("fence up")).milestones).toEqual(["Kumquat fence up"]);
    expect(found(await run("grove fencing")).milestones).toEqual([]);
    // Every word has to be there, in one record.
    expect(found(await run("kumquat giraffe"))).toEqual(NOTHING);
    expect(found(await run("grower seedlings"))).toEqual(NOTHING);
    // Capitals do not count, and "%" and "_" mean themselves.
    expect(found(await run("KUMQUAT GROWER")).todos).toEqual(["Call the kumquat grower"]);
    expect(found(await run("kumquat%grower"))).toEqual(NOTHING);
    expect(found(await run("kumqu_t"))).toEqual(NOTHING);
  });

  it("does not search amounts", async () => {
    for (const words of ["4,200.50", "4200", "$4,200.50", "420050", "1,200", "$1,200.00", "85.50"]) {
      expect(found(await run(words)), words).toEqual(NOTHING);
    }
  });

  it("a record that points at a removed one is still found, and says so", async () => {
    const blank = { phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const hilltop = await addVendor(kale, { ...blank, name: "Dana Whitfield", company: "Hilltop Clay" });
    const pots = await addQuote(kale, { project: "Clay pot shelving", vendorId: hilltop.id, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "" });
    const saucers = await addOrder(kale, { vendorId: hilltop.id, what: "Terracotta saucers", dueDate: "2026-12-12", businessTag: "" });
    const samples = await addPayment(kale, { paidOn: "2026-11-27", vendorId: hilltop.id, amount: "40", method: "cash", purpose: "Samples", businessTag: "garden_center", quoteId: "" });
    // By the vendor's company, and by the name of the person there.
    for (const words of ["hilltop", "whitfield"]) {
      expect(found(await run(words)), words).toEqual({
        ...NOTHING,
        vendors: ["Dana Whitfield, Hilltop Clay"],
        quotes: ["Clay pot shelving"],
        orders: ["Terracotta saucers"],
        payments: ["$40.00 to Dana Whitfield, Hilltop Clay"],
      });
    }
    await removeVendor(kale, hilltop.id);
    const results = await run("whitfield");
    expect(found(results).vendors).toEqual([]);
    expect(results.quotes.map((hit) => [hit.project, hit.vendor])).toEqual([["Clay pot shelving", "Dana Whitfield, Hilltop Clay (removed)"]]);
    expect(results.orders.map((hit) => [hit.what, hit.vendor])).toEqual([["Terracotta saucers", "Dana Whitfield, Hilltop Clay (removed)"]]);
    expect(results.payments.map((hit) => hit.title)).toEqual(["$40.00 to Dana Whitfield, Hilltop Clay (removed)"]);
    await removeQuote(kale, pots.id);
    await removeOrder(kale, saucers.id);
    await removePayment(kale, samples.id);
    expect(found(await run("hilltop"))).toEqual(NOTHING);
  });

  it("the date filter looks at the day each kind is filed under", async () => {
    // To-dos: the due date; the day it was added when it has none.
    expect(found(await run("kumquat", { from: "2026-12-01", to: "2026-12-05" })).todos).toEqual(["Call the kumquat grower"]);
    expect(found(await run("kumquat", { from: "2026-11-05", to: "2026-11-05" })).todos).toEqual(["Order aprons"]);
    expect(found(await run("kumquat", { to: "2026-11-20" })).todos).toEqual(["Kumquat jam labels", "Order aprons"]);
    expect(found(await run("kumquat", { from: "2026-11-21", to: "2026-12-03" })).todos).toEqual([]);
    // Quotes: the date received; the day it was added when that is empty.
    expect(found(await run("fencing", { from: "2026-11-20", to: "2026-11-20" })).quotes).toEqual(["Kumquat grove fencing"]);
    expect(found(await run("fencing", { from: "2026-11-05", to: "2026-11-19" })).quotes).toEqual([]);
    expect(found(await run("espresso", { from: "2026-11-05", to: "2026-11-05" })).quotes).toEqual(["Espresso bar"]);
    expect(found(await run("espresso", { from: "2026-11-06" })).quotes).toEqual([]);
    // Payments: the day it was paid (not the day it was written down).
    expect(found(await run("kumquat", { from: "2026-11-21", to: "2026-11-24" })).payments).toEqual(["$1,200.00 to Sam Ortega, Prairie Sign Works"]);
    expect(found(await run("kumquat", { from: "2026-11-25" })).payments).toEqual(["$85.50 to County kumquat office"]);
    expect(found(await run("kumquat", { to: "2026-11-20" })).payments).toEqual([]);
    // Order deadlines: the order-by date.
    expect(found(await run("kumquat", { from: "2026-12-10", to: "2026-12-10" })).orders).toEqual(["Kumquat seedlings"]);
    expect(found(await run("kumquat", { to: "2026-12-09" })).orders).toEqual([]);
    expect(found(await run("kumquat", { from: "2026-12-11" })).orders).toEqual([]);
    // Milestones: the date the timeline shows, its own or its tied record's. One with no date is left out.
    expect(found(await run("kumquat", { from: "2026-12-15", to: "2026-12-15" })).milestones).toEqual(["Kumquat fence up"]);
    expect(found(await run("kumquat", { from: "2026-12-16" })).milestones).toEqual(["Kumquat grove planted"]);
    expect(found(await run("kumquat", { to: "2026-12-14" })).milestones).toEqual([]);
    expect(found(await run("kumquat", { from: "2026-01-01", to: "2027-12-31" })).milestones).toEqual(["Kumquat fence up", "Kumquat grove planted"]);
    // Vendors have no date: they are left out while a date is asked for.
    expect(found(await run("kumquat", { from: "2026-01-01" })).vendors).toEqual([]);
    expect(found(await run("kumquat", { to: "2027-12-31" })).vendors).toEqual([]);
  });

  it('"Written by" is who added the record', async () => {
    expect(found(await run("kumquat", { authorId: casey.id }))).toEqual({
      todos: ["Kumquat jam labels", "Order aprons"],
      quotes: [],
      vendors: [],
      payments: ["$1,200.00 to Sam Ortega, Prairie Sign Works"],
      orders: [],
      milestones: ["Kumquat fence up"],
    });
    expect(found(await run("kumquat", { authorId: kale.id }))).toEqual({
      todos: ["Call the kumquat grower"],
      quotes: ["Kumquat grove fencing"],
      vendors: ["Sam Ortega, Prairie Sign Works"],
      payments: ["$85.50 to County kumquat office"],
      orders: ["Kumquat seedlings"],
      milestones: ["Kumquat logo chosen", "Kumquat grove planted"],
    });
    expect(found(await run("kumquat", { authorId: karen.id }))).toEqual(NOTHING);
    expect(found(await run("roasters", { authorId: casey.id })).vendors).toEqual(["Red River Roasters"]);
  });

  it("the section filter finds to-dos and quotes linked to that section or one under it, and leaves the other kinds out", async () => {
    expect(found(await run("kumquat", { sectionId: section.Signage }))).toEqual({ ...NOTHING, todos: ["Call the kumquat grower"] });
    expect(found(await run("kumquat", { sectionId: section.Construction }))).toEqual({ ...NOTHING, quotes: ["Kumquat grove fencing"] });
    // The section above both.
    expect(found(await run("kumquat", { sectionId: section["Facility and Buildout"] }))).toEqual({
      ...NOTHING,
      todos: ["Call the kumquat grower"],
      quotes: ["Kumquat grove fencing"],
    });
    expect(found(await run("kumquat", { sectionId: section.People }))).toEqual(NOTHING);
    expect(found(await run("kumquat", { sectionId: "00000000-0000-4000-8000-000000000000" }))).toEqual(NOTHING);
  });

  it("the business filter looks at each record's tag, where Both counts for each; milestones have none and are left out", async () => {
    expect(found(await run("kumquat", { business: "garden_center" }))).toEqual({
      todos: ["Kumquat jam labels", "Call the kumquat grower"],
      quotes: ["Kumquat grove fencing"],
      vendors: ["Sam Ortega, Prairie Sign Works"],
      payments: ["$85.50 to County kumquat office", "$1,200.00 to Sam Ortega, Prairie Sign Works"],
      // (The order deadline has no business.)
      orders: [],
      milestones: [],
    });
    expect(found(await run("kumquat", { business: "coffee_shop" }))).toEqual({
      ...NOTHING,
      todos: ["Kumquat jam labels"],
      payments: ["$85.50 to County kumquat office"],
    });
    expect(found(await run("kumquat", { business: "both" }))).toEqual({
      ...NOTHING,
      todos: ["Kumquat jam labels"],
      payments: ["$85.50 to County kumquat office"],
    });
    expect(found(await run("roasters", { business: "coffee_shop" }))).toMatchObject({ vendors: ["Red River Roasters"], quotes: ["Espresso bar"], orders: [] });
  });

  it("the filters work together, and an Advisor finds the same records", async () => {
    expect(found(await run("kumquat", { authorId: kale.id, business: "garden_center", from: "2026-12-01", sectionId: section["Facility and Buildout"] }))).toEqual({
      ...NOTHING,
      todos: ["Call the kumquat grower"],
    });
    const asKaren = await asUser(karen.id, async (tx) => search(tx, await loadTree(tx), "kumquat"));
    expect(asKaren).toEqual(await run("kumquat"));
    expect(asKaren.payments.map((hit) => hit.title)).toContain("$1,200.00 to Sam Ortega, Prairie Sign Works");
  });

  it("a to-do or a quote linked to a subsection that was archived stays under the section above it", async () => {
    await archiveSection(kale, section.Signage);
    try {
      expect(found(await run("kumquat", { sectionId: section["Facility and Buildout"] })).todos).toEqual(["Call the kumquat grower"]);
      // The archived section itself can no longer be asked for.
      expect(found(await run("kumquat", { sectionId: section.Signage }))).toEqual(NOTHING);
    } finally {
      await restoreSection(kale, section.Signage);
    }
  });
});

describe("search with very many matching records", () => {
  it(`shows the ${MAX_PER_TYPE} newest of each kind and says there are more`, async () => {
    const many = MAX_PER_TYPE + 2;
    const when = (i: number) => new Date(Date.UTC(2026, 10, 6, 18, 0, i));
    const who = { createdBy: kale.id, updatedBy: kale.id };
    await asSystem(async (db) => {
      const numbers = Array.from({ length: many }, (_, i) => i);
      await db.insert(todos).values(numbers.map((i) => ({ title: `Zebragrass bed ${i}`, createdAt: when(i), updatedAt: when(i), ...who })));
      await db.insert(vendors).values(numbers.map((i) => ({ company: `Zebragrass farm ${i}`, createdAt: when(i), updatedAt: when(i), ...who })));
      await db
        .insert(quotes)
        .values(numbers.map((i) => ({ project: `Zebragrass border ${i}`, vendorId: ids.signs, businessTag: "both" as const, createdAt: when(i), updatedAt: when(i), ...who })));
      await db.insert(payments).values(
        numbers.map((i) => ({ paidOn: "2026-11-06", paidTo: `Zebragrass club ${i}`, amountCents: BigInt(100), method: "cash" as const, businessTag: "both" as const, createdAt: when(i), updatedAt: when(i), ...who })),
      );
      await db.insert(orderDeadlines).values(numbers.map((i) => ({ vendorId: ids.signs, what: `Zebragrass plugs ${i}`, dueDate: "2026-12-01", createdAt: when(i), updatedAt: when(i), ...who })));
      await db
        .insert(milestones)
        .values(numbers.map((i) => ({ name: `Zebragrass row ${i}`, targetDate: "2027-01-01", status: "not_started" as const, createdAt: when(i), updatedAt: when(i), ...who })));
    });
    const results = await run("zebragrass");
    expect(Object.values(found(results)).map((names) => names.length)).toEqual([50, 50, 50, 50, 50, 50]);
    expect(results).toMatchObject({ moreTodos: true, moreQuotes: true, moreVendors: true, morePayments: true, moreOrders: true, moreMilestones: true });
    // The newest are the ones kept.
    expect([results.todos[0].title, results.todos[49].title]).toEqual(["Zebragrass bed 51", "Zebragrass bed 2"]);
    expect([results.quotes[0].project, results.vendors[0].label, results.payments[0].title, results.orders[0].what, results.milestones[0].name]).toEqual([
      "Zebragrass border 51",
      "Zebragrass farm 51",
      "$1.00 to Zebragrass club 51",
      "Zebragrass plugs 51",
      "Zebragrass row 51",
    ]);
    expect([results.milestones[49].name, results.payments[49].title]).toEqual(["Zebragrass row 2", "$1.00 to Zebragrass club 2"]);
    // Exactly as many as fit: nothing more to say.
    const fewer = await run("zebragrass 51");
    expect(Object.values(found(fewer)).map((names) => names.length)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(fewer).toMatchObject({ moreTodos: false, moreQuotes: false, moreVendors: false, morePayments: false, moreOrders: false, moreMilestones: false });
  });
});
