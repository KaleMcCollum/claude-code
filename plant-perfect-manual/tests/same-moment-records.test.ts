import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem } from "@/db/client";
import { activityLog, orderDeadlines, vendors } from "@/db/schema";
import { addOrder, loadOrder, setOrderStatus } from "@/lib/orders";
import { type Actor, AppError } from "@/lib/permissions";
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
});
