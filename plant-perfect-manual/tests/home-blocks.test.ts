import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { linkDocumentToSection, loadDocument, recordDocument, removeDocument, restoreDocument, takeOffDocument } from "@/lib/documents";
import { loadHomeBlock, loadLinkedRecords } from "@/lib/home-blocks";
import { addMilestone, removeMilestone, setMilestoneStatus, tieValue } from "@/lib/milestones";
import { addOrder, setOrderStatus } from "@/lib/orders";
import { addPayment, removePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote, setQuoteStatus } from "@/lib/quotes";
import { loadRecordsHomes } from "@/lib/records";
import { archiveSection, flattenTree, loadTree, renameSection, restoreSection } from "@/lib/sections";
import { addTodo, removeTodo, tickTodo } from "@/lib/todos";
import { addVendor, removeVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * A home section's page shows the first rows of its list between Official
 * and Discussion (7.1 Vendor Contacts the vendors, 7.2 Order Deadlines the
 * order deadlines, 8.2 Quotes the quotes, 8.3 Payments Log the payments,
 * 10 Opening Timeline the milestones still to come). The block is there
 * also while the list is empty, so the first record can be added from it.
 *
 * Any section also shows the records linked to it ("Linked records"): its
 * to-dos that are not done, its quotes and the documents linked to it,
 * and nothing at all when nothing is linked.
 */

const TODAY = "2026-11-30";
const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
const block = (sectionId: string) => asSystem((db) => loadHomeBlock(db, sectionId, TODAY));

let kale: Actor;
let home: Record<"vendors" | "orders" | "quotes" | "payments" | "timeline", string>;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  const homes = await asSystem((db) => loadRecordsHomes(db));
  home = {
    vendors: homes.byKind.get("vendors")!,
    orders: homes.byKind.get("orders")!,
    quotes: homes.byKind.get("quotes")!,
    payments: homes.byKind.get("payments")!,
    timeline: homes.byKind.get("timeline")!,
  };
});

describe("what a home section's page shows of its list", () => {
  it("an empty list still has its block, with one sentence and the way to the full list", async () => {
    expect(await block(home.vendors)).toEqual({ kind: "vendors", label: "Vendors", path: "/vendors", rows: [], more: false, emptyText: "No vendors yet." });
    expect(await block(home.orders)).toEqual({
      kind: "orders",
      label: "Order deadlines",
      path: "/orders",
      rows: [],
      more: false,
      emptyText: "No order deadlines yet.",
    });
    expect(await block(home.quotes)).toEqual({ kind: "quotes", label: "Quotes", path: "/quotes", rows: [], more: false, emptyText: "No quotes yet." });
    expect(await block(home.payments)).toEqual({ kind: "payments", label: "Payments", path: "/payments", rows: [], more: false, emptyText: "No payments yet." });
    expect(await block(home.timeline)).toEqual({ kind: "timeline", label: "Timeline", path: "/timeline", rows: [], more: false, emptyText: "No milestones yet." });
  });

  it("a section that is not a home has none", async () => {
    const wages = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Wages")!;
    expect(await block(wages.id)).toBeNull();
    expect(await block("00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await block("not-an-id")).toBeNull();
  });

  it("the vendors block shows the first five, A to Z, and says when there are more", async () => {
    const ids: string[] = [];
    for (const company of ["Prairie Sign Works", "Acme Greenhouse", "Red River Roasters", "Northside Electric", "Dakota Seed Co."]) {
      ids.push((await addVendor(kale, { ...blank, company })).id);
    }
    let shown = await block(home.vendors);
    expect(shown).toMatchObject({ kind: "vendors", more: false });
    expect(shown!.rows.map((row) => (row as { label: string }).label)).toEqual([
      "Acme Greenhouse",
      "Dakota Seed Co.",
      "Northside Electric",
      "Prairie Sign Works",
      "Red River Roasters",
    ]);
    await addVendor(kale, { ...blank, company: "Valley Growers" });
    const removed = await addVendor(kale, { ...blank, company: "Aardvark Supply" });
    await removeVendor(kale, removed.id);
    shown = await block(home.vendors);
    expect(shown!.more).toBe(true);
    expect(shown!.rows).toHaveLength(5);
    expect((shown!.rows[0] as { label: string }).label).toBe("Acme Greenhouse");
  });

  it("the order deadlines block shows what is not Confirmed yet, overdue first", async () => {
    const vendor = (await addVendor(kale, { ...blank, company: "Old Mill Pottery" })).id;
    const order = (what: string, dueDate: string) => addOrder(kale, { vendorId: vendor, what, dueDate, businessTag: "" });
    const done = await order("Seed potatoes", "2026-11-01");
    await setOrderStatus(kale, done.id, "confirmed");
    // Everything there is has been confirmed: say so, rather than "none yet".
    expect(await block(home.orders)).toMatchObject({
      rows: [],
      more: false,
      emptyText: "No order deadlines are waiting. The confirmed ones are in the full list.",
    });

    await order("Spring annuals", "2026-12-10");
    await order("Poinsettias", "2026-11-20");
    const shown = (await block(home.orders))!;
    expect(shown.kind).toBe("orders");
    expect(shown.rows.map((row) => [(row as { what: string }).what, (row as { overdue: boolean }).overdue])).toEqual([
      ["Poinsettias", true],
      ["Spring annuals", false],
    ]);
    for (const what of ["One", "Two", "Three", "Four"]) await order(what, "2026-12-20");
    expect(await block(home.orders)).toMatchObject({ more: true, rows: { length: 5 } });
  });

  it("the quotes block shows the newest five, and the payments block the five with the newest payment date", async () => {
    const vendor = (await addVendor(kale, { ...blank, company: "Lakeside Paving" })).id;
    const minutes = (n: number) => new Date(Date.UTC(2026, 10, 2, 18, n));
    const quote = (project: string, n: number) =>
      addQuote(kale, { project, vendorId: vendor, amount: `${n}00`, receivedOn: "", validUntil: "", workDate: "", businessTag: "garden_center", sectionId: "", now: minutes(n) });
    const first = await quote("Parking lot striping", 1);
    await quote("Loading dock door", 2);
    let quotes = (await block(home.quotes))!;
    expect(quotes).toMatchObject({ kind: "quotes", label: "Quotes", path: "/quotes", more: false });
    expect(quotes.rows.map((row) => [(row as { project: string }).project, (row as { amount: string }).amount])).toEqual([
      ["Loading dock door", "$200.00"],
      ["Parking lot striping", "$100.00"],
    ]);
    for (const [n, project] of ["Awning", "Fence", "Greenhouse fan", "Sign"].entries()) await quote(project, n + 3);
    const removed = await quote("Removed at once", 9);
    await removeQuote(kale, removed.id);
    quotes = (await block(home.quotes))!;
    expect(quotes.more).toBe(true);
    expect(quotes.rows.map((row) => (row as { project: string }).project)).toEqual(["Sign", "Greenhouse fan", "Fence", "Awning", "Loading dock door"]);

    const pay = (paidOn: string, amount: string, n: number) =>
      addPayment(kale, { paidOn, vendorId: vendor, amount, method: "check", purpose: "", businessTag: "coffee_shop", quoteId: first.id, now: minutes(n) });
    await pay("2026-11-10", "50", 1);
    await pay("2026-12-01", "75", 2);
    let payments = (await block(home.payments))!;
    expect(payments).toMatchObject({ kind: "payments", label: "Payments", path: "/payments", more: false });
    expect(payments.rows.map((row) => [(row as { paidOn: string }).paidOn, (row as { amount: string }).amount])).toEqual([
      ["2026-12-01", "$75.00"],
      ["2026-11-10", "$50.00"],
    ]);
    for (const [n, day] of ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"].entries()) await pay(day, "10", n + 3);
    const gone = await pay("2026-12-24", "999", 9);
    await removePayment(kale, gone.id);
    payments = (await block(home.payments))!;
    expect(payments.more).toBe(true);
    expect(payments.rows.map((row) => (row as { paidOn: string }).paidOn)).toEqual(["2026-12-01", "2026-11-10", "2026-10-04", "2026-10-03", "2026-10-02"]);
  });

  it("the timeline block shows the milestones still to come, what is overdue first, and says so when all are behind", async () => {
    const own = (name: string, targetDate: string, status = "not_started") => addMilestone(kale, { name, assignedTo: "", tiedTo: "", targetDate, status });
    const signed = await own("Lease signed", "2026-10-01", "done");
    // Everything there is has been done: say so, rather than "none yet".
    expect(await block(home.timeline)).toMatchObject({
      kind: "timeline",
      rows: [],
      more: false,
      emptyText: "No milestones are still to come. The ones that are done are in the full list.",
    });
    await own("Doors open", "2027-03-01");
    const late = await own("Permit filed", "2026-11-18");
    const todo = await addTodo(kale, { title: "Pick a grand opening band" });
    await addMilestone(kale, { name: "Band booked", assignedTo: "", tiedTo: tieValue("todo", todo.id) });
    const names = async () => (await block(home.timeline))!.rows.map((row) => [(row as { name: string }).name, (row as { state: string }).state]);
    expect(await names()).toEqual([
      ["Permit filed", "overdue"],
      ["Doors open", "ahead"],
      ["Band booked", "no_date"],
    ]);
    expect((await block(home.timeline))!.rows[0]).toMatchObject({ lateWords: "Overdue, was due Nov 18", statusWords: "Not started" });
    // Done, it leaves the block; a removed one is not in it either.
    await setMilestoneStatus(kale, late.id, "done");
    const gone = await own("Removed at once", "2026-12-01");
    await removeMilestone(kale, gone.id);
    expect(await names()).toEqual([
      ["Doors open", "ahead"],
      ["Band booked", "no_date"],
    ]);
    for (const [n, name] of ["Staff hired", "Soil delivered", "Plants in", "Signs up"].entries()) await own(name, `2026-12-0${n + 1}`);
    const shown = (await block(home.timeline))!;
    expect(shown).toMatchObject({ kind: "timeline", label: "Timeline", path: "/timeline", more: true });
    expect(shown.rows.map((row) => (row as { name: string }).name)).toEqual(["Staff hired", "Soil delivered", "Plants in", "Signs up", "Doors open"]);
    await removeMilestone(kale, signed.id);
  });

  it("stays with its section through a rename, and an Advisor sees it too", async () => {
    await renameSection(kale, home.vendors, "Suppliers");
    expect((await block(home.vendors))!.kind).toBe("vendors");
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const seen = await asUser(karen.id, (tx) => loadHomeBlock(tx, home.orders, TODAY));
    expect(seen).toMatchObject({ kind: "orders", label: "Order deadlines", path: "/orders", more: true });
    await renameSection(kale, home.payments, "Money out");
    const paid = await asUser(karen.id, (tx) => loadHomeBlock(tx, home.payments, TODAY));
    // An Advisor reads the amounts.
    expect(paid).toMatchObject({ kind: "payments", more: true, rows: [{ amount: "$75.00" }, {}, {}, {}, {}] });
    expect(await asUser(karen.id, (tx) => loadHomeBlock(tx, home.quotes, TODAY))).toMatchObject({ kind: "quotes", rows: { length: 5 } });
    expect(await asUser(karen.id, (tx) => loadHomeBlock(tx, home.timeline, TODAY))).toMatchObject({ kind: "timeline", rows: { length: 5 }, more: true });
  });
});

describe("the records linked to a section", () => {
  const linked = (sectionId: string, limit?: number) => asSystem((db) => loadLinkedRecords(db, sectionId, TODAY, limit));
  let signage: string;
  let facility: string;
  let construction: string;
  let vendor: string;
  const quote = (project: string, sectionId: string, n: number) =>
    addQuote(kale, { project, vendorId: vendor, amount: "", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId, now: new Date(Date.UTC(2026, 10, 3, 18, n)) });

  beforeAll(async () => {
    const tree = flattenTree(await asSystem((db) => loadTree(db)));
    signage = tree.find((node) => node.title === "Signage")!.id;
    facility = tree.find((node) => node.title === "Facility and Buildout")!.id;
    construction = tree.find((node) => node.title === "Construction")!.id;
    vendor = (await addVendor(kale, { ...blank, company: "Prairie Sign Works" })).id;
  });

  it("a section with nothing linked to it has none at all", async () => {
    expect(await linked(signage)).toBeNull();
    expect(await linked(home.quotes)).toBeNull();
    expect(await linked("not-an-id")).toBeNull();
    expect(await linked("00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("shows its to-dos that are not done, by due date, and its quotes, newest first", async () => {
    const later = await addTodo(kale, { title: "Hang the road sign", dueDate: "2026-12-10", sectionId: signage });
    await addTodo(kale, { title: "Order sign brackets", dueDate: "2026-11-20", sectionId: signage });
    const finished = await addTodo(kale, { title: "Measure the sign post", sectionId: signage, status: "done" });
    const dropped = await addTodo(kale, { title: "Neon sign idea", sectionId: signage });
    await removeTodo(kale, dropped.id);
    await quote("Road sign", signage, 1);
    const second = await quote("Window lettering", signage, 2);
    const removed = await quote("Banner", signage, 3);
    await removeQuote(kale, removed.id);
    // Linked to the section above, and to another one: not this section's.
    await addTodo(kale, { title: "Walk the building", sectionId: facility });
    await quote("Concrete pad", construction, 4);

    const shown = (await linked(signage))!;
    expect(shown.todos.map((todo) => [todo.title, todo.overdue])).toEqual([
      ["Order sign brackets", true],
      ["Hang the road sign", false],
    ]);
    expect(shown.quotes.map((found) => found.project)).toEqual(["Window lettering", "Road sign"]);
    expect([shown.moreTodos, shown.moreQuotes]).toEqual([false, false]);
    // A quote stays whatever its status; a to-do leaves when it is ticked, and comes back when it is unticked.
    await setQuoteStatus(kale, second.id, "declined");
    await tickTodo(kale, later.id, true);
    expect(await linked(signage)).toMatchObject({ todos: [{ title: "Order sign brackets" }], quotes: [{ project: "Window lettering", status: "declined" }, { project: "Road sign" }] });
    await tickTodo(kale, later.id, false);
    await tickTodo(kale, finished.id, false);
    expect((await linked(signage))!.todos.map((todo) => todo.title)).toEqual(["Order sign brackets", "Hang the road sign", "Measure the sign post"]);
    // Only what is linked to this very section, not to the ones under it.
    expect(await linked(facility)).toMatchObject({ todos: [{ title: "Walk the building" }], quotes: [] });
    expect(await linked(construction)).toMatchObject({ todos: [], quotes: [{ project: "Concrete pad" }] });
  });

  it("stops at a number of rows and says there are more; a home section can have linked records too; an Advisor sees them", async () => {
    expect(await linked(signage, 1)).toMatchObject({ todos: [{ title: "Order sign brackets" }], moreTodos: true, quotes: [{ project: "Window lettering" }], moreQuotes: true });
    expect(await linked(signage, 3)).toMatchObject({ moreTodos: false, moreQuotes: false });
    await addTodo(kale, { title: "Tidy the quotes page", sectionId: home.quotes });
    expect(await linked(home.quotes)).toMatchObject({ todos: [{ title: "Tidy the quotes page" }], quotes: [] });
    const karen = await asSystem(async (db) => (await db.query.users.findMany()).find((user) => user.name === "Karen")!);
    const seen = await asUser(karen.id, (tx) => loadLinkedRecords(tx, signage, TODAY));
    expect(seen!.todos).toHaveLength(3);
    expect(seen!.quotes).toHaveLength(2);
  });

  it("shows the documents linked to it, A to Z; a document alone is enough for the block to be there", async () => {
    const upload = async (name: string, bytes: Uint8Array) => (await recordDocument(kale, { key: await storeFile(bytes), name })).id;
    const offices = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Offices and Finishing")!.id;
    expect(await linked(offices)).toBeNull();
    const plan = await upload("Office floor plan.pdf", sampleFile.pdf("plan"));
    const paint = await upload("paint colours.jpg", sampleFile.jpeg("paint"));
    const lights = await upload("Lighting quote.pdf", sampleFile.pdf("lights"));
    // In the library but linked to no section, or to another one: not this section's.
    await upload("Unfiled.pdf", sampleFile.pdf("unfiled"));
    for (const id of [plan, paint, lights]) await linkDocumentToSection(kale, id, offices);
    await linkDocumentToSection(kale, lights, construction);
    expect(await linked(offices)).toEqual({ todos: [], moreTodos: false, quotes: [], moreQuotes: false, documents: expect.any(Array), moreDocuments: false });
    const names = async (sectionId: string, limit?: number) => (await linked(sectionId, limit))?.documents.map((document) => document.name);
    expect(await names(offices)).toEqual(["Lighting quote.pdf", "Office floor plan.pdf", "paint colours.jpg"]);
    expect((await linked(offices))!.documents[0]).toMatchObject({ id: lights, kindWords: "PDF", viewable: true, uploadedByName: "Kale", path: `/documents/${lights}`, filePath: `/documents/${lights}/file` });
    expect(await names(construction)).toEqual(["Lighting quote.pdf"]);
    // Only what is linked to this very section, not to the ones under it.
    expect(await names(facility)).toEqual([]);
    // Beside the to-dos and quotes of a section that has them.
    await linkDocumentToSection(kale, plan, signage);
    expect(await linked(signage)).toMatchObject({ todos: { length: 3 }, quotes: { length: 2 }, documents: [{ name: "Office floor plan.pdf" }], moreDocuments: false });
    // Stops at the limit and says there are more.
    expect(await linked(offices, 2)).toMatchObject({ documents: [{ name: "Lighting quote.pdf" }, { name: "Office floor plan.pdf" }], moreDocuments: true });
    expect(await linked(offices, 3)).toMatchObject({ documents: { length: 3 }, moreDocuments: false });
    // A removed document leaves, and comes back restored; one that is taken off is gone, and with the last one the block.
    await removeDocument(kale, paint);
    expect(await names(offices)).toEqual(["Lighting quote.pdf", "Office floor plan.pdf"]);
    await restoreDocument(kale, paint);
    expect(await names(offices)).toEqual(["Lighting quote.pdf", "Office floor plan.pdf", "paint colours.jpg"]);
    for (const id of [plan, paint, lights]) {
      const view = (await asSystem((db) => loadDocument(db, id)))!;
      await takeOffDocument(kale, view.sections.find((section) => section.id === offices)!.linkId);
    }
    expect(await linked(offices)).toBeNull();
    // An Advisor sees a section's documents.
    const karen = await asSystem(async (db) => (await db.query.users.findMany()).find((user) => user.name === "Karen")!);
    expect((await asUser(karen.id, (tx) => loadLinkedRecords(tx, signage, TODAY)))!.documents).toHaveLength(1);
  });

  it("a section that was archived keeps its records linked, and shows them again when it is restored", async () => {
    await archiveSection(kale, signage);
    try {
      // (An archived section has no page; the reader still answers for its id.)
      expect((await linked(signage))!.todos[0].section).toMatchObject({ label: "Signage (archived)", archived: true });
    } finally {
      await restoreSection(kale, signage);
    }
    expect((await linked(signage))!.todos[0].section).toMatchObject({ archived: false });
  });
});
