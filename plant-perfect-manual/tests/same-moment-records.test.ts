import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, documentLinks, documents, milestones, orderDeadlines, payments, proposals, quotes, sections, todos, vendors } from "@/db/schema";
import {
  DECIDED_KEEPS_FILES,
  editDocument,
  linkDocumentToRecord,
  linkDocumentToSection,
  loadDocument,
  recordDocument,
  removeDocument,
  renameDocument,
  restoreDocument,
  takeOffDocument,
} from "@/lib/documents";
import {
  type MilestoneInput,
  addMilestone,
  editMilestone,
  loadMilestone,
  removeMilestone,
  restoreMilestone,
  setMilestoneStatus,
  tieValue,
} from "@/lib/milestones";
import { addNote } from "@/lib/notes";
import { addOrder, loadOrder, removeOrder, restoreOrder, setOrderStatus } from "@/lib/orders";
import {
  type PaymentInput,
  addPayment,
  editPayment,
  listPaymentsOfQuote,
  loadPayment,
  newPaymentKey,
  paymentTotals,
  removePayment,
  restorePayment,
} from "@/lib/payments";
import { type Actor, AppError } from "@/lib/permissions";
import { approveProposal, createProposal } from "@/lib/proposals";
import { type QuoteInput, addQuote, editQuote, loadQuote, removeQuote, restoreQuote, setQuoteStatus } from "@/lib/quotes";
import { flattenTree, loadTree } from "@/lib/sections";
import { type TodoInput, addTodo, editTodo, loadTodo, removeTodo, restoreTodo, setTodoStatus, tickTodo } from "@/lib/todos";
import { type VendorInput, addVendor, editVendor, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

/**
 * Operations records when two people press a button at the very same
 * moment. (See tests/same-moment.test.ts: these only run against a real
 * Postgres server, where the app holds several connections.)
 *
 * Each test repeats its race many times. Which of the two wins a round is
 * left to chance; what must hold in every single round is that the two
 * went one after the other, that nothing was half saved, and that whoever
 * was refused was told so in plain words.
 */

const onServer = Boolean(process.env.TEST_DATABASE_URL);
if (onServer) withTestDatabase();
if (onServer) withTestFiles();

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(work: Promise<T>): Promise<Settled<T>> =>
  work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Start two things at the same moment, or the second a few thousandths of a second later. */
async function together<A, B>(first: () => Promise<A>, second: () => Promise<B>, staggerMs: number) {
  const a = settle(first());
  if (staggerMs > 0) await sleep(staggerMs);
  const b = settle(second());
  return Promise.all([a, b]);
}
/** The plain message a refused person was shown. Anything else than a plain message fails the test. */
function shown(result: Settled<unknown>): string {
  if (result.ok) throw new Error("Expected this one to be refused.");
  expect(result.error).toBeInstanceOf(AppError);
  return (result.error as AppError).message;
}

const form = (fields: Partial<VendorInput>): VendorInput => ({
  name: "",
  company: "Prairie Sign Works",
  phone: "",
  email: "",
  handles: "",
  businessTag: "",
  lastContacted: "",
  notes: null,
  ...fields,
});
const vendor = async (id: string) => (await asSystem((db) => loadVendor(db, id)))!;
const quoteForm = (vendorId: string, fields: Partial<QuoteInput>): QuoteInput => ({
  project: "Parking lot striping",
  vendorId,
  amount: "4200",
  receivedOn: "",
  validUntil: "",
  workDate: "",
  businessTag: "garden_center",
  sectionId: "",
  ...fields,
});
const paymentForm = (vendorId: string, fields: Partial<PaymentInput>): PaymentInput => ({
  paidOn: "2026-11-10",
  vendorId,
  amount: "100",
  method: "check",
  purpose: "",
  businessTag: "garden_center",
  quoteId: "",
  ...fields,
});
const TODAY = "2026-11-30";
const todoForm = (fields: Partial<TodoInput>): TodoInput => ({
  title: "Call the electrician",
  description: null,
  assignedTo: "",
  dueDate: "",
  businessTag: "",
  sectionId: "",
  ...fields,
});
const milestoneForm = (fields: Partial<MilestoneInput>): MilestoneInput => ({
  name: "Sign installed",
  assignedTo: "",
  tiedTo: "",
  targetDate: "2027-02-01",
  ...fields,
});
const linesOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));

describe.skipIf(!onServer)("operations records at the same moment (real Postgres only)", () => {
  let kale: Actor;
  let casey: Actor;

  beforeAll(async () => {
    kale = await actorFor("kale@example.com");
    casey = await actorFor("casey@example.com");
  });

  it("two people save the same vendor from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const { id } = await addVendor(kale, form({}));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await vendor(id)).updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => editVendor(kale, id, form({ phone: `701-555-01${String(round).padStart(2, "0")}` }), seen),
        () => editVendor(casey, id, form({ email: `round${round}@example.com` }), seen),
        round % 3,
      );
      // Exactly one of the two was saved.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = await vendor(id);
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this vendor while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ phone: `701-555-01${String(round).padStart(2, "0")}`, email: null });
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this vendor while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ phone: null, email: `round${round}@example.com` });
      }
      // And exactly one change was written down.
      expect((await linesOf(id)).length).toBe(before + 1);
    }
  });

  it("Save pressed twice at the same moment with the same form: saved once, and the second press is told there is nothing to save", async () => {
    const { id } = await addVendor(kale, form({ company: "Red River Roasters" }));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await vendor(id)).updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const same = form({ company: "Red River Roasters", handles: `Coffee, round ${round}` });
      const [first, second] = await together(
        () => editVendor(kale, id, same, seen),
        () => editVendor(kale, id, same, seen),
        round % 3,
      );
      expect(first.ok && second.ok).toBe(true);
      const answers = [first, second].map((press) => (press.ok ? press.value.changed : null)).sort();
      expect(answers).toEqual([false, true]);
      expect((await vendor(id)).handles).toBe(`Coffee, round ${round}`);
      expect((await linesOf(id)).length).toBe(before + 1);
    }
  });

  it("Save against Remove: either the save came first, or it is refused because the vendor was removed; never the general error", async () => {
    for (let round = 0; round < 12; round += 1) {
      const { id } = await addVendor(kale, form({ company: `Northside Electric ${round}` }));
      await sleep(3);
      const seen = (await vendor(id)).updatedAt.toISOString();
      const [saved, removed] = await together(
        () => editVendor(kale, id, form({ company: `Northside Electric ${round}`, handles: "Wiring" }), seen),
        () => removeVendor(casey, id),
        round % 3,
      );
      expect(removed.ok).toBe(true);
      const now = await vendor(id);
      expect(now.removedByName).toBe("Casey");
      if (saved.ok) {
        expect(now.handles).toBe("Wiring");
        expect((await linesOf(id)).map((line) => line.action)).toEqual(["vendor.added", "vendor.changed", "vendor.removed"]);
      } else {
        expect(shown(saved)).toBe(
          "Casey removed this vendor while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
        );
        expect(now.handles).toBeNull();
        expect((await linesOf(id)).map((line) => line.action)).toEqual(["vendor.added", "vendor.removed"]);
      }
    }
    // Nothing was lost or doubled along the way.
    expect((await asSystem((db) => db.select().from(vendors))).filter((row) => row.company?.startsWith("Northside Electric"))).toHaveLength(12);
  });

  it("two people set an order deadline's status at the same moment: both presses are taken, and the record says who set the status it has", async () => {
    const supplier = await addVendor(kale, form({ company: "Acme Greenhouse" }));
    const { id } = await addOrder(kale, { vendorId: supplier.id, what: "Spring annuals", dueDate: "2026-12-10", businessTag: "" });
    for (let round = 0; round < 12; round += 1) {
      await setOrderStatus(kale, id, "not_started");
      const [byKale, byCasey] = await together(
        () => setOrderStatus(kale, id, "submitted"),
        () => setOrderStatus(casey, id, "confirmed"),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
      const order = (await asSystem((db) => loadOrder(db, id, "2026-11-30")))!;
      // The last press won, and the database stamped that person.
      expect([
        ["submitted", "Kale"],
        ["confirmed", "Casey"],
      ]).toContainEqual([order.status, order.statusByName]);
      const [row] = await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.id, id)));
      expect(row.updatedBy).toBe(order.status === "submitted" ? kale.id : casey.id);
    }
  });
  it("two people save the same quote from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const supplier = await addVendor(kale, form({ company: "Lakeside Paving" }));
    const { id } = await addQuote(kale, quoteForm(supplier.id, {}));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await asSystem((db) => loadQuote(db, id)))!.updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => editQuote(kale, id, quoteForm(supplier.id, { amount: `${4300 + round}` }), seen),
        () => editQuote(casey, id, quoteForm(supplier.id, { amount: "4200", workDate: `2027-04-${String(round + 1).padStart(2, "0")}` }), seen),
        round % 3,
      );
      // Exactly one of the two was saved.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = (await asSystem((db) => loadQuote(db, id)))!;
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this quote while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now.amountCents).toBe(`${4300 + round}00`);
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this quote while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ amountCents: "420000", workDate: `2027-04-${String(round + 1).padStart(2, "0")}` });
      }
      expect((await linesOf(id)).length).toBe(before + 1);
      // Back to where each round starts.
      await editQuote(kale, id, quoteForm(supplier.id, {}), now.updatedAt.toISOString());
    }
  });

  it("two people set a quote's status at the same moment: both presses are taken, and the quote says who set the status it has", async () => {
    const supplier = await addVendor(kale, form({ company: "Valley Line Painting" }));
    const { id } = await addQuote(kale, quoteForm(supplier.id, {}));
    for (let round = 0; round < 12; round += 1) {
      await setQuoteStatus(kale, id, "requested");
      const [byKale, byCasey] = await together(
        () => setQuoteStatus(kale, id, "approved"),
        () => setQuoteStatus(casey, id, "declined"),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
      const quote = (await asSystem((db) => loadQuote(db, id)))!;
      // The last press won, and the database stamped that person.
      expect([
        ["approved", "Kale"],
        ["declined", "Casey"],
      ]).toContainEqual([quote.status, quote.statusByName]);
    }
  });

  it("two people save the same payment from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const supplier = await addVendor(kale, form({ company: "Red River Roasters, wholesale" }));
    const { id } = await addPayment(kale, paymentForm(supplier.id, { amount: "500" }));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await asSystem((db) => loadPayment(db, id)))!.updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => editPayment(kale, id, paymentForm(supplier.id, { amount: `${600 + round}` }), seen),
        () => editPayment(casey, id, paymentForm(supplier.id, { amount: "500", purpose: `Round ${round}` }), seen),
        round % 3,
      );
      // Exactly one of the two was saved: an amount is never half one person's and half the other's.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = (await asSystem((db) => loadPayment(db, id)))!;
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this payment while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect([now.amountCents, now.purpose]).toEqual([`${600 + round}00`, null]);
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this payment while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect([now.amountCents, now.purpose]).toEqual(["50000", `Round ${round}`]);
      }
      expect((await linesOf(id)).length).toBe(before + 1);
      // Back to where each round starts.
      await editPayment(kale, id, paymentForm(supplier.id, { amount: "500" }), now.updatedAt.toISOString());
    }
    await removePayment(kale, id);
  });

  it("Add payment sent twice at the very same moment with one key: one payment, one line in the log, one new vendor, and both presses are answered with it", async () => {
    for (let round = 0; round < 12; round += 1) {
      const addKey = newPaymentKey();
      const company = `Double Tap Supply ${round}`;
      const sent = () => addPayment(kale, { ...paymentForm("new", { amount: "40" }), newVendor: company, addKey });
      const [first, second] = await together(sent, sent, round % 3);
      expect([first.ok, second.ok]).toEqual([true, true]);
      if (first.ok && second.ok) expect(second.value).toEqual(first.value);
      expect(await asSystem((db) => db.select().from(payments).where(eq(payments.id, addKey)))).toHaveLength(1);
      expect((await linesOf(addKey)).map((line) => line.action)).toEqual(["payment.added"]);
      expect(await asSystem((db) => db.select().from(vendors).where(eq(vendors.company, company)))).toHaveLength(1);
    }
  });

  it("payments added, changed and removed at the same moment: the sums are always exactly the payments that are there", async () => {
    const supplier = await addVendor(kale, form({ company: "Northside Wiring" }));
    const quote = await addQuote(kale, quoteForm(supplier.id, { project: "Greenhouse wiring" }));
    /** What the database says the sums are, against the rows added up one by one. */
    const sumsAgree = async () => {
      const rows = (await asSystem((db) => db.select().from(payments))).filter((row) => row.removedAt === null);
      const added = rows.reduce((sum, row) => sum + row.amountCents, BigInt(0));
      expect((await asSystem((db) => paymentTotals(db))).cents.all).toBe(String(added));
      const ofQuote = rows.filter((row) => row.quoteId === quote.id);
      const paid = await asSystem((db) => listPaymentsOfQuote(db, quote.id));
      expect([paid.count, paid.totalCents]).toEqual([ofQuote.length, String(ofQuote.reduce((sum, row) => sum + row.amountCents, BigInt(0)))]);
    };
    for (let round = 0; round < 12; round += 1) {
      // Two payments for the same quote at once: both are saved, and both are in the sum.
      const [first, second] = await together(
        () => addPayment(kale, paymentForm(supplier.id, { amount: "100.10", quoteId: quote.id })),
        () => addPayment(casey, paymentForm(supplier.id, { amount: "200.20", quoteId: quote.id })),
        round % 3,
      );
      expect(first.ok && second.ok).toBe(true);
      await sumsAgree();
      if (!first.ok || !second.ok) continue;
      // Save against Remove on one of them: either the save came first, or it is refused because the payment was removed.
      const id = first.value.id;
      await sleep(3);
      const seen = (await asSystem((db) => loadPayment(db, id)))!.updatedAt.toISOString();
      const [saved, removed] = await together(
        () => editPayment(kale, id, paymentForm(supplier.id, { amount: "150", quoteId: quote.id }), seen),
        () => removePayment(casey, id),
        round % 3,
      );
      expect(removed.ok).toBe(true);
      if (!saved.ok) {
        expect(shown(saved)).toBe(
          "Casey removed this payment while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
        );
      }
      const now = (await asSystem((db) => loadPayment(db, id)))!;
      expect(now.removedByName).toBe("Casey");
      expect(now.amount).toBe(saved.ok ? "$150.00" : "$100.10");
      await sumsAgree();
    }
    // Twelve payments of $200.20 are left for the quote, and nothing else.
    expect(await asSystem((db) => listPaymentsOfQuote(db, quote.id))).toMatchObject({ count: 12, total: "$2,402.40" });
  });
  it("two people save the same to-do from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const { id } = await addTodo(kale, todoForm({}));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await asSystem((db) => loadTodo(db, id, TODAY)))!.updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => editTodo(kale, id, todoForm({ title: `Call the electrician, round ${round}` }), seen),
        () => editTodo(casey, id, todoForm({ dueDate: `2026-12-${String(round + 1).padStart(2, "0")}` }), seen),
        round % 3,
      );
      // Exactly one of the two was saved.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = (await asSystem((db) => loadTodo(db, id, TODAY)))!;
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this to-do while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ title: `Call the electrician, round ${round}`, dueDate: null });
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this to-do while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ title: "Call the electrician", dueDate: `2026-12-${String(round + 1).padStart(2, "0")}` });
      }
      expect((await linesOf(id)).length).toBe(before + 1);
      // Back to where each round starts.
      await editTodo(kale, id, todoForm({}), now.updatedAt.toISOString());
    }
  });

  it("a tick against a save, and two ticks at once: the save is refused or came first, a tick is never lost, and nothing is logged twice", async () => {
    const { id } = await addTodo(kale, todoForm({ title: "Order the open sign" }));
    for (let round = 0; round < 12; round += 1) {
      await setTodoStatus(kale, id, "open");
      await sleep(3);
      const seen = (await asSystem((db) => loadTodo(db, id, TODAY)))!.updatedAt.toISOString();
      const [saved, ticked] = await together(
        () => editTodo(kale, id, todoForm({ title: "Order the open sign", dueDate: `2026-12-${String(round + 1).padStart(2, "0")}` }), seen),
        () => tickTodo(casey, id, true),
        round % 3,
      );
      expect(ticked.ok).toBe(true);
      if (!saved.ok) {
        expect(shown(saved)).toBe(
          "Casey changed this to-do while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
      }
      // Whichever came first, the to-do is done, and Casey is who set that.
      const now = (await asSystem((db) => loadTodo(db, id, TODAY)))!;
      expect(now).toMatchObject({ status: "done", statusByName: "Casey", dueDate: saved.ok ? `2026-12-${String(round + 1).padStart(2, "0")}` : now.dueDate });

      // Two people tick the same box back at the same moment: both presses are taken, and it is logged once.
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => tickTodo(kale, id, false),
        () => tickTodo(casey, id, false),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
      const after = (await asSystem((db) => loadTodo(db, id, TODAY)))!;
      expect(after.status).toBe("open");
      expect(["Kale", "Casey"]).toContain(after.statusByName);
      expect((await linesOf(id)).length).toBe(before + 1);

      // The same for the status chosen on the to-do's own page: In progress from both at once is one change.
      const [startedByKale, startedByCasey] = await together(
        () => setTodoStatus(kale, id, "in_progress"),
        () => setTodoStatus(casey, id, "in_progress"),
        round % 3,
      );
      expect(startedByKale.ok && startedByCasey.ok).toBe(true);
      expect((await asSystem((db) => loadTodo(db, id, TODAY)))!.status).toBe("in_progress");
      expect((await linesOf(id)).length).toBe(before + 2);
    }
    await removeTodo(kale, id);
  });

  it("two people save the same milestone from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const supplier = await addVendor(kale, form({ company: "Prairie Sign Works, installs" }));
    const quote = await addQuote(kale, quoteForm(supplier.id, { project: "Front sign", workDate: "2027-01-20" }));
    const { id } = await addMilestone(kale, milestoneForm({}));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await asSystem((db) => loadMilestone(db, id, TODAY)))!.updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      // One ties it to the quote, the other gives it another date of its own.
      const [byKale, byCasey] = await together(
        () => editMilestone(kale, id, milestoneForm({ tiedTo: tieValue("quote", quote.id) }), seen),
        () => editMilestone(casey, id, milestoneForm({ targetDate: `2027-03-${String(round + 1).padStart(2, "0")}` }), seen),
        round % 3,
      );
      // Exactly one of the two was saved: a milestone is never tied and dated by itself at once.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = (await asSystem((db) => loadMilestone(db, id, TODAY)))!;
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this milestone while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ date: "2027-01-20", targetDate: null, status: null, tie: { kind: "quote", id: quote.id } });
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this milestone while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ date: `2027-03-${String(round + 1).padStart(2, "0")}`, status: "not_started", tie: null });
      }
      expect((await linesOf(id)).length).toBe(before + 1);
      // Back to where each round starts.
      await editMilestone(kale, id, milestoneForm({}), now.updatedAt.toISOString());
    }
  });

  it("two people set a milestone's status at the same moment: both presses are taken, and the milestone says who set the status it has", async () => {
    const { id } = await addMilestone(kale, milestoneForm({ name: "Staff hired" }));
    for (let round = 0; round < 12; round += 1) {
      await setMilestoneStatus(kale, id, "not_started");
      const [byKale, byCasey] = await together(
        () => setMilestoneStatus(kale, id, "in_progress"),
        () => setMilestoneStatus(casey, id, "done"),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
      const milestone = (await asSystem((db) => loadMilestone(db, id, TODAY)))!;
      // The last press won, and the database stamped that person.
      expect([
        ["in_progress", "Kale"],
        ["done", "Casey"],
      ]).toContainEqual([milestone.status, milestone.statusByName]);

      // The same status from both at once is one change, recorded once.
      const before = (await linesOf(id)).length;
      const [sameByKale, sameByCasey] = await together(
        () => setMilestoneStatus(kale, id, "not_started"),
        () => setMilestoneStatus(casey, id, "not_started"),
        round % 3,
      );
      expect(sameByKale.ok && sameByCasey.ok).toBe(true);
      expect((await linesOf(id)).length).toBe(before + 1);
    }
  });

  it("a status press against a save that ties the milestone: the status is set first and then cleared by the tie, or it is refused; never both a tie and a status", async () => {
    const supplier = await addVendor(kale, form({ company: "Prairie Sign Works, lettering" }));
    const quote = await addQuote(kale, quoteForm(supplier.id, { project: "Window lettering", workDate: "2027-01-22" }));
    const { id } = await addMilestone(kale, milestoneForm({ name: "Lettering done" }));
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await asSystem((db) => loadMilestone(db, id, TODAY)))!.updatedAt.toISOString();
      const [tied, set] = await together(
        () => editMilestone(kale, id, milestoneForm({ name: "Lettering done", tiedTo: tieValue("quote", quote.id) }), seen),
        () => setMilestoneStatus(casey, id, "in_progress"),
        round % 3,
      );
      // Each of the two is either taken or refused in plain words: never the general error.
      if (!tied.ok) {
        expect(shown(tied)).toBe(
          "Casey changed this milestone while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
      }
      if (!set.ok) expect(shown(set)).toBe("This milestone takes its status from the quote it is tied to. Change it there.");
      expect(tied.ok || set.ok).toBe(true);
      const now = (await asSystem((db) => loadMilestone(db, id, TODAY)))!;
      if (tied.ok) expect(now).toMatchObject({ tie: { kind: "quote" }, status: null, targetDate: null, statusAt: null });
      else expect(now).toMatchObject({ tie: null, status: "in_progress", statusByName: "Casey" });
      // Back to where each round starts: tied to nothing, Not started.
      await editMilestone(kale, id, milestoneForm({ name: "Lettering done", status: "not_started" }), now.updatedAt.toISOString());
    }
  });

  it("the same file recorded twice at the same moment is one document, with one link and one line in the log", async () => {
    const supplier = await addVendor(kale, form({ company: "Prairie Sign Works, files" }));
    const quote = await addQuote(kale, quoteForm(supplier.id, { project: "Sign with files" }));
    for (let round = 0; round < 12; round += 1) {
      const key = await storeFile(sampleFile.pdf(`twice ${round}`));
      const press = (by: Actor) => () => recordDocument(by, { key, name: `Twice ${round}.pdf`, attachTo: { kind: "quote", id: quote.id } });
      const [first, second] = await together(press(kale), press(round % 2 ? casey : kale), round % 3);
      // Both presses are answered with the same document.
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) continue;
      expect(second.value.id).toBe(first.value.id);
      const stored = await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)));
      expect(stored).toHaveLength(1);
      expect(await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, first.value.id)))).toHaveLength(1);
      expect((await linesOf(first.value.id)).map((line) => line.action)).toEqual(["document.added"]);
    }
  });

  it("two people link a document to the same section, and take it off again, at the same moment: one link, one change each time", async () => {
    const signage = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Signage")!.id;
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("linked at once")), name: "Linked at once.pdf" });
    const live = async () => (await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)))).filter((link) => link.removedAt === null);
    for (let round = 0; round < 12; round += 1) {
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => linkDocumentToSection(kale, id, signage),
        () => linkDocumentToSection(casey, id, signage),
        round % 3,
      );
      // Both presses are taken; the document is linked there once, and it is written down once.
      expect(byKale.ok && byCasey.ok).toBe(true);
      const [link, ...more] = await live();
      expect(more).toEqual([]);
      expect((await linesOf(id)).length).toBe(before + 1);
      const [offByKale, offByCasey] = await together(
        () => takeOffDocument(kale, link.id),
        () => takeOffDocument(casey, link.id),
        round % 3,
      );
      expect(offByKale.ok && offByCasey.ok).toBe(true);
      expect(await live()).toEqual([]);
      expect((await linesOf(id)).slice(before + 1).map((line) => line.action)).toEqual(["document.taken_off"]);
    }
  });

  it("two people put the same document from the library on the same quote at the same moment: one link, written down once", async () => {
    const supplier = await addVendor(kale, form({ company: "Canopy Makers" }));
    const quote = await addQuote(kale, quoteForm(supplier.id, { project: "Awning" }));
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("chosen at once")), name: "Chosen at once.pdf" });
    for (let round = 0; round < 12; round += 1) {
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => linkDocumentToRecord(kale, id, { kind: "quote", id: quote.id }),
        () => linkDocumentToRecord(casey, id, { kind: "quote", id: quote.id }),
        round % 3,
      );
      expect([byKale.ok, byCasey.ok]).toEqual([true, true]);
      const live = (await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)))).filter((link) => link.removedAt === null);
      expect(live).toHaveLength(1);
      expect((await linesOf(id)).slice(before).map((line) => line.action)).toEqual(["document.linked"]);
      await takeOffDocument(kale, live[0].id);
    }
  });

  it("two people save the same document from pages opened at the same time: one goes through, the other is told who changed it", async () => {
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("two at once")), name: "Two at once.pdf" });
    const document = async () => (await asSystem((db) => loadDocument(db, id)))!;
    for (let round = 0; round < 12; round += 1) {
      await sleep(3);
      const seen = (await document()).updatedAt.toISOString();
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => editDocument(kale, id, { name: `Kale's name ${round}.pdf`, businessTag: "" }, seen),
        () => editDocument(casey, id, { name: `Casey's name ${round}.pdf`, businessTag: "both" }, seen),
        round % 3,
      );
      // Exactly one of the two was saved.
      expect([byKale.ok, byCasey.ok].filter(Boolean)).toHaveLength(1);
      const now = await document();
      if (byKale.ok) {
        expect(shown(byCasey)).toBe(
          "Kale changed this document while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ name: `Kale's name ${round}.pdf`, businessTag: null });
      } else {
        expect(shown(byKale)).toBe(
          "Casey changed this document while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
        );
        expect(now).toMatchObject({ name: `Casey's name ${round}.pdf`, businessTag: "both" });
      }
      expect((await linesOf(id)).length).toBe(before + 1);
    }
  });

  it("a rename in the row against Remove, and two renames at once: each is taken or refused in plain words, and nothing is logged twice", async () => {
    for (let round = 0; round < 12; round += 1) {
      const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf(`renamed at once ${round}`)), name: `IMG_${round}.pdf` });
      const [first, second] = await together(
        () => renameDocument(kale, id, "Shop front.pdf"),
        () => renameDocument(casey, id, "Shop front.pdf"),
        round % 3,
      );
      // The same name from two people at once is one change.
      expect(first.ok && second.ok).toBe(true);
      expect([first, second].map((press) => (press.ok ? press.value.changed : null)).sort()).toEqual([false, true]);
      expect((await linesOf(id)).map((line) => line.action)).toEqual(["document.added", "document.changed"]);
      const [renamed, removed] = await together(
        () => renameDocument(kale, id, `Shop front ${round}.pdf`),
        () => removeDocument(casey, id),
        round % 3,
      );
      expect(removed.ok).toBe(true);
      if (!renamed.ok) expect(shown(renamed)).toBe("That document was removed. Restore it first.");
      const now = (await asSystem((db) => loadDocument(db, id)))!;
      expect([now.name, now.removedByName]).toEqual([renamed.ok ? `Shop front ${round}.pdf` : "Shop front.pdf", "Casey"]);
    }
  });

  it("two people remove the same document, and restore it, at the same moment: one change each time, written down once", async () => {
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("removed at once")), name: "Removed at once.pdf" });
    const now = async () => (await asSystem((db) => loadDocument(db, id)))!;
    for (let round = 0; round < 12; round += 1) {
      const before = (await linesOf(id)).length;
      const [byKale, byCasey] = await together(
        () => removeDocument(kale, id),
        () => removeDocument(casey, id),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
      expect((await now()).removedAt).not.toBeNull();
      const [backByKale, backByCasey] = await together(
        () => restoreDocument(kale, id),
        () => restoreDocument(casey, id),
        round % 3,
      );
      expect(backByKale.ok && backByCasey.ok).toBe(true);
      expect((await now()).removedAt).toBeNull();
      expect((await linesOf(id)).slice(before).map((line) => line.action)).toEqual(["document.removed", "document.restored"]);
    }
  });

  it("a file taken off a proposal in the very moment it is approved: it comes off first, or it stays and the person is told why; never the general error", async () => {
    const wages = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Wages")!.id;
    const text = (words: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] });
    for (let round = 0; round < 16; round += 1) {
      const proposal = await createProposal(kale, { kind: "decision", sectionId: wages, title: `Wage rule ${round}`, proposedOfficial: text(`Wage rule ${round}.`) });
      const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf(`paper ${round}`)), name: `Paper ${round}.pdf`, attachTo: { kind: "proposal", id: proposal } });
      const [link] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)));
      const [approved, takenOff] = await together(
        () => approveProposal(casey, proposal, { revision: 1 }),
        () => takeOffDocument(kale, link.id),
        round % 4,
      );
      expect(approved.ok).toBe(true);
      const [decided] = await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, proposal)));
      expect(decided.status).toBe("approved");
      const [after] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.id, link.id)));
      if (takenOff.ok) {
        expect(after.removedBy).toBe(kale.id);
        expect((await linesOf(id)).map((line) => line.action)).toEqual(["document.added", "document.taken_off"]);
      } else {
        expect(shown(takenOff)).toBe(DECIDED_KEEPS_FILES);
        expect(after.removedAt).toBeNull();
        expect((await linesOf(id)).map((line) => line.action)).toEqual(["document.added"]);
      }
      // Once it is decided, the file stays, whoever asks.
      if (!takenOff.ok) await expect(takeOffDocument(casey, link.id)).rejects.toThrow(DECIDED_KEEPS_FILES);
    }
  });

  it("a file is not taken off a proposal while that proposal is being approved: taking it off waits, and then sees the decision", async () => {
    const wages = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Wages")!.id;
    const text = (words: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] });
    const proposal = await createProposal(kale, { kind: "decision", sectionId: wages, title: "Wage rule, held", proposedOfficial: text("Wage rule, held.") });
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.pdf("paper, held")), name: "Paper, held.pdf", attachTo: { kind: "proposal", id: proposal } });
    const [link] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.documentId, id)));
    /** How many presses are waiting for someone else to finish, in this test's database. */
    const waiting = async () => {
      const result: unknown = await asSystem((db) =>
        db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`),
      );
      // (A real server hands back the rows themselves.)
      return (result as { n: number }[])[0].n;
    };
    const until = async (enough: () => Promise<boolean>) => {
      for (let tries = 0; tries < 200 && !(await enough()); tries += 1) await sleep(25);
    };

    // Someone holds the proposal's section for a moment. Approving holds the proposal, then waits for its section:
    // so the approval is under way, with the proposal still reading "open" to everyone else, for as long as we like.
    let letGo!: () => void;
    const released = new Promise<void>((resolve) => (letGo = resolve));
    let nowHeld!: () => void;
    const held = new Promise<void>((resolve) => (nowHeld = resolve));
    const holder = asSystem((db) =>
      db.transaction(async (tx) => {
        await tx.select({ id: sections.id }).from(sections).where(eq(sections.id, wages)).for("update");
        nowHeld();
        await released;
      }),
    );
    await held;
    try {
      const approving = settle(approveProposal(casey, proposal, { revision: 1 }));
      await until(async () => (await waiting()) >= 1);
      expect(await waiting()).toBe(1);
      let finished = false;
      const takingOff = settle(takeOffDocument(kale, link.id)).then((result) => {
        finished = true;
        return result;
      });
      // Taking the file off does not go through on what the proposal said before: it waits for the approval.
      await until(async () => finished || (await waiting()) >= 2);
      expect([finished, await waiting()]).toEqual([false, 2]);
      letGo();
      await holder;
      expect((await approving).ok).toBe(true);
      expect(shown(await takingOff)).toBe(DECIDED_KEEPS_FILES);
    } finally {
      letGo();
      await holder;
    }
    const [after] = await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.id, link.id)));
    expect(after.removedAt).toBeNull();
    expect((await linesOf(id)).map((line) => line.action)).toEqual(["document.added"]);
  });

  /**
   * The buttons that hold nothing typed: Remove, Restore and a status. Two
   * people pressing the same one at the same moment is one change, written
   * down once, in the name of whoever came first; the other press finds it
   * done and quietly changes nothing. Nobody is shown an error.
   */
  type Press = (by: Actor, id: string) => Promise<void>;
  type Kind = {
    name: string;
    words: string;
    make: () => Promise<string>;
    remove: Press;
    restore: Press;
    removedBy: (id: string) => Promise<{ removedAt: Date | null; removedBy: string | null }>;
    /** Where the kind has a status: how it is set, the one each round starts from, and another one. */
    status?: { set: (by: Actor, id: string, status: string) => Promise<void>; start: string; other: string };
  };
  const supplierId = async () => (await addVendor(kale, form({ company: "Lakeside Lumber" }))).id;
  const kinds: Kind[] = [
    {
      name: "vendor",
      words: "vendor",
      make: supplierId,
      remove: removeVendor,
      restore: restoreVendor,
      removedBy: async (id) => (await asSystem((db) => db.select().from(vendors).where(eq(vendors.id, id))))[0],
    },
    {
      name: "order",
      words: "order deadline",
      make: async () => (await addOrder(kale, { vendorId: await supplierId(), what: "Fence boards", dueDate: "2026-12-10", businessTag: "" })).id,
      remove: removeOrder,
      restore: restoreOrder,
      removedBy: async (id) => (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.id, id))))[0],
      status: { set: setOrderStatus, start: "not_started", other: "submitted" },
    },
    {
      name: "quote",
      words: "quote",
      make: async () => (await addQuote(kale, quoteForm(await supplierId(), { project: "Back fence" }))).id,
      remove: removeQuote,
      restore: restoreQuote,
      removedBy: async (id) => (await asSystem((db) => db.select().from(quotes).where(eq(quotes.id, id))))[0],
      status: { set: setQuoteStatus, start: "requested", other: "approved" },
    },
    {
      name: "payment",
      words: "payment",
      make: async () => (await addPayment(kale, paymentForm(await supplierId(), { amount: "75" }))).id,
      remove: removePayment,
      restore: restorePayment,
      removedBy: async (id) => (await asSystem((db) => db.select().from(payments).where(eq(payments.id, id))))[0],
    },
    {
      name: "todo",
      words: "to-do",
      make: async () => (await addTodo(kale, todoForm({ title: "Order fence boards" }))).id,
      remove: removeTodo,
      restore: restoreTodo,
      removedBy: async (id) => (await asSystem((db) => db.select().from(todos).where(eq(todos.id, id))))[0],
      status: { set: setTodoStatus, start: "open", other: "in_progress" },
    },
    {
      name: "milestone",
      words: "milestone",
      make: async () => (await addMilestone(kale, milestoneForm({ name: "Fence up" }))).id,
      remove: removeMilestone,
      restore: restoreMilestone,
      removedBy: async (id) => (await asSystem((db) => db.select().from(milestones).where(eq(milestones.id, id))))[0],
      status: { set: setMilestoneStatus, start: "not_started", other: "in_progress" },
    },
  ];

  it.each(kinds)(
    "two people remove the same $name, and restore it, at the same moment: one change each time, written down once, in the first one's name",
    async (kind) => {
      const id = await kind.make();
      for (let round = 0; round < 12; round += 1) {
        const before = (await linesOf(id)).length;
        const [byKale, byCasey] = await together(
          () => kind.remove(kale, id),
          () => kind.remove(casey, id),
          round % 3,
        );
        // Neither is shown an error, the general one least of all.
        expect([byKale.ok, byCasey.ok]).toEqual([true, true]);
        const removed = (await linesOf(id)).slice(before);
        expect(removed.map((line) => line.action)).toEqual([`${kind.name}.removed`]);
        // "Removed by" is whoever the log says removed it: the second press did not put its own name over it.
        const row = await kind.removedBy(id);
        expect(row.removedAt).not.toBeNull();
        expect(row.removedBy).toBe(removed[0].userId);

        const [backByKale, backByCasey] = await together(
          () => kind.restore(kale, id),
          () => kind.restore(casey, id),
          round % 3,
        );
        expect([backByKale.ok, backByCasey.ok]).toEqual([true, true]);
        expect((await kind.removedBy(id)).removedAt).toBeNull();
        expect((await linesOf(id)).slice(before).map((line) => line.action)).toEqual([`${kind.name}.removed`, `${kind.name}.restored`]);
      }
    },
  );

  it.each(kinds.filter((kind) => kind.status))(
    "two people set a $name to the same status at the same moment: one change, written down once; and a status never lands on one that was removed in that moment",
    async (kind) => {
      const status = kind.status!;
      const id = await kind.make();
      for (let round = 0; round < 12; round += 1) {
        await status.set(kale, id, status.start);
        const before = (await linesOf(id)).length;
        const [byKale, byCasey] = await together(
          () => status.set(kale, id, status.other),
          () => status.set(casey, id, status.other),
          round % 3,
        );
        expect([byKale.ok, byCasey.ok]).toEqual([true, true]);
        expect((await linesOf(id)).slice(before).map((line) => line.action)).toEqual([`${kind.name}.status_set`]);

        // Remove against a status press: the status came first, or it is refused because the record was removed.
        await status.set(kale, id, status.start);
        const start = (await linesOf(id)).length;
        const [removal, press] = await together(
          () => kind.remove(kale, id),
          () => status.set(casey, id, status.other),
          round % 3,
        );
        expect(removal.ok).toBe(true);
        const lines = (await linesOf(id)).slice(start).map((line) => line.action);
        if (press.ok) {
          expect(lines).toEqual([`${kind.name}.status_set`, `${kind.name}.removed`]);
        } else {
          expect(shown(press)).toBe(`That ${kind.words} was removed. Restore it first.`);
          expect(lines).toEqual([`${kind.name}.removed`]);
        }
        await kind.restore(kale, id);
      }
    },
  );

  // Pictures inside text (slice 5). A document a text shows cannot be
  // removed. Remove holds the document's row and then asks which texts
  // show it; a save that adds the picture holds the same row before it
  // writes. So the two go one after the other, whichever comes first.
  const withPicture = (text: string, documentId: string) => ({
    type: "doc" as const,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }, { type: "picture", attrs: { documentId } }],
  });

  it("Remove against a save that adds the picture: the save lands and the document stays, or the document is removed and the save is refused; never a text that shows a removed picture", async () => {
    let savedFirst = 0;
    let removedFirst = 0;
    for (let round = 0; round < 24; round += 1) {
      const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.png(`race ${round}`)), name: `Race ${round}.png`, forText: true });
      const save = () => addNote(casey, { body: withPicture(`round ${round}`, id) });
      const remove = () => removeDocument(kale, id);
      // Every third round the Remove starts first.
      const [saved, removed] = round % 3 === 2 ? (await together(remove, save, round % 2)).reverse() : await together(save, remove, round % 4);
      const row = (await asSystem((db) => loadDocument(db, id)))!;
      if (saved.ok) {
        // The note shows it, so it is still in Documents, and the Remove was told why.
        expect(row.removedAt).toBeNull();
        expect(row.textUses).toHaveLength(1);
        expect(shown(removed)).toMatch(/^This picture is shown in text \(Note by Casey, .*\), so it stays in Documents\./);
        savedFirst += 1;
      } else {
        expect(shown(saved)).toBe(
          "A picture in this text was removed from Documents, so nothing was saved. Take that picture out, or restore it in Documents, then save again.",
        );
        expect(removed.ok).toBe(true);
        expect(row.removedAt).not.toBeNull();
        expect(row.textUses).toEqual([]);
        removedFirst += 1;
      }
    }
    expect(savedFirst + removedFirst).toBe(24);
  });

  it("two saves that add the same picture at the same moment both go through", async () => {
    const { id } = await recordDocument(kale, { key: await storeFile(sampleFile.png("twice")), name: "Twice.png", forText: true });
    for (let round = 0; round < 10; round += 1) {
      const [byKale, byCasey] = await together(
        () => addNote(kale, { body: withPicture(`kale ${round}`, id) }),
        () => addNote(casey, { body: withPicture(`casey ${round}`, id) }),
        round % 3,
      );
      expect(byKale.ok && byCasey.ok).toBe(true);
    }
    expect((await asSystem((db) => loadDocument(db, id)))!.textUses).toHaveLength(20);
  });
});
