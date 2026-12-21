import { eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { documents, milestones, orderDeadlines, payments, quotes, todos, vendors } from "@/db/schema";
import { recordDocument, removeDocument, restoreDocument } from "@/lib/documents";
import { addMilestone, removeMilestone, restoreMilestone } from "@/lib/milestones";
import { addOrder, removeOrder, restoreOrder } from "@/lib/orders";
import { addPayment, removePayment, restorePayment } from "@/lib/payments";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote, restoreQuote } from "@/lib/quotes";
import { addTodo, removeTodo, restoreTodo } from "@/lib/todos";
import { addVendor, removeVendor, restoreVendor } from "@/lib/vendors";
import { actorFor, refusal, withTestDatabase } from "./helpers/db";
import { sampleFile, storeFile, withTestFiles } from "./helpers/files";

withTestDatabase();
withTestFiles();

/**
 * Who removed a record, and when, straight at the database as an Owner,
 * around the app's own checks (step 0020): a record is removed only from
 * "not removed". Once it is removed, nobody can put another name or
 * another time on that removal; it can only be restored, and then removed
 * afresh. One case per kind of record, because each table attaches the
 * shared rule with its own trigger.
 */

let kale: Actor;
let casey: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
});

type Removable = PgTable & { id: typeof vendors.id; removedAt: typeof vendors.removedAt; removedBy: typeof vendors.removedBy };
type Kind = {
  name: string;
  /** How the database's refusal starts: the words the table attached the rule with. */
  words: string;
  table: Removable;
  make: () => Promise<string>;
  remove: (by: Actor, id: string) => Promise<void>;
  restore: (by: Actor, id: string) => Promise<void>;
};
const supplier = async () =>
  (
    await addVendor(kale, {
      name: "",
      company: "Prairie Sign Works",
      phone: "",
      email: "",
      handles: "",
      businessTag: "",
      lastContacted: "",
      notes: null,
    })
  ).id;

const kinds: Kind[] = [
  { name: "vendor", words: "A vendor", table: vendors as unknown as Removable, make: supplier, remove: removeVendor, restore: restoreVendor },
  {
    name: "order deadline",
    words: "An order deadline",
    table: orderDeadlines as unknown as Removable,
    make: async () => (await addOrder(kale, { vendorId: await supplier(), what: "Sign posts", dueDate: "2026-12-10", businessTag: "" })).id,
    remove: removeOrder,
    restore: restoreOrder,
  },
  {
    name: "quote",
    words: "A quote",
    table: quotes as unknown as Removable,
    make: async () =>
      (
        await addQuote(kale, {
          project: "Front sign",
          vendorId: await supplier(),
          amount: "4200",
          receivedOn: "",
          validUntil: "",
          workDate: "",
          businessTag: "garden_center",
          sectionId: "",
          notes: null,
        })
      ).id,
    remove: removeQuote,
    restore: restoreQuote,
  },
  {
    name: "payment",
    words: "A payment",
    table: payments as unknown as Removable,
    make: async () =>
      (
        await addPayment(kale, {
          paidOn: "2026-11-10",
          vendorId: await supplier(),
          amount: "100",
          method: "check",
          purpose: "",
          businessTag: "garden_center",
          quoteId: "",
        })
      ).id,
    remove: removePayment,
    restore: restorePayment,
  },
  {
    name: "to-do",
    words: "A to-do",
    table: todos as unknown as Removable,
    make: async () =>
      (await addTodo(kale, { title: "Call the sign shop", description: null, assignedTo: "", dueDate: "", businessTag: "", sectionId: "" })).id,
    remove: removeTodo,
    restore: restoreTodo,
  },
  {
    name: "milestone",
    words: "A milestone",
    table: milestones as unknown as Removable,
    make: async () => (await addMilestone(kale, { name: "Sign installed", assignedTo: "", tiedTo: "", targetDate: "2027-02-01" })).id,
    remove: removeMilestone,
    restore: restoreMilestone,
  },
  {
    name: "document",
    words: "A document",
    table: documents as unknown as Removable,
    make: async () => (await recordDocument(kale, { key: await storeFile(sampleFile.pdf("sign permit")), name: "Sign permit.pdf" })).id,
    remove: removeDocument,
    restore: restoreDocument,
  },
];

describe("database rules: a removed record keeps who removed it and when", () => {
  it.each(kinds)("a $name that is removed cannot be removed a second time, by anyone; restored, it can be removed afresh", async (kind) => {
    const { table } = kind;
    const id = await kind.make();
    const stored = async () => (await asSystem((db) => db.select({ removedAt: table.removedAt, removedBy: table.removedBy }).from(table).where(eq(table.id, id))))[0];
    const stamp = (by: Actor, values: { removedAt: Date | ReturnType<typeof sql>; removedBy?: string }) =>
      asUser(by.id, (tx) => tx.update(table).set(values).where(eq(table.id, id)).returning({ id: table.id }));
    const KEEPS = new RegExp(`42501: [\\s\\S]*${kind.words} that is removed keeps when it was removed`);

    await kind.remove(kale, id);
    const removed = await stored();
    expect(removed.removedBy).toBe(kale.id);
    expect(removed.removedAt).not.toBeNull();

    // The other Owner, in their own name, at the real time: exactly what the app's own Remove would send.
    expect(await refusal(stamp(casey, { removedAt: new Date(), removedBy: casey.id }))).toMatch(KEEPS);
    // With no name sent (the database would fill in the person asking).
    expect(await refusal(stamp(casey, { removedAt: new Date() }))).toMatch(KEEPS);
    // With the database's own clock.
    expect(await refusal(stamp(casey, { removedAt: sql`now()`, removedBy: casey.id }))).toMatch(KEEPS);
    // Nor by the person who removed it: the time stays as well.
    expect(await refusal(stamp(kale, { removedAt: new Date(), removedBy: kale.id }))).toMatch(KEEPS);
    expect(await stored()).toEqual(removed);
    // The same time sent again changes nothing and is no removal: it is let through.
    expect(await stamp(kale, { removedAt: removed.removedAt! })).toHaveLength(1);
    expect(await stored()).toEqual(removed);

    // Restoring is still open to the other Owner, and after it the record is removed afresh, in that person's name.
    await kind.restore(casey, id);
    expect(await stored()).toEqual({ removedAt: null, removedBy: null });
    await kind.remove(casey, id);
    const again = await stored();
    expect(again.removedBy).toBe(casey.id);
    expect(again.removedAt!.getTime()).toBeGreaterThanOrEqual(removed.removedAt!.getTime());
  });
});
