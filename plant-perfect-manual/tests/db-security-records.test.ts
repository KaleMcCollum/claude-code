import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { orderDeadlines, payments, quotes, roles, sections, vendors } from "@/db/schema";
import { type Actor, PERMISSIONS } from "@/lib/permissions";
import type { RichDoc } from "@/lib/richtext";
import { removeUser } from "@/lib/users";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Operations records (Phase 4), straight at the database as each kind of
 * person, around the app's own checks: vendors, order deadlines, quotes
 * and payments.
 *
 * Exactly one thing is wrong in each attempt, and each test checks WHY it
 * was refused, so no rule can be taken away unnoticed behind another.
 * (That the times are the real time is in tests/db-security-times.test.ts;
 * that every table has row level security and nothing can be deleted is
 * also checked for all tables at once in tests/db-security.test.ts.)
 */

const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const OLD = new Date("2020-01-01T15:00:00Z");
function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}
const HOURS = 60 * 60 * 1000;
const isNow = (time: Date | null) => time !== null && Math.abs(time.getTime() - Date.now()) < HOURS;
const TAB = String.fromCodePoint(0x0009);
const LINE_BREAK = String.fromCodePoint(0x000a);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);

let kale: Actor;
let casey: Actor;
let karen: Actor;
/** Someone who may do everything an Owner may, except manage records. */
let almost: Actor;
/** Someone who may read and manage records, and nothing else. */
let keeper: Actor;
/** Someone who was removed. */
let gone: Actor;
const NOBODY = "00000000-0000-4000-8000-000000000000";

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await asSystem((db) =>
    db.insert(roles).values([
      { key: "almost", name: "Almost an Owner", permissions: PERMISSIONS.filter((permission) => permission !== "manage_records") },
      { key: "keeper", name: "Record keeper", permissions: ["read", "manage_records"] },
    ]),
  );
  almost = await insertUser("Al", "al@example.com", "almost");
  keeper = await insertUser("Kit", "kit@example.com", "keeper");
  gone = await insertUser("Gus", "gus@example.com", "owner");
  await removeUser(kale, gone.id);
});

describe("database rules: who may manage records", () => {
  it("Owners hold the permission, Advisors do not", async () => {
    const rows = await asSystem((db) => db.select().from(roles));
    const permissions = (key: string) => rows.find((role) => role.key === key)!.permissions;
    expect(permissions("owner")).toContain("manage_records");
    expect(permissions("owner").filter((permission) => permission === "manage_records")).toHaveLength(1);
    expect(permissions("advisor")).not.toContain("manage_records");
    expect(PERMISSIONS).toContain("manage_records");
    expect(kale.permissions).toContain("manage_records");
    expect(karen.permissions).not.toContain("manage_records");
  });
});

describe("database rules: vendors", () => {
  type NewVendor = typeof vendors.$inferInsert;
  let n = 0;
  /** Add a vendor straight at the database, with `wrong` changed from what the app sends. */
  const add = (wrong: Partial<NewVendor> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(vendors)
        .values({ company: `Made-up Supply ${n}`, createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
        .returning(),
    );
  };
  const change = (id: string, values: Partial<NewVendor>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(vendors).set(values).where(eq(vendors.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(vendors).where(eq(vendors.id, id))))[0];

  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(vendors).where(eq(vendors.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(vendors))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(vendors))).toEqual([]);
  });

  it("adding needs the permission to manage records, each permission checked on its own", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("a vendor is added in your own name, and not already removed", async () => {
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    // "Removed by" on its own is stopped by "removed means both when and who".
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*vendors_removed_when_and_who/);
  });

  it("'last changed by / at' start as who added it and when, whatever is sent", async () => {
    const [made] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(made).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, removedAt: null, removedBy: null });
    expect(made.updatedAt).toEqual(made.createdAt);
  });

  it("changing needs the permission too: without it nothing changes, silently", async () => {
    const [made] = await add({ handles: "Pots" });
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { handles: "Everything" }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ handles: "Pots", removedAt: null });
    expect(await change(made.id, { handles: "Pots and planters" }, keeper)).toMatchObject([{ handles: "Pots and planters", updatedBy: keeper.id }]);
  });

  it("every change is stamped with who made it and when, whatever is sent", async () => {
    const [made] = await add();
    const [changed] = await change(made.id, { handles: "Soil", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
  });

  it("who added a vendor and when can never be changed, and nothing can be deleted", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(vendors).set({ id: NOBODY }).where(eq(vendors.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(vendors).where(eq(vendors.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ createdBy: kale.id, createdAt: made.createdAt });
  });

  it("a vendor is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A vendor can only be removed in your own name/);
    expect((await stored(made.id)).removedAt).toBeNull();
    // Left empty, it is filled in.
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    // Who removed it cannot be re-written afterwards.
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a vendor is set only when it is removed/);
    expect(await refusal(change(made.id, { removedBy: null }))).toMatch(/Who removed a vendor is set only when it is removed/);
    // Nor can when: a vendor that is removed is not removed a second time (the cases for every kind of
    // record are in tests/db-security-removed-once.test.ts).
    expect(await refusal(change(made.id, { removedAt: new Date(Date.now() + 1000), removedBy: kale.id }, casey))).toMatch(/A vendor that is removed keeps when it was removed/);
    // Restored: "removed by" goes with "removed at", even when a name is sent.
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    // A vendor that was never removed has nobody who removed it.
    const [untouched] = await change(made.id, { removedBy: casey.id });
    expect(untouched.removedBy).toBeNull();
  });

  it("a vendor has a name or a company", async () => {
    expect(await refusal(add({ company: null }))).toMatch(/23514[\s\S]*vendors_name_or_company/);
    expect(await add({ company: null, name: "Mike" })).toHaveLength(1);
    const [made] = await add();
    expect(await refusal(change(made.id, { company: null }))).toMatch(/vendors_name_or_company/);
  });

  it("each one-line field is a line or nothing: never an empty text, never a tab, a line break or another control character", async () => {
    const lines: (keyof NewVendor & ("name" | "company" | "phone" | "email" | "handles"))[] = ["name", "company", "phone", "email", "handles"];
    for (const field of lines) {
      const rule = new RegExp(`23514[\\s\\S]*vendors_${field}_is_one_line`);
      expect(await refusal(add({ [field]: "" })), field).toMatch(rule);
      expect(await refusal(add({ [field]: `two${LINE_BREAK}lines` })), field).toMatch(rule);
      expect(await refusal(add({ [field]: `a${TAB}tab` })), field).toMatch(rule);
      expect(await refusal(add({ [field]: `a separator${LINE_SEPARATOR}` })), field).toMatch(rule);
    }
    const [made] = await add();
    expect(await refusal(change(made.id, { handles: `Pots${LINE_BREAK}` }))).toMatch(/vendors_handles_is_one_line/);
    // Anything a phone can type is fine, and so is nothing at all.
    const typed = `O'Brien & Sons / caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)}`;
    expect(await add({ name: typed, company: typed, phone: "(701) 555-0100  ext 12", email: "kim@example.com", handles: typed })).toHaveLength(1);
    expect(await add({ name: null, phone: null, email: null, handles: null })).toHaveLength(1);
  });

  it("stored notes are a document, or nothing", async () => {
    const rule = /23514[\s\S]*vendors_notes_is_document/;
    expect(await refusal(add({ notes: "just words" }))).toMatch(rule);
    expect(await refusal(add({ notes: { type: "doc" } }))).toMatch(rule);
    expect(await refusal(add({ notes: { type: "paragraph", content: [] } }))).toMatch(rule);
    expect(await refusal(add({ notes: [doc("in a list")] }))).toMatch(rule);
    expect(await add({ notes: doc("Net 30."), notesText: "Net 30." })).toHaveLength(1);
    expect(await add({ notes: null })).toHaveLength(1);
  });

  it("code with full database access is not bound by who and when, but removed still means both when and who", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(vendors)
        .values({ company: "Carried Over Co.", createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id, removedAt: OLD, removedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ createdBy: casey.id, updatedBy: karen.id, removedBy: karen.id });
    expect(carried.updatedAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(vendors).set({ createdBy: kale.id, handles: "History" }).where(eq(vendors.id, carried.id)).returning());
    expect(changed).toMatchObject({ createdBy: kale.id, updatedBy: karen.id });
    expect(changed.updatedAt).toEqual(OLD);
    const half = /23514[\s\S]*vendors_removed_when_and_who/;
    expect(await refusal(asSystem((db) => db.update(vendors).set({ removedBy: null }).where(eq(vendors.id, carried.id))))).toMatch(half);
    expect(await refusal(asSystem((db) => db.insert(vendors).values({ company: "Half removed", createdBy: kale.id, removedAt: OLD })))).toMatch(half);
  });
});

describe("database rules: order deadlines", () => {
  type NewOrder = typeof orderDeadlines.$inferInsert;
  let vendorId: string;
  let n = 0;
  /** Add an order deadline straight at the database, with `wrong` changed from what the app sends. */
  const add = (wrong: Partial<NewOrder> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(orderDeadlines)
        .values({ vendorId, what: `Made-up order ${n}`, dueDate: "2026-12-10", createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
        .returning(),
    );
  };
  const change = (id: string, values: Partial<NewOrder>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(orderDeadlines).set(values).where(eq(orderDeadlines.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(orderDeadlines).where(eq(orderDeadlines.id, id))))[0];

  beforeAll(async () => {
    const [vendor] = await asSystem((db) => db.insert(vendors).values({ company: "Red River Roasters", createdBy: kale.id }).returning());
    vendorId = vendor.id;
  });

  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(orderDeadlines).where(eq(orderDeadlines.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(orderDeadlines))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(orderDeadlines))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*order_deadlines_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
  });

  it("who set the status and when are written by the database: on a new one, who added it and when", async () => {
    const [plain] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(plain).toMatchObject({ status: "not_started", createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id });
    expect(plain.statusAt).toEqual(plain.createdAt);
    expect(plain.updatedAt).toEqual(plain.createdAt);
    // Sent with the new record, they are overwritten.
    const [forged] = await add({ status: "confirmed", statusBy: casey.id, statusAt: OLD });
    expect(forged).toMatchObject({ status: "confirmed", statusBy: kale.id });
    expect(forged.statusAt).toEqual(forged.createdAt);
  });

  it("a change of status is stamped with the person making it, now; any other change leaves the stamp alone", async () => {
    const [made] = await add();
    const [submitted] = await change(made.id, { status: "submitted" }, casey);
    expect(submitted).toMatchObject({ status: "submitted", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(isNow(submitted.statusAt)).toBe(true);
    expect(submitted.statusAt!.getTime()).toBeGreaterThanOrEqual(made.statusAt!.getTime());
    // Kale changes the date: the status is still Casey's, from when she set it.
    const [moved] = await change(made.id, { dueDate: "2026-12-12" });
    expect(moved).toMatchObject({ statusBy: casey.id, updatedBy: kale.id });
    expect(moved.statusAt).toEqual(submitted.statusAt);
    // Setting the status it already has is not a change of status.
    const [same] = await change(made.id, { status: "submitted" });
    expect(same.statusBy).toBe(casey.id);
    expect(same.statusAt).toEqual(submitted.statusAt);
    // The app cannot send the stamp itself in a change.
    expect(await refusal(change(made.id, { statusBy: kale.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { statusAt: OLD }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { status: "confirmed", statusBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ status: "submitted", statusBy: casey.id });
  });

  it("were the app ever allowed to send the stamp, the database would still write its own", async () => {
    // (The app cannot send it at all, as the test above shows. This lifts
    // that for a moment, to check the rule behind it on its own.)
    await asSystem((db) => db.execute(sql`grant update (status_at, status_by) on order_deadlines to ppf_app`));
    try {
      const [made] = await add();
      const [submitted] = await change(made.id, { status: "submitted" }, casey);
      // Sent without a change of status: left as it was.
      const [forged] = await change(made.id, { statusBy: kale.id, statusAt: OLD });
      expect(forged.statusBy).toBe(casey.id);
      expect(forged.statusAt).toEqual(submitted.statusAt);
      // Sent with a change of status: the person making it, now.
      const [confirmed] = await change(made.id, { status: "confirmed", statusBy: casey.id, statusAt: OLD });
      expect(confirmed.statusBy).toBe(kale.id);
      expect(isNow(confirmed.statusAt)).toBe(true);
    } finally {
      await asSystem((db) => db.execute(sql`revoke update (status_at, status_by) on order_deadlines from ppf_app`));
    }
    const [after] = await add();
    expect(await refusal(change(after.id, { statusBy: casey.id }))).toMatch(NOT_ALLOWED);
  });

  it("changing needs the permission too, every change is stamped, and who added it never changes", async () => {
    const [made] = await add();
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { status: "confirmed" }, reader)).toEqual([]);
      expect(await change(made.id, { what: "Everything" }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ status: "not_started", what: made.what });
    const [changed] = await change(made.id, { what: "Coffee cups", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(orderDeadlines).where(eq(orderDeadlines.id, made.id))))).toMatch(NOT_ALLOWED);
  });

  it("an order deadline is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/An order deadline can only be removed in your own name/);
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed an order deadline is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    // Removing and restoring are not changes of status.
    expect(back).toMatchObject({ statusBy: kale.id });
    expect(back.statusAt).toEqual(made.statusAt);
  });

  it("it points at a real vendor, says what is ordered on one line, and has a date and a known status", async () => {
    expect(await refusal(add({ vendorId: NOBODY }))).toMatch(/23503[\s\S]*order_deadlines_vendor_id_vendors_id_fk/);
    const what = /23514[\s\S]*order_deadlines_what_is_one_line/;
    expect(await refusal(add({ what: "" }))).toMatch(what);
    expect(await refusal(add({ what: `Cups${LINE_BREAK}and lids` }))).toMatch(what);
    expect(await refusal(add({ what: `Cups${TAB}and lids` }))).toMatch(what);
    const [made] = await add();
    expect(await refusal(change(made.id, { what: "" }))).toMatch(what);
    for (const required of [sql`vendor_id`, sql`what`, sql`due_date`, sql`status`]) {
      expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update order_deadlines set ${required} = null where id = ${made.id}`)))).toMatch(/23502/);
    }
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update order_deadlines set status = 'ordered' where id = ${made.id}`)))).toMatch(/22P02/);
    const notes = /23514[\s\S]*order_deadlines_notes_is_document/;
    expect(await refusal(add({ notes: "just words" }))).toMatch(notes);
    expect(await refusal(add({ notes: { type: "doc" } }))).toMatch(notes);
    expect(await refusal(add({ notes: { type: "paragraph", content: [] } }))).toMatch(notes);
    expect(await add({ notes: doc("72 trays."), notesText: "72 trays." })).toHaveLength(1);
  });

  it("code with full database access is not bound by who and when, but removed still means both when and who", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(orderDeadlines)
        .values({ vendorId, what: "Carried over", dueDate: "2020-02-01", status: "confirmed", statusAt: OLD, statusBy: karen.id, createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ statusBy: karen.id, updatedBy: karen.id, createdBy: casey.id });
    expect(carried.statusAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(orderDeadlines).set({ status: "submitted", statusBy: casey.id }).where(eq(orderDeadlines.id, carried.id)).returning());
    expect(changed).toMatchObject({ statusBy: casey.id, updatedBy: karen.id });
    expect(changed.statusAt).toEqual(OLD);
    expect(await refusal(asSystem((db) => db.update(orderDeadlines).set({ removedAt: OLD }).where(eq(orderDeadlines.id, carried.id))))).toMatch(
      /23514[\s\S]*order_deadlines_removed_when_and_who/,
    );
  });
});

describe("database rules: quotes", () => {
  type NewQuote = typeof quotes.$inferInsert;
  let vendorId: string;
  let n = 0;
  /** Add a quote straight at the database, with `wrong` changed from what the app sends. */
  const add = (wrong: Partial<NewQuote> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(quotes)
        .values({ project: `Made-up project ${n}`, vendorId, businessTag: "garden_center", createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
        .returning(),
    );
  };
  const change = (id: string, values: Partial<NewQuote>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(quotes).set(values).where(eq(quotes.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(quotes).where(eq(quotes.id, id))))[0];

  beforeAll(async () => {
    const [vendor] = await asSystem((db) => db.insert(vendors).values({ company: "Prairie Sign Works", createdBy: kale.id }).returning());
    vendorId = vendor.id;
  });

  it("anyone who can read may read them, amounts included; nobody else sees a row", async () => {
    const [made] = await add({ amountCents: BigInt(420050) });
    for (const reader of [kale, karen, almost, keeper]) {
      const seen = await asUser(reader.id, (tx) => tx.select().from(quotes).where(eq(quotes.id, made.id)));
      expect(seen.map((quote) => quote.amountCents)).toEqual([BigInt(420050)]);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(quotes))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(quotes))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*quotes_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("who set the status and when are written by the database: on a new one, who added it and when", async () => {
    const [plain] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(plain).toMatchObject({ status: "requested", createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id, removedAt: null, removedBy: null });
    expect(plain.statusAt).toEqual(plain.createdAt);
    expect(plain.updatedAt).toEqual(plain.createdAt);
    // Sent with the new record, they are overwritten.
    const [forged] = await add({ status: "approved", statusBy: casey.id, statusAt: OLD });
    expect(forged).toMatchObject({ status: "approved", statusBy: kale.id });
    expect(forged.statusAt).toEqual(forged.createdAt);
  });

  it("a change of status is stamped with the person making it, now; any other change leaves the stamp alone", async () => {
    const [made] = await add();
    const [received] = await change(made.id, { status: "received" }, casey);
    expect(received).toMatchObject({ status: "received", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(isNow(received.statusAt)).toBe(true);
    expect(received.statusAt!.getTime()).toBeGreaterThanOrEqual(made.statusAt!.getTime());
    // Kale changes the amount: the status is still Casey's, from when she set it.
    const [repriced] = await change(made.id, { amountCents: BigInt(100) });
    expect(repriced).toMatchObject({ statusBy: casey.id, updatedBy: kale.id });
    expect(repriced.statusAt).toEqual(received.statusAt);
    // Setting the status it already has is not a change of status.
    const [same] = await change(made.id, { status: "received" });
    expect(same.statusBy).toBe(casey.id);
    expect(same.statusAt).toEqual(received.statusAt);
    // The app cannot send the stamp itself in a change.
    expect(await refusal(change(made.id, { statusBy: kale.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { statusAt: OLD }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { status: "approved", statusBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ status: "received", statusBy: casey.id });
  });

  it("were the app ever allowed to send the stamp, the database would still write its own", async () => {
    // (The app cannot send it at all, as the test above shows. This lifts
    // that for a moment, to check the rule behind it on its own.)
    await asSystem((db) => db.execute(sql`grant update (status_at, status_by) on quotes to ppf_app`));
    try {
      const [made] = await add();
      const [received] = await change(made.id, { status: "received" }, casey);
      // Sent without a change of status: left as it was.
      const [forged] = await change(made.id, { statusBy: kale.id, statusAt: OLD });
      expect(forged.statusBy).toBe(casey.id);
      expect(forged.statusAt).toEqual(received.statusAt);
      // Sent with a change of status: the person making it, now.
      const [approved] = await change(made.id, { status: "approved", statusBy: casey.id, statusAt: OLD });
      expect(approved.statusBy).toBe(kale.id);
      expect(isNow(approved.statusAt)).toBe(true);
    } finally {
      await asSystem((db) => db.execute(sql`revoke update (status_at, status_by) on quotes from ppf_app`));
    }
    const [after] = await add();
    expect(await refusal(change(after.id, { statusBy: casey.id }))).toMatch(NOT_ALLOWED);
  });

  it("changing needs the permission too, every change is stamped, and who added it never changes", async () => {
    const [made] = await add();
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { status: "approved" }, reader)).toEqual([]);
      expect(await change(made.id, { amountCents: BigInt(1) }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ status: "requested", amountCents: null, removedAt: null });
    const [changed] = await change(made.id, { project: "Awning", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
    expect(await change(made.id, { project: "Awning, front" }, keeper)).toMatchObject([{ project: "Awning, front", updatedBy: keeper.id }]);
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(quotes).set({ id: NOBODY }).where(eq(quotes.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(quotes).where(eq(quotes.id, made.id))))).toMatch(NOT_ALLOWED);
  });

  it("a quote is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A quote can only be removed in your own name/);
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a quote is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    // Removing and restoring are not changes of status.
    expect(back).toMatchObject({ statusBy: kale.id });
    expect(back.statusAt).toEqual(made.statusAt);
  });

  it("an amount is whole cents from zero up to $999,999,999.99, or left empty", async () => {
    const rule = /23514[\s\S]*quotes_amount_in_range/;
    expect(await refusal(add({ amountCents: BigInt(-1) }))).toMatch(rule);
    expect(await refusal(add({ amountCents: BigInt("100000000000") }))).toMatch(rule);
    expect(await add({ amountCents: BigInt(0) })).toMatchObject([{ amountCents: BigInt(0) }]);
    expect(await add({ amountCents: BigInt("99999999999") })).toMatchObject([{ amountCents: BigInt("99999999999") }]);
    const [made] = await add({ amountCents: null });
    expect(made.amountCents).toBeNull();
    expect(await refusal(change(made.id, { amountCents: BigInt(-500) }))).toMatch(rule);
    // Cents are whole: the column cannot hold half of one.
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update quotes set amount_cents = 'ten' where id = ${made.id}`)))).toMatch(/22P02/);
    const [rounded] = rowsOf<{ cents: string }>(await asUser(kale.id, (tx) => tx.execute(sql`update quotes set amount_cents = 10.4 where id = ${made.id} returning amount_cents::text as cents`)));
    expect(rounded.cents).toBe("10");
  });

  it("it says what project it is for on one line, points at a real vendor and section, and has a business and a known status", async () => {
    const project = /23514[\s\S]*quotes_project_is_one_line/;
    expect(await refusal(add({ project: "" }))).toMatch(project);
    expect(await refusal(add({ project: `Parking${LINE_BREAK}lot` }))).toMatch(project);
    expect(await refusal(add({ project: `Parking${TAB}lot` }))).toMatch(project);
    expect(await refusal(add({ project: `Parking lot${LINE_SEPARATOR}` }))).toMatch(project);
    const [made] = await add();
    expect(await refusal(change(made.id, { project: "" }))).toMatch(project);
    expect(await refusal(add({ vendorId: NOBODY }))).toMatch(/23503[\s\S]*quotes_vendor_id_vendors_id_fk/);
    expect(await refusal(add({ sectionId: NOBODY }))).toMatch(/23503[\s\S]*quotes_section_id_sections_id_fk/);
    const [section] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, "Signage")));
    expect(await add({ sectionId: section.id })).toMatchObject([{ sectionId: section.id }]);
    // The business is required on a quote; so are the project, the vendor and the status.
    for (const required of [sql`business_tag`, sql`project`, sql`vendor_id`, sql`status`]) {
      expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update quotes set ${required} = null where id = ${made.id}`)))).toMatch(/23502/);
    }
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update quotes set status = 'accepted' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update quotes set business_tag = 'bakery' where id = ${made.id}`)))).toMatch(/22P02/);
    const notes = /23514[\s\S]*quotes_notes_is_document/;
    expect(await refusal(add({ notes: "just words" }))).toMatch(notes);
    expect(await refusal(add({ notes: { type: "doc" } }))).toMatch(notes);
    expect(await refusal(add({ notes: { type: "paragraph", content: [] } }))).toMatch(notes);
    expect(await add({ notes: doc("Two coats."), notesText: "Two coats." })).toHaveLength(1);
    // The three dates are plain days, any day, or nothing.
    expect(await add({ receivedOn: "2019-05-01", validUntil: "2031-03-01", workDate: null })).toMatchObject([{ receivedOn: "2019-05-01", validUntil: "2031-03-01", workDate: null }]);
  });

  it("code with full database access is not bound by who and when, but removed still means both when and who", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(quotes)
        .values({ project: "Carried over", vendorId, businessTag: "both", status: "approved", statusAt: OLD, statusBy: karen.id, createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ statusBy: karen.id, updatedBy: karen.id, createdBy: casey.id });
    expect(carried.statusAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(quotes).set({ status: "declined", statusBy: casey.id }).where(eq(quotes.id, carried.id)).returning());
    expect(changed).toMatchObject({ statusBy: casey.id, updatedBy: karen.id });
    expect(changed.statusAt).toEqual(OLD);
    expect(await refusal(asSystem((db) => db.update(quotes).set({ removedAt: OLD }).where(eq(quotes.id, carried.id))))).toMatch(/23514[\s\S]*quotes_removed_when_and_who/);
    // The amount's range binds everyone.
    expect(await refusal(asSystem((db) => db.update(quotes).set({ amountCents: BigInt(-1) }).where(eq(quotes.id, carried.id))))).toMatch(/quotes_amount_in_range/);
  });
});

describe("database rules: payments", () => {
  type NewPayment = typeof payments.$inferInsert;
  let vendorId: string;
  let quoteId: string;
  let n = 0;
  /** Add a payment straight at the database, with `wrong` changed from what the app sends. */
  const add = (wrong: Partial<NewPayment> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(payments)
        .values({
          paidOn: "2026-11-10",
          vendorId,
          amountCents: BigInt(1000 + n),
          method: "check",
          businessTag: "garden_center",
          createdAt: now,
          createdBy: by.id,
          updatedAt: now,
          updatedBy: by.id,
          ...wrong,
        })
        .returning(),
    );
  };
  const change = (id: string, values: Partial<NewPayment>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(payments).set(values).where(eq(payments.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(payments).where(eq(payments.id, id))))[0];

  beforeAll(async () => {
    const [vendor] = await asSystem((db) => db.insert(vendors).values({ company: "Northside Electric", createdBy: kale.id }).returning());
    vendorId = vendor.id;
    const [quote] = await asSystem((db) => db.insert(quotes).values({ project: "Greenhouse wiring", vendorId, businessTag: "garden_center", createdBy: kale.id }).returning());
    quoteId = quote.id;
  });

  it("anyone who can read may read them, amounts included; nobody else sees a row", async () => {
    const [made] = await add({ amountCents: BigInt(120000) });
    for (const reader of [kale, karen, almost, keeper]) {
      const seen = await asUser(reader.id, (tx) => tx.select().from(payments).where(eq(payments.id, made.id)));
      expect(seen.map((payment) => payment.amountCents)).toEqual([BigInt(120000)]);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(payments))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(payments))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*payments_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("'last changed by / at' start as who added it and when, and every change is stamped, whatever is sent", async () => {
    const [made] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(made).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, removedAt: null, removedBy: null });
    expect(made.updatedAt).toEqual(made.createdAt);
    const [changed] = await change(made.id, { purpose: "Deposit", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
  });

  it("changing needs the permission too, who added it never changes, and nothing can be deleted", async () => {
    const [made] = await add({ purpose: "Deposit" });
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { purpose: "Everything" }, reader)).toEqual([]);
      expect(await change(made.id, { amountCents: BigInt(1) }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ purpose: "Deposit", amountCents: made.amountCents, removedAt: null });
    expect(await change(made.id, { purpose: "Deposit, half" }, keeper)).toMatchObject([{ purpose: "Deposit, half", updatedBy: keeper.id }]);
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(payments).set({ id: NOBODY }).where(eq(payments.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(payments).where(eq(payments.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ createdBy: kale.id, createdAt: made.createdAt });
  });

  it("a payment is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A payment can only be removed in your own name/);
    expect((await stored(made.id)).removedAt).toBeNull();
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a payment is set only when it is removed/);
    expect(await refusal(change(made.id, { removedBy: null }))).toMatch(/Who removed a payment is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    const [untouched] = await change(made.id, { removedBy: casey.id });
    expect(untouched.removedBy).toBeNull();
  });

  it("it is paid to a vendor or to a name typed in: exactly one of the two", async () => {
    const one = /23514[\s\S]*payments_vendor_or_typed_name/;
    expect(await refusal(add({ vendorId: null }))).toMatch(one);
    expect(await refusal(add({ paidTo: "County permit office" }))).toMatch(one);
    expect(await add({ vendorId: null, paidTo: "County permit office" })).toMatchObject([{ vendorId: null, paidTo: "County permit office" }]);
    const [made] = await add();
    expect(await refusal(change(made.id, { vendorId: null }))).toMatch(one);
    expect(await refusal(change(made.id, { paidTo: "County permit office" }))).toMatch(one);
    expect(await change(made.id, { vendorId: null, paidTo: "County permit office" })).toHaveLength(1);
    expect(await change(made.id, { vendorId, paidTo: null })).toHaveLength(1);
    // The vendor is a real one.
    expect(await refusal(add({ vendorId: NOBODY }))).toMatch(/23503[\s\S]*payments_vendor_id_vendors_id_fk/);
    // The typed name is a line, never an empty text.
    const line = /23514[\s\S]*payments_paid_to_is_one_line/;
    expect(await refusal(add({ vendorId: null, paidTo: "" }))).toMatch(line);
    expect(await refusal(add({ vendorId: null, paidTo: `County${LINE_BREAK}office` }))).toMatch(line);
    expect(await refusal(add({ vendorId: null, paidTo: `County${TAB}office` }))).toMatch(line);
    expect(await refusal(add({ vendorId: null, paidTo: `County office${LINE_SEPARATOR}` }))).toMatch(line);
  });

  it("an amount is whole cents, above zero, up to $999,999,999.99", async () => {
    const rule = /23514[\s\S]*payments_amount_in_range/;
    expect(await refusal(add({ amountCents: BigInt(0) }))).toMatch(rule);
    expect(await refusal(add({ amountCents: BigInt(-100) }))).toMatch(rule);
    expect(await refusal(add({ amountCents: BigInt("100000000000") }))).toMatch(rule);
    expect(await add({ amountCents: BigInt(1) })).toMatchObject([{ amountCents: BigInt(1) }]);
    expect(await add({ amountCents: BigInt("99999999999") })).toMatchObject([{ amountCents: BigInt("99999999999") }]);
    const [made] = await add();
    expect(await refusal(change(made.id, { amountCents: BigInt(0) }))).toMatch(rule);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update payments set amount_cents = null where id = ${made.id}`)))).toMatch(/23502/);
    expect((await stored(made.id)).amountCents).toBe(made.amountCents);
  });

  it("it has a date, a known way of paying and a business; the purpose is a line; the quote is a real one", async () => {
    const [made] = await add();
    for (const required of [sql`paid_on`, sql`method`, sql`business_tag`]) {
      expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update payments set ${required} = null where id = ${made.id}`)))).toMatch(/23502/);
    }
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update payments set method = 'barter' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update payments set business_tag = 'bakery' where id = ${made.id}`)))).toMatch(/22P02/);
    const purpose = /23514[\s\S]*payments_purpose_is_one_line/;
    expect(await refusal(add({ purpose: "" }))).toMatch(purpose);
    expect(await refusal(add({ purpose: `Deposit${LINE_BREAK}half` }))).toMatch(purpose);
    expect(await refusal(change(made.id, { purpose: `Deposit${TAB}half` }))).toMatch(purpose);
    expect(await add({ purpose: null })).toHaveLength(1);
    expect(await refusal(add({ quoteId: NOBODY }))).toMatch(/23503[\s\S]*payments_quote_id_quotes_id_fk/);
    expect(await add({ quoteId })).toMatchObject([{ quoteId }]);
    // The day it was paid is a plain day: any day.
    expect(await add({ paidOn: "2019-05-01" })).toMatchObject([{ paidOn: "2019-05-01" }]);
    expect(await add({ paidOn: "2031-03-01" })).toMatchObject([{ paidOn: "2031-03-01" }]);
  });

  it("code with full database access is not bound by who and when, but the checks on a payment bind everyone", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(payments)
        .values({ paidOn: "2020-02-01", vendorId, amountCents: BigInt(5000), method: "cash", businessTag: "both", createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id, removedAt: OLD, removedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ createdBy: casey.id, updatedBy: karen.id, removedBy: karen.id });
    expect(carried.updatedAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(payments).set({ createdBy: kale.id, purpose: "History" }).where(eq(payments.id, carried.id)).returning());
    expect(changed).toMatchObject({ createdBy: kale.id, updatedBy: karen.id });
    expect(changed.updatedAt).toEqual(OLD);
    expect(await refusal(asSystem((db) => db.update(payments).set({ removedBy: null }).where(eq(payments.id, carried.id))))).toMatch(/23514[\s\S]*payments_removed_when_and_who/);
    expect(await refusal(asSystem((db) => db.update(payments).set({ amountCents: BigInt(0) }).where(eq(payments.id, carried.id))))).toMatch(/payments_amount_in_range/);
    expect(await refusal(asSystem((db) => db.update(payments).set({ paidTo: "Both at once" }).where(eq(payments.id, carried.id))))).toMatch(/payments_vendor_or_typed_name/);
  });
});
