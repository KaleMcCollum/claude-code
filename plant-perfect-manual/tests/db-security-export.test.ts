import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { handbookConfigs, roles } from "@/db/schema";
import { type Actor, PERMISSIONS } from "@/lib/permissions";
import { removeUser } from "@/lib/users";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withRealTimeOnly, withTestDatabase } from "./helpers/db";
import { sectionId } from "./helpers/export";

withTestDatabase();

/**
 * Saved handbooks (Phase 6), straight at the database as each kind of
 * person, around the app's own checks. Exactly one thing is wrong in each
 * attempt, and each test checks WHY it was refused.
 */

const OLD = new Date("2020-01-01T15:00:00Z");
const HOURS = 60 * 60 * 1000;
const isNow = (time: Date | null) => time !== null && Math.abs(time.getTime() - Date.now()) < HOURS;
function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}

let kale: Actor;
let casey: Actor;
let karen: Actor;
/** Someone who may do everything an Owner may, except the handbook. */
let almost: Actor;
/** Someone who may read and has the handbook permission, and nothing else. */
let builder: Actor;
let gone: Actor;
let wages: string;
let hiring: string;
const NOBODY = "00000000-0000-4000-8000-000000000000";

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await asSystem((db) =>
    db.insert(roles).values([
      { key: "almost", name: "Almost an Owner", permissions: PERMISSIONS.filter((permission) => permission !== "handbook") },
      { key: "builder", name: "Handbook builder", permissions: ["read", "handbook"] },
    ]),
  );
  almost = await insertUser("Al", "al@example.com", "almost");
  builder = await insertUser("Bo", "bo@example.com", "builder");
  gone = await insertUser("Gus", "gus@example.com", "owner");
  await removeUser(kale, gone.id);
  wages = await sectionId("Wages");
  hiring = await sectionId("Hiring");
});

type NewHandbook = typeof handbookConfigs.$inferInsert;
let n = 0;
/** Add a handbook straight at the database, with `wrong` changed from what the app sends. */
const add = (wrong: Partial<NewHandbook> = {}, by: Actor = kale) => {
  n += 1;
  const now = new Date();
  return asUser(by.id, (tx) =>
    tx
      .insert(handbookConfigs)
      .values({ title: `Made-up handbook ${n}`, sectionIds: [wages, hiring], createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
      .returning(),
  );
};
const change = (id: string, values: Partial<NewHandbook>, by: Actor = kale) =>
  asUser(by.id, (tx) => tx.update(handbookConfigs).set(values).where(eq(handbookConfigs.id, id)).returning());
const stored = async (id: string) => (await asSystem((db) => db.select().from(handbookConfigs).where(eq(handbookConfigs.id, id))))[0];

describe("database rules: saved handbooks", () => {
  it("Owners hold the permission (once), Advisors do not", async () => {
    const permissions = async (key: string) =>
      rowsOf<{ permissions: string[] }>(await asSystem((db) => db.execute(sql`select permissions from roles where key = ${key}`)))[0].permissions;
    expect((await permissions("owner")).filter((permission) => permission === "handbook")).toHaveLength(1);
    expect(await permissions("advisor")).not.toContain("handbook");
    expect(PERMISSIONS).toContain("handbook");
    expect(kale.permissions).toContain("handbook");
    expect(karen.permissions).not.toContain("handbook");
  });

  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, builder]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(handbookConfigs).where(eq(handbookConfigs.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(handbookConfigs))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(handbookConfigs))).toEqual([]);
  });

  it("adding needs the handbook permission, checked on its own", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await add({}, builder)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("one is added in your own name, at the real time, and not already removed", async () => {
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*handbook_configs_removed_when_and_who/);
    await withRealTimeOnly(async () => {
      expect(await refusal(add({ createdAt: OLD }))).toMatch(/PPF02/);
      expect(await add()).toHaveLength(1);
    });
  });

  it("'last changed by / at' are stamped by the database, on adding and on every change, whatever is sent", async () => {
    const [made] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(made).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, removedAt: null, removedBy: null });
    expect(made.updatedAt).toEqual(made.createdAt);
    const [changed] = await change(made.id, { title: "Made-up new title", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
  });

  it("changing needs the permission too: without it nothing changes, silently", async () => {
    const [made] = await add({ title: "Made-up kept title" });
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { title: "Changed" }, reader)).toEqual([]);
      expect(await change(made.id, { sectionIds: [hiring] }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ title: "Made-up kept title", sectionIds: [wages, hiring], removedAt: null });
    expect(await change(made.id, { sectionIds: [hiring, wages] }, builder)).toMatchObject([{ sectionIds: [hiring, wages], updatedBy: builder.id }]);
  });

  it("who added it and when can never be changed", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: OLD }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update handbook_configs set id = gen_random_uuid() where id = ${made.id}`)))).toMatch(NOT_ALLOWED);
  });

  it("the title is one line and never empty; the line under it is one line or nothing", async () => {
    expect(await refusal(add({ title: "" }))).toMatch(/23514[\s\S]*handbook_configs_title_is_one_line/);
    expect(await refusal(add({ title: "two\nlines" }))).toMatch(/23514[\s\S]*handbook_configs_title_is_one_line/);
    expect(await refusal(add({ title: "a\ttab" }))).toMatch(/23514[\s\S]*handbook_configs_title_is_one_line/);
    expect(await refusal(add({ subtitle: "" }))).toMatch(/23514[\s\S]*handbook_configs_subtitle_is_one_line/);
    expect(await refusal(add({ subtitle: "two\nlines" }))).toMatch(/23514[\s\S]*handbook_configs_subtitle_is_one_line/);
    expect(await add({ title: "Caf\u00E9 \u{1F331} handbook", subtitle: null })).toHaveLength(1);
    expect(await add({ subtitle: "For the made-up team" })).toHaveLength(1);
  });

  it("it names 1 to 200 sections, none of them twice", async () => {
    expect(await refusal(add({ sectionIds: [] }))).toMatch(/23514[\s\S]*handbook_configs_parts/);
    expect(await refusal(add({ sectionIds: [wages, hiring, wages] }))).toMatch(/23514[\s\S]*handbook_configs_parts/);
    const many = (count: number) => Array.from({ length: count }, (_, index) => `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`);
    expect(await refusal(add({ sectionIds: many(201) }))).toMatch(/23514[\s\S]*handbook_configs_parts/);
    expect(await add({ sectionIds: many(200) })).toHaveLength(1);
    expect(await add({ sectionIds: [wages] })).toHaveLength(1);
    // A list of lists, or a list with a hole in it, is not a list of sections.
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update handbook_configs set section_ids = array[[${wages}::uuid], [${hiring}::uuid]]`)))).toMatch(/23514[\s\S]*handbook_configs_parts/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update handbook_configs set section_ids = array[${wages}::uuid, null]`)))).toMatch(/23514[\s\S]*handbook_configs_parts/);
  });

  it("it is removed in your own name, at the real time, once; restoring clears who removed it", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/42501[\s\S]*only be removed in your own name/);
    await withRealTimeOnly(async () => {
      expect(await refusal(change(made.id, { removedAt: OLD, removedBy: kale.id }))).toMatch(/PPF02/);
    });
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    // Someone else cannot put their name or a new time over it.
    expect(await refusal(change(made.id, { removedAt: new Date(Date.now() + 1000), removedBy: casey.id }, casey))).toMatch(/42501[\s\S]*keeps when it was removed/);
    expect(await refusal(change(made.id, { removedBy: casey.id }, casey))).toMatch(/42501[\s\S]*Who removed/);
    const [restored] = await change(made.id, { removedAt: null }, casey);
    expect(restored).toMatchObject({ removedAt: null, removedBy: null, updatedBy: casey.id });
  });

  it("nothing can be deleted, by anyone signed in", async () => {
    const [made] = await add();
    for (const person of [kale, builder, karen]) {
      expect(await refusal(asUser(person.id, (tx) => tx.delete(handbookConfigs).where(eq(handbookConfigs.id, made.id))))).toMatch(NOT_ALLOWED);
    }
    expect(await stored(made.id)).toBeTruthy();
  });
});
