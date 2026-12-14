import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { documentLinks, documents, payments, proposals, quotes, roles, sections, vendors } from "@/db/schema";
import { addNote } from "@/lib/notes";
import { type Actor, PERMISSIONS } from "@/lib/permissions";
import { approveProposal, createProposal, declineProposal, withdrawProposal } from "@/lib/proposals";
import type { RichDoc } from "@/lib/richtext";
import { removeUser } from "@/lib/users";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * Operations records (Phase 4), fourth part, straight at the database as
 * each kind of person, around the app's own checks: the documents library
 * and the links that say where a document is used. (The bytes of a file
 * are not in the database; see tests/files.test.ts for the file store.)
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
/** A name for the bytes in the file store, as the app makes one: 32 random characters, 0 to 9 and a to f. */
const key = () => randomBytes(16).toString("hex");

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

type NewDocument = typeof documents.$inferInsert;
let n = 0;
/** Add a document straight at the database, with `wrong` changed from what the app sends. */
const add = (wrong: Partial<NewDocument> = {}, by: Actor = kale) => {
  n += 1;
  const now = new Date();
  return asUser(by.id, (tx) =>
    tx
      .insert(documents)
      .values({ name: `Made-up file ${n}.pdf`, kind: "pdf", sizeBytes: 1200, storageKey: key(), createdAt: now, createdBy: by.id, updatedAt: now, updatedBy: by.id, ...wrong })
      .returning(),
  );
};
const change = (id: string, values: Partial<NewDocument>, by: Actor = kale) =>
  asUser(by.id, (tx) => tx.update(documents).set(values).where(eq(documents.id, id)).returning());
const stored = async (id: string) => (await asSystem((db) => db.select().from(documents).where(eq(documents.id, id))))[0];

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

describe("database rules: documents", () => {
  it("anyone who can read may read them; nobody else sees a row", async () => {
    const [made] = await add();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(documents).where(eq(documents.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(documents))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(documents))).toEqual([]);
  });

  it("adding needs the permission to manage records, in your own name, not already removed", async () => {
    expect(await refusal(add({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(add({ removedBy: kale.id }))).toMatch(/23514[\s\S]*documents_removed_when_and_who/);
    expect(await add({}, keeper)).toHaveLength(1);
    expect(await add({}, casey)).toHaveLength(1);
  });

  it("a new document is last changed by whoever uploaded it, whatever is sent", async () => {
    const [plain] = await add({ updatedBy: casey.id, updatedAt: OLD });
    expect(plain).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, businessTag: null, removedAt: null, removedBy: null });
    expect(plain.updatedAt).toEqual(plain.createdAt);
  });

  it("changing needs the permission too, every change is stamped, and who uploaded it never changes", async () => {
    const [made] = await add();
    for (const reader of [karen, almost, gone]) {
      expect(await change(made.id, { name: "Everything.pdf" }, reader)).toEqual([]);
      expect(await change(made.id, { businessTag: "both" }, reader)).toEqual([]);
      expect(await change(made.id, { removedAt: new Date(), removedBy: reader.id }, reader)).toEqual([]);
    }
    expect(await stored(made.id)).toMatchObject({ name: made.name, businessTag: null, removedAt: null });
    const [changed] = await change(made.id, { name: "Sign permit.pdf", updatedBy: kale.id, updatedAt: OLD }, casey);
    expect(changed.updatedBy).toBe(casey.id);
    expect(isNow(changed.updatedAt)).toBe(true);
    expect(changed.updatedAt.getTime()).not.toBe(OLD.getTime());
    expect(await change(made.id, { name: "Sign permit, signed.pdf", businessTag: "garden_center" }, keeper)).toMatchObject([
      { name: "Sign permit, signed.pdf", businessTag: "garden_center", updatedBy: keeper.id, createdBy: kale.id },
    ]);
    expect(await refusal(change(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(documents).set({ id: NOBODY }).where(eq(documents.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(documents).where(eq(documents.id, made.id))))).toMatch(NOT_ALLOWED);
  });

  it("what kind of file it is, how big it is and where its bytes are never change", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { kind: "jpeg" }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { sizeBytes: 5 }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { storageKey: key() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(change(made.id, { name: "Renamed.pdf", kind: "png" }))).toMatch(NOT_ALLOWED);
    expect(await stored(made.id)).toMatchObject({ name: made.name, kind: "pdf", sizeBytes: 1200, storageKey: made.storageKey });
  });

  it("a document is removed in your own name, and restored with that name cleared", async () => {
    const [made] = await add();
    expect(await refusal(change(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A document can only be removed in your own name/);
    expect((await stored(made.id)).removedAt).toBeNull();
    const [removed] = await change(made.id, { removedAt: new Date() });
    expect(removed.removedBy).toBe(kale.id);
    expect(await refusal(change(made.id, { removedBy: casey.id }))).toMatch(/Who removed a document is set only when it is removed/);
    expect(await refusal(change(made.id, { removedBy: null }))).toMatch(/Who removed a document is set only when it is removed/);
    const [back] = await change(made.id, { removedAt: null, removedBy: casey.id });
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
  });

  it("it has a name on one line, a known kind, and may have a business", async () => {
    const name = /23514[\s\S]*documents_name_is_one_line/;
    expect(await refusal(add({ name: "" }))).toMatch(name);
    expect(await refusal(add({ name: `Sign${LINE_BREAK}permit.pdf` }))).toMatch(name);
    expect(await refusal(add({ name: `Sign${TAB}permit.pdf` }))).toMatch(name);
    expect(await refusal(add({ name: `Sign permit.pdf${LINE_SEPARATOR}` }))).toMatch(name);
    const [made] = await add();
    expect(await refusal(change(made.id, { name: "" }))).toMatch(name);
    for (const required of [sql`name`, sql`kind`, sql`size_bytes`, sql`storage_key`]) {
      expect(await refusal(asSystem((db) => db.execute(sql`update documents set ${required} = null where id = ${made.id}`)))).toMatch(/23502/);
    }
    expect(await refusal(asSystem((db) => db.execute(sql`update documents set kind = 'svg' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asSystem((db) => db.execute(sql`update documents set kind = 'html' where id = ${made.id}`)))).toMatch(/22P02/);
    expect(await refusal(asUser(kale.id, (tx) => tx.execute(sql`update documents set business_tag = 'bakery' where id = ${made.id}`)))).toMatch(/22P02/);
    // Anything a phone can type is fine in a name, and every kind the library keeps can be stored.
    const typed = `O'Brien & Sons / caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)}.jpg`;
    expect(await add({ name: typed, kind: "jpeg", businessTag: "both" })).toMatchObject([{ name: typed, kind: "jpeg", businessTag: "both" }]);
    for (const kind of ["pdf", "jpeg", "png", "webp", "heic", "word", "excel", "csv", "text"] as const) {
      expect(await add({ kind })).toMatchObject([{ kind }]);
    }
  });

  it("its size is at least one byte and at most 25 MB, for everyone", async () => {
    const size = /23514[\s\S]*documents_size_in_range/;
    expect(await refusal(add({ sizeBytes: 0 }))).toMatch(size);
    expect(await refusal(add({ sizeBytes: -1 }))).toMatch(size);
    expect(await refusal(add({ sizeBytes: 25 * 1024 * 1024 + 1 }))).toMatch(size);
    expect(await add({ sizeBytes: 1 })).toMatchObject([{ sizeBytes: 1 }]);
    expect(await add({ sizeBytes: 25 * 1024 * 1024 })).toMatchObject([{ sizeBytes: 26_214_400 }]);
    // Full database access is bound too.
    const [made] = await add();
    expect(await refusal(asSystem((db) => db.update(documents).set({ sizeBytes: 0 }).where(eq(documents.id, made.id))))).toMatch(size);
    expect(await refusal(asSystem((db) => db.update(documents).set({ sizeBytes: 26_214_401 }).where(eq(documents.id, made.id))))).toMatch(size);
  });

  it("the name of its bytes in the file store is 32 random characters, and no two documents share it", async () => {
    const shape = /23514[\s\S]*documents_storage_key_is_random_name/;
    expect(await refusal(add({ storageKey: "" }))).toMatch(shape);
    expect(await refusal(add({ storageKey: "../../etc/passwd" }))).toMatch(shape);
    expect(await refusal(add({ storageKey: "sign-permit.pdf" }))).toMatch(shape);
    expect(await refusal(add({ storageKey: key().slice(1) }))).toMatch(shape);
    expect(await refusal(add({ storageKey: `${key()}0` }))).toMatch(shape);
    expect(await refusal(add({ storageKey: key().toUpperCase().replace(/[0-9]/g, "A") }))).toMatch(shape);
    expect(await refusal(add({ storageKey: `${key().slice(2)}/x` }))).toMatch(shape);
    const taken = key();
    expect(await add({ storageKey: taken })).toHaveLength(1);
    expect(await refusal(add({ storageKey: taken }))).toMatch(/23505[\s\S]*documents_storage_key_unique/);
    expect(await refusal(add({ storageKey: taken }, casey))).toMatch(/23505[\s\S]*documents_storage_key_unique/);
  });

  it("code with full database access is not bound by who and when, but the checks bind everyone", async () => {
    const [carried] = await asSystem((db) =>
      db
        .insert(documents)
        .values({ name: "Carried over.pdf", kind: "pdf", sizeBytes: 10, storageKey: key(), createdAt: OLD, createdBy: casey.id, updatedAt: OLD, updatedBy: karen.id })
        .returning(),
    );
    expect(carried).toMatchObject({ updatedBy: karen.id, createdBy: casey.id });
    expect(carried.createdAt).toEqual(OLD);
    const [changed] = await asSystem((db) => db.update(documents).set({ kind: "text" }).where(eq(documents.id, carried.id)).returning());
    expect(changed).toMatchObject({ kind: "text", updatedBy: karen.id });
    expect(changed.updatedAt).toEqual(OLD);
    expect(await refusal(asSystem((db) => db.update(documents).set({ removedAt: OLD }).where(eq(documents.id, carried.id))))).toMatch(/23514[\s\S]*documents_removed_when_and_who/);
    expect(await refusal(asSystem((db) => db.update(documents).set({ name: "" }).where(eq(documents.id, carried.id))))).toMatch(/documents_name_is_one_line/);
    expect(await refusal(asSystem((db) => db.update(documents).set({ storageKey: "x" }).where(eq(documents.id, carried.id))))).toMatch(/documents_storage_key_is_random_name/);
  });
});

describe("database rules: where a document is used", () => {
  type NewLink = typeof documentLinks.$inferInsert;
  let documentId: string;
  let sectionId: string;
  let otherSectionId: string;
  let noteId: string;
  let quoteId: string;
  let paymentId: string;
  let proposalId: string;

  /** Link a document straight at the database (to the section, unless `values` names something else). */
  const link = (values: Partial<NewLink> = {}, by: Actor = kale) => {
    const now = new Date();
    const subject =
      values.sectionId !== undefined || values.noteId || values.quoteId || values.paymentId || values.proposalId ? {} : { sectionId };
    return asUser(by.id, (tx) =>
      tx
        .insert(documentLinks)
        .values({ documentId, createdAt: now, createdBy: by.id, ...subject, ...values })
        .returning(),
    );
  };
  const changeLink = (id: string, values: Partial<NewLink>, by: Actor = kale) =>
    asUser(by.id, (tx) => tx.update(documentLinks).set(values).where(eq(documentLinks.id, id)).returning());
  const takeOff = (id: string, by: Actor = kale) => changeLink(id, { removedAt: new Date(), removedBy: by.id }, by);
  const storedLink = async (id: string) => (await asSystem((db) => db.select().from(documentLinks).where(eq(documentLinks.id, id))))[0];
  /** A document of its own, so that one test's links never meet another's. */
  const fresh = async () => {
    const [made] = await add();
    documentId = made.id;
    return made.id;
  };
  const newProposal = async (title: string) =>
    createProposal(kale, { kind: "decision", sectionId, title, proposedOfficial: doc(`${title}.`) });

  beforeAll(async () => {
    const [signage] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, "Signage")));
    const [wages] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, "Wages")));
    sectionId = signage.id;
    otherSectionId = wages.id;
    noteId = (await addNote(kale, { body: doc("The sign shop sent its permit") })).id;
    const [vendor] = await asSystem((db) => db.insert(vendors).values({ company: "Prairie Sign Works", createdBy: kale.id }).returning());
    const [quote] = await asSystem((db) => db.insert(quotes).values({ project: "Front sign", vendorId: vendor.id, businessTag: "garden_center", createdBy: kale.id }).returning());
    const [payment] = await asSystem((db) =>
      db.insert(payments).values({ paidOn: "2026-11-28", vendorId: vendor.id, amountCents: BigInt(120000), method: "check", businessTag: "garden_center", createdBy: kale.id }).returning(),
    );
    quoteId = quote.id;
    paymentId = payment.id;
    proposalId = await newProposal("Sign rules");
    await fresh();
  });

  it("anyone who can read may read them; nobody else sees a row", async () => {
    await fresh();
    const [made] = await link();
    for (const reader of [kale, karen, almost, keeper]) {
      expect((await asUser(reader.id, (tx) => tx.select().from(documentLinks).where(eq(documentLinks.id, made.id)))).length).toBe(1);
    }
    expect(await asUser(gone.id, (tx) => tx.select().from(documentLinks))).toEqual([]);
    expect(await asUser(NOBODY, (tx) => tx.select().from(documentLinks))).toEqual([]);
  });

  it("linking needs the permission to manage records, in your own name, and a new link is live", async () => {
    await fresh();
    expect(await refusal(link({}, karen))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({}, almost))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({}, gone))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({ createdBy: casey.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({ removedAt: new Date(), removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({ removedAt: new Date() }))).toMatch(BROKE_A_RULE);
    expect(await refusal(link({ removedBy: kale.id }))).toMatch(BROKE_A_RULE);
    expect(await link({}, keeper)).toMatchObject([{ documentId, sectionId, createdBy: keeper.id, removedAt: null, removedBy: null }]);
    expect(await link({ sectionId: otherSectionId }, casey)).toHaveLength(1);
  });

  it("a link is to exactly one thing: a section, a note, a quote, a payment or a proposal", async () => {
    await fresh();
    const one = /23514[\s\S]*document_links_exactly_one_subject/;
    expect(await refusal(link({ sectionId: null }))).toMatch(one);
    expect(await refusal(link({ sectionId, noteId }))).toMatch(one);
    expect(await refusal(link({ sectionId, quoteId }))).toMatch(one);
    expect(await refusal(link({ quoteId, paymentId }))).toMatch(one);
    expect(await refusal(link({ paymentId, proposalId }))).toMatch(one);
    expect(await refusal(link({ sectionId, noteId, quoteId, paymentId, proposalId }))).toMatch(one);
    expect(await link({ sectionId })).toMatchObject([{ sectionId, noteId: null, quoteId: null, paymentId: null, proposalId: null }]);
    expect(await link({ noteId })).toMatchObject([{ noteId, sectionId: null }]);
    expect(await link({ quoteId })).toMatchObject([{ quoteId, sectionId: null }]);
    expect(await link({ paymentId })).toMatchObject([{ paymentId, sectionId: null }]);
    expect(await link({ proposalId })).toMatchObject([{ proposalId, sectionId: null }]);
    // Full database access is bound too.
    expect(await refusal(asSystem((db) => db.insert(documentLinks).values({ documentId, createdBy: kale.id })))).toMatch(one);
    expect(await refusal(asSystem((db) => db.insert(documentLinks).values({ documentId, sectionId, noteId, createdBy: kale.id })))).toMatch(one);
  });

  it("the document and what it is linked to are real ones", async () => {
    await fresh();
    expect(await refusal(link({ documentId: NOBODY }))).toMatch(/23503[\s\S]*document_links_document_id_documents_id_fk/);
    expect(await refusal(link({ sectionId: NOBODY }))).toMatch(/23503[\s\S]*document_links_section_id_sections_id_fk/);
    expect(await refusal(link({ noteId: NOBODY }))).toMatch(/23503[\s\S]*document_links_note_id_notes_id_fk/);
    expect(await refusal(link({ quoteId: NOBODY }))).toMatch(/23503[\s\S]*document_links_quote_id_quotes_id_fk/);
    expect(await refusal(link({ paymentId: NOBODY }))).toMatch(/23503[\s\S]*document_links_payment_id_payments_id_fk/);
    expect(await refusal(link({ proposalId: NOBODY }))).toMatch(/23503[\s\S]*document_links_proposal_id_proposals_id_fk/);
  });

  it("a document has one live link to the same thing; taken off, it can be linked there again with a new row", async () => {
    await fresh();
    const subjects: [string, Partial<NewLink>][] = [
      ["section", { sectionId }],
      ["note", { noteId }],
      ["quote", { quoteId }],
      ["payment", { paymentId }],
      ["proposal", { proposalId }],
    ];
    for (const [name, subject] of subjects) {
      const twice = new RegExp(`23505[\\s\\S]*document_links_live_${name}_unique`);
      const [first] = await link(subject);
      expect(await refusal(link(subject))).toMatch(twice);
      expect(await refusal(link(subject, casey))).toMatch(twice);
      expect(await takeOff(first.id)).toHaveLength(1);
      const [second] = await link(subject, casey);
      expect(second.id).not.toBe(first.id);
      expect(await refusal(link(subject))).toMatch(twice);
    }
    // The same thing can carry any number of other documents.
    const other = (await add())[0].id;
    expect(await link({ documentId: other, sectionId })).toHaveLength(1);
    expect(await link({ documentId: other, quoteId })).toHaveLength(1);
    // And one document can be in several sections.
    expect(await link({ documentId: other, sectionId: otherSectionId })).toHaveLength(1);
  });

  it("a link can only be taken off, once, in your own name, and the time is stamped by the database", async () => {
    await fresh();
    const [made] = await link();
    for (const reader of [karen, almost, gone]) {
      expect(await takeOff(made.id, reader)).toEqual([]);
    }
    expect((await storedLink(made.id)).removedAt).toBeNull();
    expect(await refusal(changeLink(made.id, { removedAt: new Date(), removedBy: casey.id }))).toMatch(/A file can only be taken off, in your own name/);
    expect(await refusal(changeLink(made.id, { removedAt: new Date() }))).toMatch(/A file can only be taken off, in your own name/);
    expect(await refusal(changeLink(made.id, { removedBy: kale.id }))).toMatch(/A file can only be taken off, in your own name/);
    expect((await storedLink(made.id)).removedAt).toBeNull();
    const [off] = await changeLink(made.id, { removedAt: OLD, removedBy: casey.id }, casey);
    expect(off.removedBy).toBe(casey.id);
    expect(isNow(off.removedAt)).toBe(true);
    // Taken off, the row never changes again: not put back, not re-stamped.
    expect(await refusal(changeLink(made.id, { removedAt: null, removedBy: null }))).toMatch(/A link that was taken off cannot be changed/);
    expect(await refusal(changeLink(made.id, { removedAt: new Date(), removedBy: kale.id }))).toMatch(/A link that was taken off cannot be changed/);
    expect(await storedLink(made.id)).toMatchObject({ removedBy: casey.id, removedAt: off.removedAt });
    // Someone who may manage records and nothing else can take one off too.
    const [again] = await link();
    expect(await takeOff(again.id, keeper)).toMatchObject([{ removedBy: keeper.id }]);
  });

  it("who linked it, when, the document and what it is linked to never change, and nothing is deleted", async () => {
    await fresh();
    const [made] = await link();
    const other = (await add())[0].id;
    expect(await refusal(changeLink(made.id, { createdBy: casey.id }))).toMatch(NOT_ALLOWED);
    expect(await refusal(changeLink(made.id, { createdAt: new Date() }))).toMatch(NOT_ALLOWED);
    expect(await refusal(changeLink(made.id, { documentId: other }))).toMatch(NOT_ALLOWED);
    expect(await refusal(changeLink(made.id, { sectionId: otherSectionId }))).toMatch(NOT_ALLOWED);
    expect(await refusal(changeLink(made.id, { sectionId: null, quoteId }))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.update(documentLinks).set({ id: NOBODY }).where(eq(documentLinks.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await refusal(asUser(kale.id, (tx) => tx.delete(documentLinks).where(eq(documentLinks.id, made.id))))).toMatch(NOT_ALLOWED);
    expect(await storedLink(made.id)).toMatchObject({ documentId, sectionId, createdBy: kale.id, removedAt: null });
    // Not in the one change that is allowed either: a file is taken off as it stands. Naming any other
    // column in that step is refused (naming a column needs the right to change it, even when the value
    // stays what it was), so a link can never be taken off one thing and pointed at another.
    const offAnd = (id: string, values: Partial<NewLink>) => changeLink(id, { removedAt: new Date(), removedBy: kale.id, ...values });
    const links: [Partial<NewLink>, string][] = [
      [{ sectionId }, made.id],
      [{ noteId }, (await link({ noteId }))[0].id],
      [{ quoteId }, (await link({ quoteId }))[0].id],
      [{ paymentId }, (await link({ paymentId }))[0].id],
      [{ proposalId }, (await link({ proposalId }))[0].id],
    ];
    for (const [subject, id] of links) expect(await refusal(offAnd(id, subject)), JSON.stringify(subject)).toMatch(NOT_ALLOWED);
    for (const values of [{ createdBy: kale.id }, { createdAt: made.createdAt }, { documentId }]) {
      expect(await refusal(offAnd(made.id, values)), JSON.stringify(values)).toMatch(NOT_ALLOWED);
    }
    for (const [, id] of links) expect((await storedLink(id)).removedAt).toBeNull();
  });

  it("a file cannot be taken off a proposal that has been decided: approved, declined or withdrawn", async () => {
    await fresh();
    const DECIDED = /^PPF05: [\s\S]*A file cannot be taken off a proposal that has been decided/;
    const seen = { revision: 1, currentVersionId: null };
    // While the proposal is open, a file comes off like any other.
    const open = await newProposal("Open sign rules");
    const [early] = await link({ proposalId: open });
    expect(await takeOff(early.id)).toMatchObject([{ removedBy: kale.id }]);
    const [stays] = await link({ proposalId: open });

    const approved = await newProposal("Approved sign rules");
    const [onApproved] = await link({ proposalId: approved });
    await approveProposal(casey, approved, seen);
    const declined = await newProposal("Declined sign rules");
    const [onDeclined] = await link({ proposalId: declined });
    await declineProposal(casey, declined, "Not this year");
    const withdrawn = await newProposal("Withdrawn sign rules");
    const [onWithdrawn] = await link({ proposalId: withdrawn });
    await withdrawProposal(kale, withdrawn);

    for (const made of [onApproved, onDeclined, onWithdrawn]) {
      expect(await refusal(takeOff(made.id))).toMatch(DECIDED);
      expect(await refusal(takeOff(made.id, casey))).toMatch(DECIDED);
      // Nor by someone who may manage records and could never change a proposal: the rule reads the
      // proposal with rights of its own, not with the rights of whoever is asking.
      expect(await refusal(takeOff(made.id, keeper))).toMatch(DECIDED);
      expect((await storedLink(made.id)).removedAt).toBeNull();
      // Not with full database access either: a decided proposal keeps its papers.
      expect(await refusal(asSystem((db) => db.update(documentLinks).set({ removedAt: new Date(), removedBy: kale.id }).where(eq(documentLinks.id, made.id))))).toMatch(DECIDED);
    }
    // A file can still be added to a decided proposal (it then stays), and the open one is as it was.
    const other = (await add())[0].id;
    const [late] = await link({ documentId: other, proposalId: approved });
    expect(await refusal(takeOff(late.id))).toMatch(DECIDED);
    expect(await takeOff(stays.id, casey)).toMatchObject([{ removedBy: casey.id }]);
    // Reading the proposal's status changed nothing about the proposal itself.
    const [row] = await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, approved)));
    expect(row).toMatchObject({ status: "approved", revision: 1, decidedBy: casey.id });
    // A link to anything else has nothing to do with proposals.
    const [onQuote] = await link({ documentId: other, quoteId });
    expect(await takeOff(onQuote.id)).toHaveLength(1);
  });

  it("code with full database access can carry links over as they were, but taken off still means both when and who", async () => {
    await fresh();
    const [carried] = await asSystem((db) =>
      db.insert(documentLinks).values({ documentId, sectionId, createdAt: OLD, createdBy: casey.id, removedAt: OLD, removedBy: karen.id }).returning(),
    );
    expect(carried).toMatchObject({ createdBy: casey.id, removedBy: karen.id });
    expect(carried.removedAt).toEqual(OLD);
    // (Full access is not bound by "taken off once": it can put a link back.)
    const [back] = await asSystem((db) => db.update(documentLinks).set({ removedAt: null, removedBy: null }).where(eq(documentLinks.id, carried.id)).returning());
    expect(back).toMatchObject({ removedAt: null, removedBy: null });
    expect(await refusal(asSystem((db) => db.update(documentLinks).set({ removedAt: OLD }).where(eq(documentLinks.id, carried.id))))).toMatch(/23514[\s\S]*document_links_removed_when_and_who/);
    expect(await refusal(asSystem((db) => db.update(documentLinks).set({ removedBy: kale.id }).where(eq(documentLinks.id, carried.id))))).toMatch(/23514[\s\S]*document_links_removed_when_and_who/);
  });
});
