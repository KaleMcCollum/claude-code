import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { orderDeadlines, roles, vendors } from "@/db/schema";
import { type Actor, PERMISSIONS } from "@/lib/permissions";
import type { RichDoc } from "@/lib/richtext";
import { removeUser } from "@/lib/users";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Operations records (Phase 4), straight at the database as each kind of
 * person, around the app's own checks: vendors and order deadlines.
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
    // Re-dating the removal makes it yours.
    expect(await refusal(change(made.id, { removedAt: new Date(Date.now() + 1000), removedBy: kale.id }, casey))).toMatch(/A vendor can only be removed in your own name/);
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
