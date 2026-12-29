import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import {
  activityLog,
  approvals,
  comments,
  dailyLogs,
  documentLinks,
  documents,
  endorsements,
  milestones,
  noteSections,
  notes,
  officialVersions,
  orderDeadlines,
  payments,
  proposalNotes,
  proposals,
  quotes,
  sections,
  todos,
  vendors,
} from "@/db/schema";
import { linkDocumentToSection, loadDocument, recordDocument, removeDocument, restoreDocument, takeOffDocument } from "@/lib/documents";
import { addNote } from "@/lib/notes";
import { loadOfficial, saveOfficial } from "@/lib/official";
import { addOrder, loadOrder, removeOrder, restoreOrder, setOrderStatus } from "@/lib/orders";
import { addPayment, loadPayment, removePayment, restorePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { approveAlone, createProposal, listOneOwnerDecisions } from "@/lib/proposals";
import { addQuote, loadQuote, removeQuote, restoreQuote, setQuoteStatus } from "@/lib/quotes";
import type { RichDoc } from "@/lib/richtext";
import { centralDateKey } from "@/lib/time";
import { NEW_VENDOR, addVendor, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, insertUser, refusal, withRealTimeOnly, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * "When" is part of every record (who approved, and when). Through the
 * app's limited role the database only accepts the real time on a new
 * record, so nothing can be dated into the past (for example to slip a
 * one-person approval past its 14 days on Today) or into the future.
 *
 * Every other test file runs with the `allow_set_time` switch on, so that
 * tests can build history through the rules' own `now` options. These tests
 * take the switch away for their duration, which is how the app always runs.
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function section(title: string): Promise<string> {
  const [row] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, title)));
  return row.id;
}

const OLD = new Date("2026-06-01T15:00:00Z");
const FUTURE = new Date(Date.now() + 30 * 86_400_000);
const HOURS = 60 * 60 * 1000;
/** What the database says, with its own error code for this rule. */
const NOT_NOW = /^PPF02: [\s\S]*must be the current time/;

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});

async function propose(by: Actor, sectionTitle: string, text: string): Promise<string> {
  return createProposal(by, { kind: "decision", sectionId: await section(sectionTitle), title: text, proposedOfficial: doc(text) });
}

describe("database rules: times are the real time", () => {
  it("a proposal cannot be dated in the past or the future", async () => {
    const wages = await section("Wages");
    const insert = (createdAt?: Date) =>
      asUser(kale.id, (tx) =>
        tx
          .insert(proposals)
          .values({ type: "decision", title: "Dated", sectionId: wages, proposedOfficial: doc("x"), proposedOfficialText: "x", proposedBy: kale.id, createdAt })
          .returning(),
      );
    await withRealTimeOnly(async () => {
      expect(await refusal(insert(OLD))).toMatch(NOT_NOW);
      expect(await refusal(insert(FUTURE))).toMatch(NOT_NOW);
      // Two hours off is refused; half an hour either way is allowed, so a
      // clock that is a little off never stops the app from working.
      expect(await refusal(insert(new Date(Date.now() - 2 * HOURS)))).toMatch(NOT_NOW);
      expect(await refusal(insert(new Date(Date.now() + 2 * HOURS)))).toMatch(NOT_NOW);
      expect(await insert(new Date(Date.now() - HOURS / 2))).toHaveLength(1);
      expect(await insert(new Date(Date.now() + HOURS / 2))).toHaveLength(1);
      expect(await insert(new Date())).toHaveLength(1);
      expect(await insert()).toHaveLength(1);
    });
    // With the switch on (as in every other test file) a set time is taken.
    expect(await insert(OLD)).toMatchObject([{ createdAt: OLD }]);
  });

  it("an approval and an endorsement cannot be dated in the past or the future", async () => {
    const id = await propose(kale, "Benefits", "Benefits text.");
    const approve = (createdAt: Date) =>
      asUser(casey.id, (tx) => tx.insert(approvals).values({ proposalId: id, userId: casey.id, revision: 1, createdAt }).returning());
    const endorse = (createdAt: Date) =>
      asUser(karen.id, (tx) => tx.insert(endorsements).values({ proposalId: id, userId: karen.id, revision: 1, createdAt }).returning());
    await withRealTimeOnly(async () => {
      expect(await refusal(approve(OLD))).toMatch(NOT_NOW);
      expect(await refusal(approve(FUTURE))).toMatch(NOT_NOW);
      expect(await refusal(endorse(OLD))).toMatch(NOT_NOW);
      expect(await refusal(endorse(FUTURE))).toMatch(NOT_NOW);
      expect(await approve(new Date())).toHaveLength(1);
      expect(await endorse(new Date())).toHaveLength(1);
    });
  });

  it("a decision cannot be dated in the past or the future, and neither can the version it saves", async () => {
    const hiring = await section("Hiring");
    const id = await propose(kale, "Hiring", "Hiring text.");
    const decline = (decidedAt?: Date) =>
      asUser(casey.id, (tx) =>
        tx.update(proposals).set({ status: "declined", decidedBy: casey.id, decidedAt }).where(eq(proposals.id, id)).returning(),
      );
    /** Kale approves alone and saves the version, the way the app does, with the two times given. */
    const approve = (proposalId: string, times: { decidedAt?: Date; createdAt?: Date }) =>
      asUser(kale.id, async (tx) => {
        await tx.update(proposals).set({ status: "approved", decidedBy: kale.id, decidedAt: times.decidedAt }).where(eq(proposals.id, proposalId));
        return tx
          .insert(officialVersions)
          .values({ sectionId: hiring, version: 1, content: doc("Hiring text."), contentText: "Hiring text.", createdBy: kale.id, proposalId, createdAt: times.createdAt })
          .returning();
      });
    await withRealTimeOnly(async () => {
      expect(await refusal(decline(OLD))).toMatch(NOT_NOW);
      expect(await refusal(decline(FUTURE))).toMatch(NOT_NOW);
      // Approving alone five months ago would keep it off the other Owner's Today list.
      expect(await refusal(approve(id, { decidedAt: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(approve(id, { decidedAt: FUTURE }))).toMatch(NOT_NOW);
      expect(await refusal(approve(id, { createdAt: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(approve(id, { createdAt: FUTURE }))).toMatch(NOT_NOW);

      const [version] = await approve(id, { decidedAt: new Date(), createdAt: new Date() });
      expect(Math.abs(version.createdAt.getTime() - Date.now())).toBeLessThan(HOURS);
      expect((await asSystem((db) => listOneOwnerDecisions(db))).map((d) => d.id)).toContain(id);

      const other = await propose(kale, "Hiring", "Hiring text, second.");
      const [declined] = await asUser(casey.id, (tx) =>
        tx.update(proposals).set({ status: "declined", decidedBy: casey.id, decidedAt: new Date() }).where(eq(proposals.id, other)).returning(),
      );
      expect(declined.status).toBe("declined");
      // Left empty, the database fills in the time itself.
      const third = await propose(kale, "Hiring", "Hiring text, third.");
      const [filled] = await asUser(casey.id, (tx) =>
        tx.update(proposals).set({ status: "declined", decidedBy: casey.id }).where(eq(proposals.id, third)).returning(),
      );
      expect(Math.abs(filled.decidedAt!.getTime() - Date.now())).toBeLessThan(HOURS);
    });
  });

  it("a comment and an activity-log entry cannot be dated in the past or the future", async () => {
    const id = await propose(kale, "Training", "Training text.");
    const comment = (createdAt: Date) =>
      asUser(karen.id, (tx) =>
        tx.insert(comments).values({ proposalId: id, body: doc("hi"), bodyText: "hi", createdBy: karen.id, createdAt }).returning(),
      );
    const log = (at: Date) =>
      asUser(karen.id, (tx) =>
        tx.insert(activityLog).values({ userId: karen.id, at, action: "comment.added", entityType: "proposal", entityId: id, summary: "Commented" }).returning(),
      );
    await withRealTimeOnly(async () => {
      expect(await refusal(comment(new Date("2020-01-01T00:00:00Z")))).toMatch(NOT_NOW);
      expect(await refusal(comment(FUTURE))).toMatch(NOT_NOW);
      expect(await refusal(log(new Date("2026-01-01T00:00:00Z")))).toMatch(NOT_NOW);
      expect(await refusal(log(FUTURE))).toMatch(NOT_NOW);
      expect(await comment(new Date())).toHaveLength(1);
      expect(await log(new Date())).toHaveLength(1);
    });
  });

  it("a note, its day, its filing and a proposal's source note cannot be dated in the past or the future", async () => {
    const wages = await section("Wages");
    // An earlier day with a note already on it (made while set times are allowed).
    const earlier = await addNote(kale, { body: doc("written back then"), now: OLD });
    const id = await propose(kale, "Policies and Expectations", "Policies text.");
    const note = (createdAt: Date) =>
      asUser(kale.id, (tx) =>
        tx
          .insert(notes)
          .values({ logDate: centralDateKey(createdAt), body: doc("a note"), bodyText: "a note", createdBy: kale.id, createdAt })
          .returning(),
      );
    const day = (createdAt: Date) =>
      asUser(kale.id, (tx) => tx.insert(dailyLogs).values({ logDate: "2026-06-02", createdAt, createdBy: kale.id }).returning());
    const filing = (createdAt: Date) =>
      asUser(kale.id, (tx) => tx.insert(noteSections).values({ noteId: earlier.id, sectionId: wages, createdBy: kale.id, createdAt }).returning());
    const source = (createdAt: Date) =>
      asUser(kale.id, (tx) => tx.insert(proposalNotes).values({ proposalId: id, noteId: earlier.id, createdBy: kale.id, createdAt }).returning());
    await withRealTimeOnly(async () => {
      // The day OLD falls on exists, so only the note's own time is wrong.
      expect(await refusal(note(OLD))).toMatch(NOT_NOW);
      expect(await refusal(note(FUTURE))).toMatch(NOT_NOW);
      expect(await refusal(day(new Date("2026-06-02T15:00:00Z")))).toMatch(NOT_NOW);
      expect(await refusal(day(FUTURE))).toMatch(NOT_NOW);
      expect(await refusal(filing(OLD))).toMatch(NOT_NOW);
      expect(await refusal(filing(FUTURE))).toMatch(NOT_NOW);
      expect(await refusal(source(OLD))).toMatch(NOT_NOW);
      expect(await refusal(source(FUTURE))).toMatch(NOT_NOW);

      // Through the app, with the real time, everything is accepted.
      const today = await addNote(kale, { body: doc("written today") });
      expect(today.logDate).toBe(centralDateKey(new Date()));
      expect(await note(new Date())).toHaveLength(1);
      expect(await filing(new Date())).toHaveLength(1);
      expect(await source(new Date())).toHaveLength(1);
    });
  });

  it("the app's own functions cannot be used to back-date either", async () => {
    const budget = await section("Budget");
    const id = await propose(kale, "Quotes", "Quotes text.");
    await withRealTimeOnly(async () => {
      expect(await refusal(saveOfficial(kale, budget, doc("Budget, back-dated."), { now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(addNote(kale, { body: doc("back-dated"), now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(approveAlone(kale, id, { revision: 1, currentVersionId: null }, { now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(createProposal(kale, { kind: "decision", sectionId: budget, title: "Back-dated", proposedOfficial: doc("y") }, { now: OLD }))).toMatch(NOT_NOW);
      expect(await asSystem((db) => loadOfficial(db, budget))).toBeNull();

      // The same, without a time: saved now.
      expect(await saveOfficial(kale, budget, doc("Budget, today."))).toEqual({ changed: true, version: 1 });
      await approveAlone(kale, id, { revision: 1, currentVersionId: null });
      const saved = await asSystem((db) => loadOfficial(db, budget));
      expect(Math.abs(saved!.savedAt.getTime() - Date.now())).toBeLessThan(HOURS);
    });
  });

  it("a vendor and an order deadline cannot be added, or removed, at a time in the past or the future", async () => {
    const vendor = (createdAt?: Date) =>
      asUser(kale.id, (tx) => tx.insert(vendors).values({ company: "Dated Supply", createdBy: kale.id, createdAt }).returning());
    const [supplier] = await vendor(new Date());
    const order = (createdAt?: Date) =>
      asUser(kale.id, (tx) =>
        tx.insert(orderDeadlines).values({ vendorId: supplier.id, what: "Dated order", dueDate: "2026-12-10", createdBy: kale.id, createdAt }).returning(),
      );
    const [ordered] = await order(new Date());
    const removeVendorAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(vendors).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(vendors.id, supplier.id)).returning());
    const removeOrderAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) =>
        tx.update(orderDeadlines).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(orderDeadlines.id, ordered.id)).returning(),
      );
    await withRealTimeOnly(async () => {
      for (const add of [vendor, order]) {
        expect(await refusal(add(OLD))).toMatch(NOT_NOW);
        expect(await refusal(add(FUTURE))).toMatch(NOT_NOW);
        expect(await refusal(add(new Date(Date.now() - 2 * HOURS)))).toMatch(NOT_NOW);
        expect(await add(new Date(Date.now() - HOURS / 2))).toHaveLength(1);
        expect(await add(new Date())).toHaveLength(1);
        expect(await add()).toHaveLength(1);
      }
      for (const remove of [removeVendorAt, removeOrderAt]) {
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
        expect(await refusal(remove(FUTURE))).toMatch(NOT_NOW);
        expect(await remove(new Date())).toMatchObject([{ removedBy: kale.id }]);
        // Restoring carries no time; removing again at a made-up time is refused again.
        expect(await remove(null)).toMatchObject([{ removedAt: null, removedBy: null }]);
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
      }
      // A day a person types (order by, last contacted) is not a time something happened: any day is fine.
      const [longAgo] = await asUser(kale.id, (tx) =>
        tx.insert(vendors).values({ company: "Old Friends Nursery", lastContacted: "2019-05-01", createdBy: kale.id }).returning(),
      );
      expect(longAgo.lastContacted).toBe("2019-05-01");
      const [farOff] = await asUser(kale.id, (tx) =>
        tx.insert(orderDeadlines).values({ vendorId: supplier.id, what: "Next year's trees", dueDate: "2031-03-01", createdBy: kale.id }).returning(),
      );
      expect(farOff.dueDate).toBe("2031-03-01");
    });
    // With the switch on (as in every other test file) a set time is taken.
    expect(await vendor(OLD)).toMatchObject([{ createdAt: OLD }]);
    expect(await order(OLD)).toMatchObject([{ createdAt: OLD, statusAt: OLD }]);
  });

  it("the rules for records cannot be used to back-date either, and work at the real time", async () => {
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    await withRealTimeOnly(async () => {
      expect(await refusal(addVendor(kale, { ...blank, company: "Back-dated Supply", now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(addOrder(kale, { vendorId: NEW_VENDOR, newVendor: "Back-dated Growers", what: "Back-dated", dueDate: "2026-12-10", businessTag: "", now: OLD }))).toMatch(NOT_NOW);
      expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Back-dated Growers")))).toEqual([]);

      const { id: vendorId } = await addVendor(kale, { ...blank, company: "Real Time Supply" });
      const { id: orderId } = await addOrder(casey, { vendorId, what: "Real time order", dueDate: "2026-12-10", businessTag: "" });
      await setOrderStatus(kale, orderId, "submitted");
      await removeOrder(casey, orderId);
      await removeVendor(casey, vendorId);
      const near = (time: Date | null | undefined) => time != null && Math.abs(time.getTime() - Date.now()) < HOURS;
      const order = (await asSystem((db) => loadOrder(db, orderId, centralDateKey())))!;
      const vendor = (await asSystem((db) => loadVendor(db, vendorId)))!;
      expect([near(order.statusAt), near(order.removedAt), near(vendor.removedAt), near(vendor.updatedAt)]).toEqual([true, true, true, true]);
      await restoreOrder(kale, orderId);
      await restoreVendor(kale, vendorId);
    });
  });

  it("a quote and a payment cannot be added, or removed, at a time in the past or the future", async () => {
    const [supplier] = await asUser(kale.id, (tx) => tx.insert(vendors).values({ company: "Dated Sign Works", createdBy: kale.id }).returning());
    const quote = (createdAt?: Date) =>
      asUser(kale.id, (tx) =>
        tx.insert(quotes).values({ project: "Dated quote", vendorId: supplier.id, businessTag: "garden_center", createdBy: kale.id, createdAt }).returning(),
      );
    const payment = (createdAt?: Date) =>
      asUser(kale.id, (tx) =>
        tx
          .insert(payments)
          .values({ paidOn: "2026-11-10", vendorId: supplier.id, amountCents: BigInt(5000), method: "check", businessTag: "garden_center", createdBy: kale.id, createdAt })
          .returning(),
      );
    const [quoted] = await quote(new Date());
    const [paid] = await payment(new Date());
    const removeQuoteAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(quotes).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(quotes.id, quoted.id)).returning());
    const removePaymentAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(payments).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(payments.id, paid.id)).returning());
    await withRealTimeOnly(async () => {
      for (const add of [quote, payment]) {
        expect(await refusal(add(OLD))).toMatch(NOT_NOW);
        expect(await refusal(add(FUTURE))).toMatch(NOT_NOW);
        expect(await refusal(add(new Date(Date.now() - 2 * HOURS)))).toMatch(NOT_NOW);
        expect(await add(new Date(Date.now() - HOURS / 2))).toHaveLength(1);
        expect(await add(new Date())).toHaveLength(1);
        expect(await add()).toHaveLength(1);
      }
      for (const remove of [removeQuoteAt, removePaymentAt]) {
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
        expect(await refusal(remove(FUTURE))).toMatch(NOT_NOW);
        expect(await remove(new Date())).toMatchObject([{ removedBy: kale.id }]);
        // Restoring carries no time; removing again at a made-up time is refused again.
        expect(await remove(null)).toMatchObject([{ removedAt: null, removedBy: null }]);
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
      }
      // The days a person types on them (received, valid until, work date, paid on) are not times
      // something happened: any day is fine, long past or far off.
      const [dated] = await asUser(kale.id, (tx) =>
        tx
          .insert(quotes)
          .values({ project: "Old and far", vendorId: supplier.id, businessTag: "both", receivedOn: "2019-05-01", validUntil: "2031-03-01", workDate: "2032-06-15", createdBy: kale.id })
          .returning(),
      );
      expect(dated).toMatchObject({ receivedOn: "2019-05-01", validUntil: "2031-03-01", workDate: "2032-06-15" });
      const [longAgo] = await asUser(kale.id, (tx) =>
        tx.insert(payments).values({ paidOn: "2019-05-01", vendorId: supplier.id, amountCents: BigInt(100), method: "cash", businessTag: "both", createdBy: kale.id }).returning(),
      );
      expect(longAgo.paidOn).toBe("2019-05-01");
    });
    // With the switch on (as in every other test file) a set time is taken.
    expect(await quote(OLD)).toMatchObject([{ createdAt: OLD, statusAt: OLD }]);
    expect(await payment(OLD)).toMatchObject([{ createdAt: OLD }]);
  });

  it("the rules for quotes and payments cannot be used to back-date either, and work at the real time", async () => {
    const quoteForm = { project: "Back-dated", vendorId: NEW_VENDOR, newVendor: "Back-dated Paving", amount: "100", receivedOn: "", validUntil: "", workDate: "", businessTag: "both", sectionId: "" };
    const paymentForm = { paidOn: "2026-11-10", vendorId: NEW_VENDOR, newVendor: "Back-dated Wiring", amount: "100", method: "check", purpose: "", businessTag: "both", quoteId: "" };
    await withRealTimeOnly(async () => {
      expect(await refusal(addQuote(kale, { ...quoteForm, now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(addPayment(kale, { ...paymentForm, now: OLD }))).toMatch(NOT_NOW);
      expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Back-dated Paving")))).toEqual([]);
      expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, "Back-dated Wiring")))).toEqual([]);

      const { id: quoteId, vendorId } = await addQuote(kale, { ...quoteForm, project: "Real time quote", newVendor: "Real Time Paving" });
      const { id: paymentId } = await addPayment(casey, { ...paymentForm, vendorId, quoteId });
      await setQuoteStatus(casey, quoteId, "approved");
      await removePayment(casey, paymentId);
      await removeQuote(casey, quoteId);
      const near = (time: Date | null | undefined) => time != null && Math.abs(time.getTime() - Date.now()) < HOURS;
      const quote = (await asSystem((db) => loadQuote(db, quoteId)))!;
      const payment = (await asSystem((db) => loadPayment(db, paymentId)))!;
      expect([near(quote.statusAt), near(quote.removedAt), near(payment.removedAt), near(payment.updatedAt)]).toEqual([true, true, true, true]);
      await restoreQuote(kale, quoteId);
      await restorePayment(kale, paymentId);
    });
  });

  it("a to-do and a milestone cannot be added, or removed, at a time in the past or the future", async () => {
    const todo = (createdAt?: Date) =>
      asUser(kale.id, (tx) => tx.insert(todos).values({ title: "Dated to-do", createdBy: kale.id, createdAt }).returning());
    const milestone = (createdAt?: Date) =>
      asUser(kale.id, (tx) =>
        tx.insert(milestones).values({ name: "Dated milestone", targetDate: "2027-02-01", status: "not_started", createdBy: kale.id, createdAt }).returning(),
      );
    const [listed] = await todo(new Date());
    const [marked] = await milestone(new Date());
    const removeTodoAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(todos).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(todos.id, listed.id)).returning());
    const removeMilestoneAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(milestones).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(milestones.id, marked.id)).returning());
    await withRealTimeOnly(async () => {
      for (const add of [todo, milestone]) {
        expect(await refusal(add(OLD))).toMatch(NOT_NOW);
        expect(await refusal(add(FUTURE))).toMatch(NOT_NOW);
        expect(await refusal(add(new Date(Date.now() - 2 * HOURS)))).toMatch(NOT_NOW);
        expect(await add(new Date(Date.now() - HOURS / 2))).toHaveLength(1);
        expect(await add(new Date())).toHaveLength(1);
        expect(await add()).toHaveLength(1);
      }
      for (const remove of [removeTodoAt, removeMilestoneAt]) {
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
        expect(await refusal(remove(FUTURE))).toMatch(NOT_NOW);
        expect(await remove(new Date())).toMatchObject([{ removedBy: kale.id }]);
        // Restoring carries no time; removing again at a made-up time is refused again.
        expect(await remove(null)).toMatchObject([{ removedAt: null, removedBy: null }]);
        expect(await refusal(remove(OLD))).toMatch(NOT_NOW);
      }
      // The days a person types on them (due, target date) are not times something happened:
      // any day is fine, long past or far off.
      const [due] = await asUser(kale.id, (tx) => tx.insert(todos).values({ title: "Long overdue", dueDate: "2019-05-01", createdBy: kale.id }).returning());
      expect(due.dueDate).toBe("2019-05-01");
      const [far] = await asUser(kale.id, (tx) =>
        tx.insert(milestones).values({ name: "Far off", targetDate: "2031-03-01", status: "not_started", createdBy: kale.id }).returning(),
      );
      expect(far.targetDate).toBe("2031-03-01");
    });
    // With the switch on (as in every other test file) a set time is taken.
    expect(await todo(OLD)).toMatchObject([{ createdAt: OLD, statusAt: OLD }]);
    expect(await milestone(OLD)).toMatchObject([{ createdAt: OLD, statusAt: OLD }]);
  });

  it("a document cannot be added, removed or linked at a time in the past or the future", async () => {
    let n = 0;
    const key = () => {
      n += 1;
      return n.toString(16).padStart(32, "0");
    };
    const document = (createdAt?: Date) =>
      asUser(kale.id, (tx) => tx.insert(documents).values({ name: "Dated file.pdf", kind: "pdf", sizeBytes: 10, storageKey: key(), createdBy: kale.id, createdAt }).returning());
    const [kept] = await document(new Date());
    const signage = await section("Signage");
    /** Each link is to a document of its own, so that no two are live links of one document to one section. */
    const link = async (createdAt?: Date) => {
      const [made] = await asSystem((db) => db.insert(documents).values({ name: "Linked file.pdf", kind: "pdf", sizeBytes: 10, storageKey: key(), createdBy: kale.id }).returning());
      return asUser(kale.id, (tx) => tx.insert(documentLinks).values({ documentId: made.id, sectionId: signage, createdBy: kale.id, createdAt }).returning());
    };
    const removeAt = (removedAt: Date | null) =>
      asUser(kale.id, (tx) => tx.update(documents).set({ removedAt, removedBy: removedAt ? kale.id : null }).where(eq(documents.id, kept.id)).returning());
    await withRealTimeOnly(async () => {
      for (const add of [document, link]) {
        expect(await refusal(add(OLD))).toMatch(NOT_NOW);
        expect(await refusal(add(FUTURE))).toMatch(NOT_NOW);
        expect(await refusal(add(new Date(Date.now() - 2 * HOURS)))).toMatch(NOT_NOW);
        expect(await add(new Date(Date.now() - HOURS / 2))).toHaveLength(1);
        expect(await add(new Date())).toHaveLength(1);
        expect(await add()).toHaveLength(1);
      }
      expect(await refusal(removeAt(OLD))).toMatch(NOT_NOW);
      expect(await refusal(removeAt(FUTURE))).toMatch(NOT_NOW);
      expect(await removeAt(new Date())).toMatchObject([{ removedBy: kale.id }]);
      // Restoring carries no time; removing again at a made-up time is refused again.
      expect(await removeAt(null)).toMatchObject([{ removedAt: null, removedBy: null }]);
      expect(await refusal(removeAt(OLD))).toMatch(NOT_NOW);
      // The time a link is taken off cannot be sent at all: the database writes its own.
      const [made] = await link();
      const [off] = await asUser(kale.id, (tx) => tx.update(documentLinks).set({ removedAt: OLD, removedBy: kale.id }).where(eq(documentLinks.id, made.id)).returning());
      expect(Math.abs(off.removedAt!.getTime() - Date.now())).toBeLessThan(HOURS);
    });
    // With the switch on (as in every other test file) a set time is taken.
    expect(await document(OLD)).toMatchObject([{ createdAt: OLD, updatedAt: OLD }]);
    expect(await link(OLD)).toMatchObject([{ createdAt: OLD }]);
  });

  it("the rules for documents cannot be used to back-date either, and work at the real time", async () => {
    const signage = await section("Signage");
    await withRealTimeOnly(async () => {
      const backDated = await storeFile(sampleFile.pdf("back-dated"));
      expect(await refusal(recordDocument(kale, { key: backDated, name: "Back-dated.pdf", now: OLD }))).toMatch(NOT_NOW);
      expect(await refusal(recordDocument(kale, { key: backDated, name: "Back-dated.pdf", now: FUTURE }))).toMatch(NOT_NOW);
      expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, backDated)))).toEqual([]);

      const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("real time")), name: "Real time.pdf" });
      await linkDocumentToSection(casey, id, signage);
      const [link] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)));
      await takeOffDocument(casey, link.id);
      await removeDocument(casey, id);
      const near = (time: Date | null | undefined) => time != null && Math.abs(time.getTime() - Date.now()) < HOURS;
      const document = (await asSystem((db) => loadDocument(db, id)))!;
      const [off] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.id, link.id)));
      expect([near(document.uploadedAt), near(document.removedAt), near(document.updatedAt), near(link.createdAt), near(off.removedAt)]).toEqual([true, true, true, true, true]);
      await restoreDocument(kale, id);
    });
  });

  it("only binds the app's role, and only someone with full database access can lift it", async () => {
    await withRealTimeOnly(async () => {
      const allowed = async (userId: string) => {
        const result = await asUser(userId, (tx) => tx.execute(sql`select public.time_may_be_set() as allowed`));
        const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { allowed: boolean }[];
        return rows[0].allowed;
      };
      expect(await allowed(kale.id)).toBe(false);
      // Carrying over old records is a job for code with full database access, which is not bound.
      const [carried] = await asSystem((db) =>
        db.insert(activityLog).values({ at: OLD, action: "carried.over", entityType: "test", summary: "Carried over" }).returning(),
      );
      expect(carried.at).toEqual(OLD);
    });
  });

  it("is attached to every table that records when something happened", async () => {
    const result = await asSystem((db) =>
      db.execute(sql`
        select c.relname as "table",
               replace(encode(t.tgargs, 'escape'), '\\000', '') as "column",
               (t.tgtype & 2) <> 0 as before,
               (t.tgtype & 4) <> 0 as on_insert,
               (t.tgtype & 16) <> 0 as on_update,
               t.tgenabled::text as enabled
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
        join pg_proc p on p.oid = t.tgfoid
        where p.proname = 'recent_time_only' and not t.tgisinternal
      `),
    );
    type Found = { table: string; column: string; before: boolean; on_insert: boolean; on_update: boolean; enabled: string };
    const found = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as Found[];
    expect(found.every((t) => t.before && t.enabled === "O")).toBe(true);
    expect(found.map((t) => `${t.table}.${t.column} on ${t.on_insert ? "insert" : ""}${t.on_update ? "update" : ""}`).sort()).toEqual([
      "activity_log.at on insert",
      "ai_actions.created_at on insert",
      "ai_actions.undone_at on update",
      "approvals.created_at on insert",
      "comments.created_at on insert",
      "daily_logs.created_at on insert",
      "document_links.created_at on insert",
      "documents.created_at on insert",
      "documents.removed_at on update",
      "endorsements.created_at on insert",
      "handbook_configs.created_at on insert",
      "handbook_configs.removed_at on update",
      "milestones.created_at on insert",
      "milestones.removed_at on update",
      "note_revisions.created_at on insert",
      "note_sections.created_at on insert",
      "notes.created_at on insert",
      "notes.removed_at on update",
      "notes.sorted_at on update",
      "notification_choices.updated_at on insertupdate",
      "official_versions.created_at on insert",
      "order_deadlines.created_at on insert",
      "order_deadlines.removed_at on update",
      "payments.created_at on insert",
      "payments.removed_at on update",
      "proposal_notes.created_at on insert",
      "proposals.created_at on insert",
      "proposals.decided_at on update",
      "quotes.created_at on insert",
      "quotes.removed_at on update",
      "sections.archived_at on update",
      "sections.created_at on insert",
      "sections.updated_at on update",
      "todos.created_at on insert",
      "todos.removed_at on update",
      "users.created_at on insert",
      "users.removed_at on update",
      "vendors.created_at on insert",
      "vendors.removed_at on update",
    ]);
  });
});
