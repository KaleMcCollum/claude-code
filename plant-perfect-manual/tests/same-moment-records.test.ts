import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, orderDeadlines, payments, vendors } from "@/db/schema";
import { addOrder, loadOrder, setOrderStatus } from "@/lib/orders";
import { type PaymentInput, addPayment, editPayment, listPaymentsOfQuote, loadPayment, paymentTotals, removePayment } from "@/lib/payments";
import { type Actor, AppError } from "@/lib/permissions";
import { type QuoteInput, addQuote, editQuote, loadQuote, setQuoteStatus } from "@/lib/quotes";
import { type VendorInput, addVendor, editVendor, loadVendor, removeVendor } from "@/lib/vendors";
import { actorFor, withTestDatabase } from "./helpers/db";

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
});
