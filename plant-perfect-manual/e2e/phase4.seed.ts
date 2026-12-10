/**
 * Test-only starting data for e2e/phase4.cjs. scripts/run-e2e.sh runs this
 * on the brand-new test database before the app starts.
 *
 * Everything here is made up: the vendors, what is ordered, the phone
 * numbers (555 numbers) and the addresses (example.com).
 *
 * The browser test needs vendors and order deadlines that were added days
 * or weeks ago, an order deadline that is already overdue, a vendor that
 * was removed after an order was made with it, and enough rows that a home
 * section's page shows only the first five. The app has no way to add a
 * record in the past, and must not get one, so they are put in here
 * through the same rules the app uses (addVendor, addOrder), with a `now`
 * in the past. What was removed, was removed through the app's rule too,
 * at the real time.
 *
 * The database refuses records dated in the past when they come through
 * the app's own (limited) access. This script has full access to the
 * brand-new test database, so it switches that rule off while it adds
 * these records and back on before it finishes: the app under test runs
 * with the rule on.
 *
 * Each slice of Phase 4 adds what its part of the browser test needs
 * (slice 1: vendors and order deadlines; slice 2: quotes and payments,
 * among them two quotes for one project, a quote whose vendor was removed
 * and whose manual section was archived afterwards, a payment to someone
 * who is not a vendor, and one quote and one payment that were removed).
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { asSystem, closeDb } from "../src/db/client";
import { roles, systemFlags, users } from "../src/db/schema";
import { addOrder, removeOrder } from "../src/lib/orders";
import { addPayment, removePayment } from "../src/lib/payments";
import type { Actor } from "../src/lib/permissions";
import { addQuote, removeQuote, setQuoteStatus } from "../src/lib/quotes";
import type { RichDoc } from "../src/lib/richtext";
import { archiveSection, flattenTree, loadTree } from "../src/lib/sections";
import { addDays, centralDateKey } from "../src/lib/time";
import { addVendor, removeVendor } from "../src/lib/vendors";

const DAY_MS = 24 * 60 * 60 * 1000;

const doc = (...paragraphs: string[]): RichDoc => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

async function actorFor(email: string): Promise<Actor> {
  const [row] = await asSystem((db) =>
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        roleKey: users.roleKey,
        roleName: roles.name,
        permissions: roles.permissions,
      })
      .from(users)
      .innerJoin(roles, eq(roles.key, users.roleKey))
      .where(eq(users.email, email)),
  );
  if (!row) throw new Error(`The test database has no user ${email} (check SEED_OWNERS).`);
  return row;
}

/** A vendor with nothing filled in but what is given. */
const vendor = (fields: {
  name?: string;
  company?: string;
  phone?: string;
  email?: string;
  handles?: string;
  businessTag?: string;
  lastContacted?: string;
  notes?: RichDoc;
}) => ({
  name: fields.name ?? "",
  company: fields.company ?? "",
  phone: fields.phone ?? "",
  email: fields.email ?? "",
  handles: fields.handles ?? "",
  businessTag: fields.businessTag ?? "",
  lastContacted: fields.lastContacted ?? "",
  notes: fields.notes ?? null,
});

async function main() {
  // Opening the database creates it, with the starting sections and owners.
  const kale = await actorFor("kale@example.com");
  const casey = await actorFor("casey@example.com");
  // The moment and the day (US Central) everything below is counted from.
  // The browser test reads both back, so the two can never disagree about
  // what "today" and "21 days ago" were.
  const startedAt = Date.now();
  const daysAgo = (days: number) => new Date(startedAt - days * DAY_MS);
  const today = centralDateKey(new Date(startedAt));
  const day = (offset: number) => addDays(today, offset);

  // The manual sections quotes are linked to, found by their numbers in the
  // brand-new manual (5 Facility and Buildout and what is under it).
  const tree = await asSystem((db) => loadTree(db));
  const sectionId = (number: string) => {
    const node = flattenTree(tree).find((candidate) => candidate.number === number);
    if (!node) throw new Error(`The test database has no section ${number}.`);
    return node.id;
  };

  await asSystem((db) => db.insert(systemFlags).values({ key: "allow_set_time", value: true }).onConflictDoNothing());
  let oldMill: string;
  let paperCups: string;
  let patioWiring: string;
  let snowRemoval: string;
  let sampleCups: string;
  try {
    // ---- Vendors. On screen they are listed A to Z by company, then name.
    const prairie = await addVendor(kale, {
      ...vendor({
        name: "Dana Whitfield",
        company: "Prairie Sign Works",
        phone: "(701) 555-0142",
        email: "dana@example.com",
        handles: "Outdoor signs and banners",
        businessTag: "both",
        lastContacted: day(-6),
        notes: doc("Made the roadside sign.  Slow in December -- call, do not email."),
      }),
      now: daysAgo(21),
    });
    const roasters = await addVendor(casey, {
      ...vendor({
        company: "Red River Roasters",
        phone: "701-555-0177",
        email: "orders@example.com",
        handles: "Coffee beans, weekly delivery",
        businessTag: "coffee_shop",
      }),
      now: daysAgo(18),
    });
    const electric = await addVendor(kale, {
      ...vendor({
        name: "Sam Ortega",
        company: "Northside Electric",
        phone: "701.555.0119 ext 4",
        handles: "Wiring and outdoor lighting",
        businessTag: "garden_center",
      }),
      now: daysAgo(15),
    });
    // A person with no company, and a phone "number" that cannot be called.
    const mike = await addVendor(kale, {
      ...vendor({ name: "Mike", phone: "ask at the counter", handles: "Snow removal" }),
      now: daysAgo(12),
    });
    const greenhouse = await addVendor(casey, {
      ...vendor({
        company: "Valley Greenhouse Supply",
        phone: "+1 701 555 0164",
        email: "sales@example.com",
        handles: "Annuals, perennials and hanging baskets",
        businessTag: "garden_center",
      }),
      now: daysAgo(10),
    });
    const paper = await addVendor(casey, {
      ...vendor({
        name: "Lena Brandt",
        company: "Brandt Paper Goods",
        phone: "701 555 0188",
        handles: "Cups, lids and napkins",
        businessTag: "coffee_shop",
      }),
      now: daysAgo(9),
    });
    const pottery = await addVendor(kale, {
      ...vendor({ company: "Old Mill Pottery", handles: "Clay pots" }),
      now: daysAgo(30),
    });
    oldMill = pottery.id;

    // ---- Order deadlines. Overdue ones first on screen, then soonest first.
    const order = (
      who: Actor,
      vendorId: string,
      what: string,
      dueDate: string,
      more: { status?: string; businessTag?: string; notes?: RichDoc; added: number },
    ) =>
      addOrder(who, {
        vendorId,
        what,
        dueDate,
        status: more.status ?? "not_started",
        businessTag: more.businessTag ?? "",
        notes: more.notes ?? null,
        now: daysAgo(more.added),
      });
    // Not started, and the day has passed: overdue.
    await order(casey, roasters.id, "Coffee beans for opening week", day(-8), { businessTag: "coffee_shop", added: 16 });
    await order(kale, greenhouse.id, "Hanging baskets", day(-2), { businessTag: "garden_center", added: 9 });
    // Submitted in time: its day has passed, and it is not overdue.
    await order(kale, greenhouse.id, "Seed potatoes", day(-3), { status: "submitted", added: 8 });
    // Its vendor is removed further down: the order keeps the link.
    await order(kale, pottery.id, "Clay pots for the patio", day(5), { added: 20 });
    await order(kale, greenhouse.id, "Spring annuals", day(12), {
      businessTag: "garden_center",
      notes: doc("Half flats of petunias and marigolds.", "Ask for the same mix as last year."),
      added: 7,
    });
    await order(casey, electric.id, "Patio string lights", day(30), { status: "submitted", added: 6 });
    // Confirmed: under the fold below the list.
    await order(kale, prairie.id, "Opening banner", day(-10), { status: "confirmed", added: 19 });
    const cups = await order(casey, paper.id, "Paper cups, first order", day(3), { businessTag: "coffee_shop", added: 5 });
    paperCups = cups.id;

    // ---- Quotes. On screen the one added last is first.
    const quote = (
      who: Actor,
      vendorId: string,
      project: string,
      more: {
        amount?: string;
        receivedOn?: string;
        validUntil?: string;
        workDate?: string;
        status?: string;
        businessTag: string;
        sectionId?: string;
        notes?: RichDoc;
        added: number;
      },
    ) =>
      addQuote(who, {
        project,
        vendorId,
        amount: more.amount ?? "",
        receivedOn: more.receivedOn ?? "",
        validUntil: more.validUntil ?? "",
        workDate: more.workDate ?? "",
        status: more.status ?? "requested",
        businessTag: more.businessTag,
        sectionId: more.sectionId ?? "",
        notes: more.notes ?? null,
        now: daysAgo(more.added),
      });
    // Its vendor is removed and its section archived further down: the quote keeps both links.
    const planters = await quote(kale, pottery.id, "Clay planters for the entrance", {
      amount: "640",
      receivedOn: day(-24),
      status: "received",
      businessTag: "garden_center",
      sectionId: sectionId("5.3"),
      added: 25,
    });
    // Set to Approved further down, by the other Owner. Two payments have been made for it.
    const wiring = await quote(kale, electric.id, "Patio wiring", {
      amount: "4200.5",
      receivedOn: day(-13),
      validUntil: day(20),
      workDate: day(25),
      status: "received",
      businessTag: "garden_center",
      sectionId: sectionId("5.1"),
      notes: doc("Includes trenching to the pergola.", "Half up front, half on completion."),
      added: 14,
    });
    patioWiring = wiring.id;
    // Two quotes for one project. The second was typed with other capitals: it is the same project.
    await quote(casey, prairie.id, "Lighted sign for the coffee window", {
      amount: "$1,850.00",
      receivedOn: day(-11),
      validUntil: day(9),
      status: "received",
      businessTag: "coffee_shop",
      sectionId: sectionId("5.2"),
      notes: doc("LED letters, warm white.  Includes the timer."),
      added: 12,
    });
    await quote(kale, electric.id, "Lighted Sign for the Coffee Window", {
      amount: "2,140",
      receivedOn: day(-9),
      validUntil: day(-1),
      workDate: day(16),
      status: "received",
      businessTag: "coffee_shop",
      added: 11,
    });
    // Asked for, and not in yet: no amount, no dates.
    await quote(casey, greenhouse.id, "Spring hanging baskets, 60", { businessTag: "garden_center", added: 10 });
    await quote(casey, paper.id, "Paper cups, 10 cases", {
      amount: "486",
      receivedOn: day(-8),
      status: "declined",
      businessTag: "coffee_shop",
      added: 8,
    });
    // Removed further down: a payment made for it keeps the link.
    const snow = await quote(kale, mike.id, "Snow removal, whole season", {
      amount: "1500",
      status: "received",
      businessTag: "both",
      added: 6,
    });
    snowRemoval = snow.id;

    // ---- Payments. On screen the newest payment date is first.
    const payment = (
      who: Actor,
      paidTo: { vendorId: string } | { typed: string },
      amount: string,
      paidOn: string,
      more: { method: string; purpose?: string; businessTag: string; quoteId?: string; added: number },
    ) =>
      addPayment(who, {
        paidOn,
        vendorId: "vendorId" in paidTo ? paidTo.vendorId : "typed",
        paidTo: "typed" in paidTo ? paidTo.typed : "",
        amount,
        method: more.method,
        purpose: more.purpose ?? "",
        businessTag: more.businessTag,
        quoteId: more.quoteId ?? "",
        now: daysAgo(more.added),
      });
    // Before every range of dates the test asks for.
    await payment(casey, { vendorId: greenhouse.id }, "2250", day(-40), {
      method: "check",
      purpose: "Deposit on spring plants",
      businessTag: "garden_center",
      added: 39,
    });
    await payment(kale, { vendorId: pottery.id }, "340", day(-20), {
      method: "cash",
      purpose: "Sample planters",
      businessTag: "garden_center",
      quoteId: planters.id,
      added: 20,
    });
    await payment(kale, { vendorId: electric.id }, "1,200.00", day(-12), {
      method: "check",
      purpose: "Deposit, half up front",
      businessTag: "garden_center",
      quoteId: wiring.id,
      added: 12,
    });
    // To someone who is not kept as a vendor: only the name is stored.
    await payment(kale, { typed: "City permit office" }, "85.5", day(-8), {
      method: "card",
      purpose: "Sign permit",
      businessTag: "both",
      added: 8,
    });
    await payment(casey, { vendorId: roasters.id }, "612.40", day(-6), {
      method: "bank_transfer",
      purpose: "First bean order",
      businessTag: "coffee_shop",
      added: 6,
    });
    const sample = await payment(casey, { vendorId: paper.id }, "75", day(-5), {
      method: "card",
      purpose: "Sample cups",
      businessTag: "coffee_shop",
      added: 5,
    });
    sampleCups = sample.id;
    await payment(casey, { vendorId: electric.id }, "900", day(-3), {
      method: "card",
      purpose: "Second payment",
      businessTag: "garden_center",
      quoteId: wiring.id,
      added: 3,
    });
    await payment(kale, { vendorId: mike.id }, "150", day(-2), {
      method: "cash",
      purpose: "First plowing",
      businessTag: "both",
      quoteId: snow.id,
      added: 2,
    });
  } finally {
    await asSystem((db) => db.delete(systemFlags).where(eq(systemFlags.key, "allow_set_time")));
  }
  const left = await asSystem((db) => db.select().from(systemFlags));
  if (left.length > 0) throw new Error("The set-time switch is still on. The app must not be tested with it on.");

  // Removed today, through the app's own rules and at the real time.
  await removeVendor(kale, oldMill);
  await removeOrder(casey, paperCups);
  await removeQuote(kale, snowRemoval);
  await removePayment(casey, sampleCups);
  // A status is always set at the real time, in the name of whoever sets it.
  await setQuoteStatus(casey, patioWiring, "approved");
  // The last subsection of 5, so that no other section's number changes.
  await archiveSection(kale, sectionId("5.3"));

  // Next to the test database, for the browser test to read.
  const folder = process.env.PGLITE_DIR ? path.dirname(process.env.PGLITE_DIR) : null;
  if (folder) writeFileSync(path.join(folder, "phase4-seed.json"), JSON.stringify({ today, at: startedAt }));

  await closeDb();
  console.log(
    `Added 7 vendors (1 removed), 8 order deadlines (1 removed), 7 quotes (1 removed) and 8 payments (1 removed), counted from ${today}.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
