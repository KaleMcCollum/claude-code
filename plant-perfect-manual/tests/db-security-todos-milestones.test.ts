import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { milestones, orderDeadlines, quotes, roles, sections, todos, vendors } from "@/db/schema";
import { addNote } from "@/lib/notes";
import { type Actor, PERMISSIONS } from "@/lib/permissions";
import type { RichDoc } from "@/lib/richtext";
import { removeUser } from "@/lib/users";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Operations records (Phase 4), third part, straight at the database as
 * each kind of person, around the app's own checks: to-dos and the
 * milestones of the opening timeline. (Vendors, order deadlines, quotes
 * and payments are in tests/db-security-records.test.ts.)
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

describe("database rules: to-dos", () => {
  type NewTodo = typeof todos.$inferInsert;
  let n = 0;
  /** Add a to-do straight at the database, with `wrong` changed from what the app sends. */
  const add = (wrong: Partial<NewTodo> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(todos)
        .values({ title: `Made-up to-do ${n}`, createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
        .returning(),
    );
  };
  const change = (id: string, values: Partial<NewTodo>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(todos).set(values).where(eq(todos.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(todos).where(eq(todos.id, id))))[0];

  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(todos).where(eq(todos.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(todos))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(todos))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*todos_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("a new to-do is Open, of Normal priority, not made by the AI, and who set its status is who added it", async () => {
    const [plain] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(plain).toMatchObject({
      status: "open",
      priority: "normal",
      byAi: false,
      descriptionText: "",
      createdBy: kale.id,
      updatedBy: kale.id,
      statusBy: kale.id,
      removedAt: null,
      removedBy: null,
    });
    expect(plain.statusAt).toEqual(plain.createdAt);
    expect(plain.updatedAt).toEqual(plain.createdAt);
    // Sent with the new record, the stamp is overwritten.
    const [forged] = await add({ status: "done", statusBy: casey.id, statusAt: OLD });
    expect(forged).toMatchObject({ status: "done", statusBy: kale.id });
    expect(forged.statusAt).toEqual(forged.createdAt);
  });

  it("a change of status is stamped with the person making it, now; any other change leaves the stamp alone", async () => {
    const [made] = await add();
    const [done] = await change(made.id, { status: "done" }, casey);
    expect(done).toMatchObject({ status: "done", statusBy: casey.id, updatedBy: casey.id, createdBy: kale.id });
    expect(isNow(done.statusAt)).toBe(true);
    expect(done.statusAt!.getTime()).toBeGreaterThanOrEqual(made.statusAt!.getTime());
    // Kale changes the due date: the status is still Casey's, from when she set it.
    const [moved] = await change(made.id, { dueDate: "2026-12-12" });
    expect(moved).toMatchObject({ statusBy: casey.id, updatedBy: kale.id });
    expect(moved.statusAt).toEqual(done.statusAt);
    // Setting the status it already has is not a change of status.
    const [same] = await change(made.id, { status: "done" });
    expect(same.statusBy).toBe(casey.id);
    expect(same.statusAt).toEqual(done.statusAt);
    // The app cannot send the stamp itself in a change.
    expect(await refusal(change(made.id, { statusBy: kale.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { statusAt: OLD }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { status: "open", statusBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ status: "done", statusBy: casey.id });
  });

  it("were the app ever allowed to send the stamp, the database would still write its own", async () => {
    // (The app cannot send it at all, as the test above shows. This lifts
    // that for a moment, to check the rule behind it on its own.)
    await asSystem((db) => db.execute(sql`grant update (status_at, status_by) on todos to ppf_app`));
    try {
      const [made] = await add();
      const [started] = await change(made.id, { status: "in_progress" }, casey);
      // Sent without a change of status: left as it was.
      const [forged] = await change(made.id, { statusBy: kale.id, statusAt: OLD });
      expect(forged.statusBy).toBe(casey.id);
      expect(forged.statusAt).toEqual(started.statusAt);
      // Sent with a change of status: the person making it, now.
      const [done] = await change(made.id, { status: "done", statusBy: casey.id, statusAt: OLD });
      expect(done.statusBy).toBe(kale.id);
      expect(isNow(done.statusAt)).toBe(true);
    } finally {
      await asSystem((db) => db.execute(sql`revoke update (status_at, status_by) on todos from ppf_app`));
    }
    const [after] = await add();
    expect(await refusal(change(after.id, { statusBy: casey.id }))).toMatch(NOT_ALLOWED);
  });

  it("changing needs the permission too, every change is stamped, and who added it never changes", async () => {
    const [made] = await add();
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { status: "done" }, reader)).toEqual([]);
      expect(await change(made.id, { title: "Everything" }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ status: "open", title: made.title, removedAt: null });
    const [changed] = await change(made.id, { title: "Call the electrician", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
    expect(await change(made.id, { title: "Call the electrician today" }, keeper)).toMatchObject([{ title: "Call the electrician today", updatedBy: keeper.id }]);
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(todos).set({ id: NOBODY }).where(eq(todos.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(todos).where(eq(todos.id, made.id))))).toMatch(NOT_ALLOWED);
  });

  it("a to-do is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A to-do can only be removed in your own name/);
    expect((await stored(made.id)).removedAt).toBeNull();
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a to-do is set only when it is removed/);
    expect(await refusal(change(made.id, { removedBy: null }))).toMatch(/Who removed a to-do is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    // Removing and restoring are not changes of status.
    expect(back).toMatchObject({ statusBy: kale.id });
    expect(back.statusAt).toEqual(made.statusAt);
  });

  it("it says what has to be done on one line, and has a known status and priority", async () => {
    const title = /23514[\s\S]*todos_title_is_one_line/;
    expect(await refusal(add({ title: "" }))).toMatch(title);
    expect(await refusal(add({ title: `Call${LINE_BREAK}the electrician` }))).toMatch(title);
    expect(await refusal(add({ title: `Call${TAB}the electrician` }))).toMatch(title);
    expect(await refusal(add({ title: `Call the electrician${LINE_SEPARATOR}` }))).toMatch(title);
    const [made] = await add();
    expect(await refusal(change(made.id, { title: "" }))).toMatch(title);
    for (const required of [sql`title`, sql`status`, sql`priority`]) {
      expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update todos set ${required} = null where id = ${made.id}`)))).toMatch(/23502/);
    }
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update todos set status = 'waiting' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update todos set priority = 'urgent' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update todos set business_tag = 'bakery' where id = ${made.id}`)))).toMatch(/22P02/);
    // Anything a phone can type is fine; the due date and the business can be left empty, and the date is any day.
    const typed = `O'Brien & Sons / caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)}`;
    expect(await add({ title: typed, dueDate: "2019-05-01", businessTag: "both", priority: "high" })).toMatchObject([{ title: typed, dueDate: "2019-05-01", priority: "high" }]);
    expect(await add({ dueDate: null, businessTag: null })).toMatchObject([{ dueDate: null, businessTag: null }]);
  });

  it("the stored description is a document, or nothing", async () => {
    const rule = /23514[\s\S]*todos_description_is_document/;
    expect(await refusal(add({ description: "just words" }))).toMatch(rule);
    expect(await refusal(add({ description: { type: "doc" } }))).toMatch(rule);
    expect(await refusal(add({ description: { type: "paragraph", content: [] } }))).toMatch(rule);
    expect(await refusal(add({ description: [doc("in a list")] }))).toMatch(rule);
    expect(await add({ description: doc("Ask about the panel."), descriptionText: "Ask about the panel." })).toHaveLength(1);
    expect(await add({ description: null })).toHaveLength(1);
  });

  it("the person it is given to, its section and the note it was made from are real ones", async () => {
    expect(await refusal(add({ assignedTo: NOBODY }))).toMatch(/23503[\s\S]*todos_assigned_to_users_id_fk/);
    expect(await refusal(add({ sectionId: NOBODY }))).toMatch(/23503[\s\S]*todos_section_id_sections_id_fk/);
    expect(await refusal(add({ sourceNoteId: NOBODY }))).toMatch(/23503[\s\S]*todos_source_note_id_notes_id_fk/);
    const [section] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, "Signage")));
    const note = await addNote(kale, { body: doc("Call the electrician") });
    expect(await add({ assignedTo: casey.id, sectionId: section.id, sourceNoteId: note.id })).toMatchObject([
      { assignedTo: casey.id, sectionId: section.id, sourceNoteId: note.id },
    ]);
    // It can be given to anyone there is (who is offered is a rule of the app), and to nobody.
    expect(await add({ assignedTo: karen.id })).toMatchObject([{ assignedTo: karen.id }]);
    const [made] = await add({ assignedTo: casey.id });
    expect(await change(made.id, { assignedTo: null })).toMatchObject([{ assignedTo: null }]);
    expect(await refusal(change(made.id, { assignedTo: NOBODY }))).toMatch(/23503[\s\S]*todos_assigned_to_users_id_fk/);
  });

  it("the note it was made from, and whether the AI made it, are set when it is added and never change", async () => {
    const note = await addNote(kale, { body: doc("Order the sign") });
    const [made] = await add({ sourceNoteId: note.id });
    expect(await refusal(change(made.id, { sourceNoteId: null }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { byAi: true }))).toMatch(NOT_ALLOWED);
    const [plain] = await add();
    expect(await refusal(change(plain.id, { sourceNoteId: note.id }))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ sourceNoteId: note.id, byAi: false });
    expect(await stored(plain.id)).toMatchObject({ sourceNoteId: null, byAi: false });
  });

  it("code with full database access is not bound by who and when, but removed still means both when and who", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(todos)
        .values({ title: "Carried over", status: "done", statusAt: OLD, statusBy: karen.id, createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ statusBy: karen.id, updatedBy: karen.id, createdBy: casey.id });
    expect(carried.statusAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(todos).set({ status: "open", statusBy: casey.id }).where(eq(todos.id, carried.id)).returning());
    expect(changed).toMatchObject({ statusBy: casey.id, updatedBy: karen.id });
    expect(changed.statusAt).toEqual(OLD);
    expect(await refusal(asSystem((db) => db.update(todos).set({ removedAt: OLD }).where(eq(todos.id, carried.id))))).toMatch(/23514[\s\S]*todos_removed_when_and_who/);
    expect(await refusal(asSystem((db) => db.update(todos).set({ title: "" }).where(eq(todos.id, carried.id))))).toMatch(/todos_title_is_one_line/);
  });
});

describe("database rules: milestones", () => {
  type NewMilestone = typeof milestones.$inferInsert;
  let todoId: string;
  let orderId: string;
  let quoteId: string;
  let n = 0;
  /** Add a milestone straight at the database, with `wrong` changed from what the app sends (one with its own date and status). */
  const add = (wrong: Partial<NewMilestone> = {}, by: Actor = kale) => {
    n += 1;
    const now = new Date();
    return asUser(by.id, (tx) =>
      tx
        .insert(milestones)
        .values({ name: `Made-up milestone ${n}`, targetDate: "2027-02-01", status: "not_started", createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
        .returning(),
    );
  };
  /** What the app sends for a milestone that is tied: no date and no status of its own. */
  const tied = (to: Partial<NewMilestone>): Partial<NewMilestone> => ({ targetDate: null, status: null, ...to });
  const change = (id: string, values: Partial<NewMilestone>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(milestones).set(values).where(eq(milestones.id, id)).returning());
  const stored = async (id: string) => (await asSystem((db) => db.select().from(milestones).where(eq(milestones.id, id))))[0];

  beforeAll(async () => {
    const [vendor] = await asSystem((db) => db.insert(vendors).values({ company: "Prairie Sign Works", createdBy: kale.id }).returning());
    const [todo] = await asSystem((db) => db.insert(todos).values({ title: "Call the electrician", createdBy: kale.id }).returning());
    const [order] = await asSystem((db) => db.insert(orderDeadlines).values({ vendorId: vendor.id, what: "Spring annuals", dueDate: "2026-12-10", createdBy: kale.id }).returning());
    const [quote] = await asSystem((db) => db.insert(quotes).values({ project: "Parking lot striping", vendorId: vendor.id, businessTag: "garden_center", createdBy: kale.id }).returning());
    todoId = todo.id;
    orderId = order.id;
    quoteId = quote.id;
  });

  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(milestones).where(eq(milestones.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(milestones))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(milestones))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*milestones_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("it has a name on one line, and a known status", async () => {
    const name = /23514[\s\S]*milestones_name_is_one_line/;
    expect(await refusal(add({ name: "" }))).toMatch(name);
    expect(await refusal(add({ name: `Signs${LINE_BREAK}up` }))).toMatch(name);
    expect(await refusal(add({ name: `Signs${TAB}up` }))).toMatch(name);
    expect(await refusal(add({ name: `Signs up${LINE_SEPARATOR}` }))).toMatch(name);
    const [made] = await add();
    expect(await refusal(change(made.id, { name: "" }))).toMatch(name);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update milestones set name = null where id = ${made.id}`)))).toMatch(/23502/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update milestones set status = 'late' where id = ${made.id}`)))).toMatch(/22P02/);
    // Its date is a plain day: any day.
    expect(await add({ targetDate: "2019-05-01" })).toMatchObject([{ targetDate: "2019-05-01" }]);
    expect(await add({ targetDate: "2031-03-01", status: "done" })).toMatchObject([{ targetDate: "2031-03-01", status: "done" }]);
  });

  it("while it is not tied it has both a date and a status, and who set the status is stamped", async () => {
    const both = /23514[\s\S]*milestones_not_tied_has_date_and_status/;
    expect(await refusal(add({ targetDate: null }))).toMatch(both);
    expect(await refusal(add({ status: null }))).toMatch(both);
    expect(await refusal(add({ targetDate: null, status: null }))).toMatch(both);
    const [made] = await add({ statusBy: casey.id, statusAt: OLD });
    expect(made).toMatchObject({ status: "not_started", statusBy: kale.id, updatedBy: kale.id });
    expect(made.statusAt).toEqual(made.createdAt);
    expect(await refusal(change(made.id, { targetDate: null }))).toMatch(both);
    expect(await refusal(change(made.id, { status: null }))).toMatch(both);
    // A change of status is stamped with the person making it, now; any other change leaves the stamp alone.
    const [done] = await change(made.id, { status: "done" }, casey);
    expect(done).toMatchObject({ status: "done", statusBy: casey.id, updatedBy: casey.id });
    expect(isNow(done.statusAt)).toBe(true);
    const [moved] = await change(made.id, { targetDate: "2027-02-08" });
    expect(moved).toMatchObject({ statusBy: casey.id, updatedBy: kale.id });
    expect(moved.statusAt).toEqual(done.statusAt);
    // The app cannot send the stamp itself in a change.
    expect(await refusal(change(made.id, { statusBy: kale.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { statusAt: OLD }))).toMatch(NOT_ALLOWED);
  });

  it("it is tied to one record at most, and each tie is a real record", async () => {
    const one = /23514[\s\S]*milestones_at_most_one_tie/;
    expect(await refusal(add(tied({ tiedTodoId: todoId, tiedOrderId: orderId })))).toMatch(one);
    expect(await refusal(add(tied({ tiedTodoId: todoId, tiedQuoteId: quoteId })))).toMatch(one);
    expect(await refusal(add(tied({ tiedOrderId: orderId, tiedQuoteId: quoteId })))).toMatch(one);
    expect(await refusal(add(tied({ tiedTodoId: todoId, tiedOrderId: orderId, tiedQuoteId: quoteId })))).toMatch(one);
    expect(await refusal(add(tied({ tiedTodoId: NOBODY })))).toMatch(/23503[\s\S]*milestones_tied_todo_id_todos_id_fk/);
    expect(await refusal(add(tied({ tiedOrderId: NOBODY })))).toMatch(/23503[\s\S]*milestones_tied_order_id_order_deadlines_id_fk/);
    expect(await refusal(add(tied({ tiedQuoteId: NOBODY })))).toMatch(/23503[\s\S]*milestones_tied_quote_id_quotes_id_fk/);
    expect(await add(tied({ tiedTodoId: todoId }))).toMatchObject([{ tiedTodoId: todoId, tiedOrderId: null, tiedQuoteId: null }]);
    expect(await add(tied({ tiedOrderId: orderId }))).toMatchObject([{ tiedOrderId: orderId }]);
    const [made] = await add(tied({ tiedQuoteId: quoteId }));
    expect(made).toMatchObject({ tiedQuoteId: quoteId });
    // A second tie cannot be added to one that is tied; the tie can be moved.
    expect(await refusal(change(made.id, { tiedTodoId: todoId }))).toMatch(one);
    expect(await change(made.id, { tiedQuoteId: null, tiedTodoId: todoId })).toMatchObject([{ tiedQuoteId: null, tiedTodoId: todoId }]);
  });

  it("while it is tied it has no date and no status of its own, and nobody who set one", async () => {
    const none = /23514[\s\S]*milestones_tied_has_no_date_or_status/;
    expect(await refusal(add({ tiedTodoId: todoId }))).toMatch(none);
    expect(await refusal(add({ tiedOrderId: orderId, status: null }))).toMatch(none);
    expect(await refusal(add({ tiedQuoteId: quoteId, targetDate: null }))).toMatch(none);
    // Sent with a new tied milestone, the stamp of who set a status is cleared.
    const [made] = await add(tied({ tiedTodoId: todoId, statusBy: casey.id, statusAt: OLD }));
    expect(made).toMatchObject({ targetDate: null, status: null, statusAt: null, statusBy: null, updatedBy: kale.id });
    expect(await refusal(change(made.id, { targetDate: "2027-02-01" }))).toMatch(none);
    expect(await refusal(change(made.id, { status: "done" }))).toMatch(none);
    // Another change to a tied milestone leaves it without a stamp.
    const [renamed] = await change(made.id, { name: "Electrician booked" }, casey);
    expect(renamed).toMatchObject({ name: "Electrician booked", statusAt: null, statusBy: null, updatedBy: casey.id });
  });

  it("tying clears who set the status; untying, which gives it a status again, stamps the person who untied it", async () => {
    const [made] = await add({ status: "in_progress" });
    expect(made).toMatchObject({ statusBy: kale.id });
    // Tying without clearing the date and the status is refused.
    expect(await refusal(change(made.id, { tiedOrderId: orderId }))).toMatch(/milestones_tied_has_no_date_or_status/);
    const [nowTied] = await change(made.id, tied({ tiedOrderId: orderId }), casey);
    expect(nowTied).toMatchObject({ tiedOrderId: orderId, targetDate: null, status: null, statusAt: null, statusBy: null, updatedBy: casey.id });
    // Untying without a date and a status is refused.
    expect(await refusal(change(made.id, { tiedOrderId: null }))).toMatch(/milestones_not_tied_has_date_and_status/);
    const [untied] = await change(made.id, { tiedOrderId: null, targetDate: "2027-01-15", status: "not_started" }, casey);
    expect(untied).toMatchObject({ tiedOrderId: null, targetDate: "2027-01-15", status: "not_started", statusBy: casey.id });
    expect(isNow(untied.statusAt)).toBe(true);
  });

  it("were the app ever allowed to send the stamp, the database would still write its own, and none while tied", async () => {
    await asSystem((db) => db.execute(sql`grant update (status_at, status_by) on milestones to ppf_app`));
    try {
      const [made] = await add();
      const [started] = await change(made.id, { status: "in_progress" }, casey);
      const [forged] = await change(made.id, { statusBy: kale.id, statusAt: OLD });
      expect(forged.statusBy).toBe(casey.id);
      expect(forged.statusAt).toEqual(started.statusAt);
      const [done] = await change(made.id, { status: "done", statusBy: casey.id, statusAt: OLD });
      expect(done.statusBy).toBe(kale.id);
      expect(isNow(done.statusAt)).toBe(true);
      // Tied, with a stamp sent along: cleared all the same.
      const [nowTied] = await change(made.id, tied({ tiedQuoteId: quoteId, statusBy: casey.id, statusAt: OLD }));
      expect(nowTied).toMatchObject({ statusAt: null, statusBy: null });
      const [still] = await change(made.id, { name: "Still tied", statusBy: casey.id, statusAt: OLD });
      expect(still).toMatchObject({ statusAt: null, statusBy: null });
    } finally {
      await asSystem((db) => db.execute(sql`revoke update (status_at, status_by) on milestones from ppf_app`));
    }
    const [after] = await add();
    expect(await refusal(change(after.id, { statusBy: casey.id }))).toMatch(NOT_ALLOWED);
  });

  it("changing needs the permission too, every change is stamped, and who added it never changes", async () => {
    const [made] = await add();
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { status: "done" }, reader)).toEqual([]);
      expect(await change(made.id, { name: "Everything" }, reader)).toEqual([]);
      expect(await change(made.id, tied({ tiedTodoId: todoId }), reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ status: "not_started", name: made.name, tiedTodoId: null, removedAt: null });
    const [changed] = await change(made.id, { name: "Signs up", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
    expect(await change(made.id, { name: "Signs are up" }, keeper)).toMatchObject([{ name: "Signs are up", updatedBy: keeper.id }]);
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(milestones).set({ id: NOBODY }).where(eq(milestones.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(milestones).where(eq(milestones.id, made.id))))).toMatch(NOT_ALLOWED);
  });

  it("a milestone is removed in your own name, and restored with that name cleared; the person it is given to is a real one", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A milestone can only be removed in your own name/);
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a milestone is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    // Removing and restoring are not changes of status.
    expect(back).toMatchObject({ statusBy: kale.id });
    expect(back.statusAt).toEqual(made.statusAt);
    expect(await refusal(add({ assignedTo: NOBODY }))).toMatch(/23503[\s\S]*milestones_assigned_to_users_id_fk/);
    expect(await add({ assignedTo: casey.id })).toMatchObject([{ assignedTo: casey.id }]);
  });

  it("code with full database access is not bound by who and when, but the checks on a milestone bind everyone", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(milestones)
        .values({ name: "Carried over", targetDate: "2020-02-01", status: "done", statusAt: OLD, statusBy: karen.id, createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ statusBy: karen.id, updatedBy: karen.id, createdBy: casey.id });
    expect(carried.statusAt).toEqual(OLD);
    const set = (values: Partial<NewMilestone>) => asSystem((db) => db.update(milestones).set(values).where(eq(milestones.id, carried.id)).returning());
    expect(await refusal(set({ removedAt: OLD }))).toMatch(/23514[\s\S]*milestones_removed_when_and_who/);
    expect(await refusal(set({ tiedTodoId: todoId, tiedQuoteId: quoteId, targetDate: null, status: null, statusAt: null, statusBy: null }))).toMatch(/milestones_at_most_one_tie/);
    // Tied with the stamp of a status left on it: refused for everyone (the app's role has it cleared for it).
    expect(await refusal(set({ tiedTodoId: todoId, targetDate: null, status: null }))).toMatch(/milestones_tied_has_no_date_or_status/);
    // Each half of that stamp on its own, too: who set it, and when.
    expect(await refusal(set({ tiedTodoId: todoId, targetDate: null, status: null, statusAt: null }))).toMatch(/milestones_tied_has_no_date_or_status/);
    expect(await refusal(set({ tiedTodoId: todoId, targetDate: null, status: null, statusBy: null }))).toMatch(/milestones_tied_has_no_date_or_status/);
    expect(await refusal(set({ status: null }))).toMatch(/milestones_not_tied_has_date_and_status/);
    expect(await set({ tiedTodoId: todoId, targetDate: null, status: null, statusAt: null, statusBy: null })).toMatchObject([{ tiedTodoId: todoId, updatedBy: karen.id }]);
  });
});
