import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { loadHomeBlock } from "@/lib/home-blocks";
import { addOrder, setOrderStatus } from "@/lib/orders";
import { addPayment, removePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote } from "@/lib/quotes";
import { loadRecordsHomes } from "@/lib/records";
import { flattenTree, loadTree, renameSection } from "@/lib/sections";
import { addVendor, removeVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * A home section's page shows the first rows of its list between Official
 * and Discussion (7.1 Vendor Contacts the vendors, 7.2 Order Deadlines the
 * order deadlines, 8.2 Quotes the quotes, 8.3 Payments Log the payments).
 * The block is there also while the list is empty, so the first record can
 * be added from it.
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
  });

  it("a section that is not a home has none, and neither has the home of a list that is not built yet", async () => {
    const wages = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Wages")!;
    expect(await block(wages.id)).toBeNull();
    expect(await block("00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await block("not-an-id")).toBeNull();
    expect(await block(home.timeline)).toBeNull();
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
  });
});
