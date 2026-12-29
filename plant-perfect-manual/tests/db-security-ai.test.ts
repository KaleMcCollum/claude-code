import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { aiActions, noteRevisions, noteSections, notes, proposals, todos } from "@/db/schema";
import { addNote, editNote, sortNote } from "@/lib/notes";
import type { Actor } from "@/lib/permissions";
import { createProposal, approveProposal, endorseProposal } from "@/lib/proposals";
import { loadTree } from "@/lib/sections";
import { addTodo } from "@/lib/todos";
import { doc, sectionId } from "./helpers/ai";
import { BROKE_A_RULE, NOT_ALLOWED, actorFor, insertUser, refusal, withRealTimeOnly, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * These tests skip the app's own checks and talk to the database directly
 * as each kind of user, to prove the database itself keeps the rules of
 * Phase 5: the log of what the AI did, Undo, and the marks "the AI made
 * this" and "the wording was suggested by the AI".
 */

let kale: Actor;
let casey: Actor;
let karen: Actor;
let wages: string;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  wages = await sectionId("Wages");
});

const newNote = async (by: Actor = kale, text = "a note") => (await addNote(by, { body: doc(text) })).id;
const sortRow = (noteId: string, by: Actor, more: Partial<typeof aiActions.$inferInsert> = {}) => ({
  kind: "sort" as const,
  noteId,
  detail: {},
  summary: "Filed under 2.1 Wages",
  model: "fake",
  createdBy: by.id,
  ...more,
});
const add = (as: Actor, row: typeof aiActions.$inferInsert) =>
  asUser(as.id, (tx) => tx.insert(aiActions).values(row).returning({ id: aiActions.id }));
const action = async (id: string) => (await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.id, id))))[0];
const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];

describe("database rules: the log of what the AI did", () => {
  it("takes an action only from someone who may write notes, in their own name, not undone", async () => {
    const noteId = await newNote();
    expect(await add(kale, sortRow(noteId, kale))).toHaveLength(1);
    const other = await newNote();
    expect(await refusal(add(kale, sortRow(other, casey)))).toMatch(BROKE_A_RULE);
    expect(await refusal(add(karen, sortRow(other, karen)))).toMatch(BROKE_A_RULE);
    expect(
      await refusal(add(kale, sortRow(other, kale, { undoneAt: new Date(), undoneBy: kale.id, undoResult: "Undone." }))),
    ).toMatch(BROKE_A_RULE);
  });

  it("can be read by everyone who can read the manual", async () => {
    const noteId = await newNote();
    const [{ id }] = await add(kale, sortRow(noteId, kale));
    for (const reader of [kale, casey, karen]) {
      expect(await asUser(reader.id, (tx) => tx.select({ id: aiActions.id }).from(aiActions).where(eq(aiActions.id, id)))).toEqual([{ id }]);
    }
  });

  it("keeps one sorting per note", async () => {
    const noteId = await newNote();
    await add(kale, sortRow(noteId, kale));
    expect(await refusal(add(casey, sortRow(noteId, casey)))).toMatch(/^23505/);
    // Other kinds of action from the same note are not limited.
    const first = await addTodo(kale, { title: "One", sourceNoteId: noteId });
    const second = await addTodo(kale, { title: "Two", sourceNoteId: noteId });
    for (const todo of [first, second]) {
      expect(await add(kale, { kind: "todo", noteId, todoId: todo.id, detail: {}, summary: "Made a to-do", model: "fake", createdBy: kale.id })).toHaveLength(1);
    }
  });

  it("refuses an action that does not point at what its kind made, or does not say what or from where", async () => {
    const noteId = await newNote();
    const todo = await addTodo(kale, { title: "Point at me" });
    const base = { detail: {}, summary: "Did something", model: "fake", createdBy: kale.id };
    const wrong: (typeof aiActions.$inferInsert)[] = [
      { ...base, kind: "sort", noteId, todoId: todo.id },
      { ...base, kind: "sort", sectionId: wages },
      { ...base, kind: "todo", noteId },
      { ...base, kind: "proposal", noteId },
      { ...base, kind: "proposal", noteId, todoId: todo.id },
      { ...base, kind: "todo", todoId: todo.id },
      { ...base, kind: "sort", noteId, summary: "" },
      { ...base, kind: "sort", noteId, model: "" },
      { ...base, kind: "sort", noteId, detail: [] },
    ];
    for (const row of wrong) expect(await refusal(add(kale, row)), JSON.stringify(row)).toMatch(/^23514/);
  });

  it("takes only the real time", async () => {
    const noteId = await newNote();
    await withRealTimeOnly(async () => {
      expect(await refusal(add(kale, sortRow(noteId, kale, { createdAt: new Date("2026-01-01T12:00:00Z") })))).toMatch(/must be the current time/);
      const [{ id }] = await add(kale, sortRow(noteId, kale));
      expect(
        await refusal(
          asUser(casey.id, (tx) =>
            tx.update(aiActions).set({ undoneAt: new Date("2026-01-01T12:00:00Z"), undoneBy: casey.id, undoResult: "Undone." }).where(eq(aiActions.id, id)),
          ),
        ),
      ).toMatch(/must be the current time/);
    });
  });

  it("lets nothing of an action change but its undoing, and never deletes one", async () => {
    const noteId = await newNote();
    const [{ id }] = await add(kale, sortRow(noteId, kale));
    const change = (set: Partial<typeof aiActions.$inferInsert>) =>
      refusal(asUser(kale.id, (tx) => tx.update(aiActions).set(set).where(eq(aiActions.id, id))));
    expect(await change({ summary: "Something else" })).toMatch(NOT_ALLOWED);
    expect(await change({ detail: { linkIds: [] } })).toMatch(NOT_ALLOWED);
    expect(await change({ createdBy: casey.id })).toMatch(NOT_ALLOWED);
    expect(await change({ noteId: await newNote() })).toMatch(NOT_ALLOWED);
    expect(await change({ model: "other" })).toMatch(NOT_ALLOWED);
    for (const person of [kale, casey, karen]) {
      expect(await refusal(asUser(person.id, (tx) => tx.execute(sql`delete from ai_actions where id = ${id}`)))).toMatch(NOT_ALLOWED);
    }
    expect(await action(id)).toMatchObject({ summary: "Filed under 2.1 Wages", createdBy: kale.id });
  });
});

describe("database rules: Undo", () => {
  const undone = (by: Actor) => ({ undoneAt: new Date(), undoneBy: by.id, undoResult: "Undone." });
  const mark = (as: Actor, id: string, set: Partial<typeof aiActions.$inferInsert>) =>
    asUser(as.id, (tx) => tx.update(aiActions).set(set).where(eq(aiActions.id, id)).returning({ id: aiActions.id }));

  it("is for people who may approve, in their own name, with when, who and what happened", async () => {
    const [{ id }] = await add(kale, sortRow(await newNote(), kale));
    // An Advisor's update touches no row at all.
    expect(await mark(karen, id, undone(karen))).toEqual([]);
    expect(await refusal(mark(casey, id, undone(kale)))).toMatch(/only be marked undone, in your own name/);
    expect(await refusal(mark(casey, id, { undoneAt: new Date(), undoneBy: casey.id }))).toMatch(/^23514/);
    expect(await refusal(mark(casey, id, { undoResult: "Undone." }))).toMatch(/^42501|^23514/);
    expect((await action(id)).undoneAt).toBeNull();
    expect(await mark(casey, id, undone(casey))).toEqual([{ id }]);
    expect(await action(id)).toMatchObject({ undoneBy: casey.id, undoResult: "Undone." });
  });

  it("is final: for the app, and for full access too", async () => {
    const [{ id }] = await add(kale, sortRow(await newNote(), kale));
    await mark(casey, id, undone(casey));
    const before = await action(id);
    const final = /has been undone cannot be changed/;
    expect(await refusal(mark(kale, id, undone(kale)))).toMatch(final);
    expect(await refusal(mark(casey, id, { undoResult: "Something else." }))).toMatch(final);
    expect(await refusal(mark(casey, id, { undoneAt: null, undoneBy: null, undoResult: null }))).toMatch(final);
    expect(
      await refusal(asSystem((db) => db.update(aiActions).set({ undoneAt: null, undoneBy: null, undoResult: null }).where(eq(aiActions.id, id)))),
    ).toMatch(final);
    expect(await action(id)).toEqual(before);
  });
});

describe("database rules: the AI's marks on a note", () => {
  it("accepts a filing marked as the AI's, in your own name only, and the mark never changes", async () => {
    const noteId = await newNote();
    const [link] = await asUser(kale.id, (tx) =>
      tx.insert(noteSections).values({ noteId, sectionId: wages, createdBy: kale.id, byAi: true }).returning(),
    );
    expect(link.byAi).toBe(true);
    const other = await newNote();
    expect(
      await refusal(asUser(kale.id, (tx) => tx.insert(noteSections).values({ noteId: other, sectionId: wages, createdBy: casey.id, byAi: true }))),
    ).toMatch(BROKE_A_RULE);
    expect(
      await refusal(asUser(karen.id, (tx) => tx.insert(noteSections).values({ noteId: other, sectionId: wages, createdBy: karen.id, byAi: true }))),
    ).toMatch(BROKE_A_RULE);
    expect(
      await refusal(asUser(kale.id, (tx) => tx.update(noteSections).set({ byAi: false }).where(eq(noteSections.id, link.id)))),
    ).toMatch(NOT_ALLOWED);
  });

  it("starts every note with neither mark", async () => {
    const day = (await noteRow(await newNote())).logDate;
    for (const mark of [{ sortedByAi: true }, { wordingByAi: true }]) {
      expect(
        await refusal(asUser(kale.id, (tx) => tx.insert(notes).values({ logDate: day, body: doc("x"), bodyText: "x", createdBy: kale.id, ...mark }))),
      ).toMatch(/^42501|^23514/);
    }
  });

  it("marks a note as sorted by the AI only in the step that sorts it; a person can always take the mark off", async () => {
    const noteId = await newNote();
    const set = (as: Actor, values: Partial<typeof notes.$inferInsert>) =>
      asUser(as.id, (tx) => tx.update(notes).set(values).where(eq(notes.id, noteId)).returning({ id: notes.id }));
    // Not on an unsorted note, and not later on a note that a person sorted.
    expect(await refusal(set(kale, { sortedByAi: true }))).toMatch(/^23514|^42501/);
    await sortNote(kale, noteId, await asSystem((db) => loadTree(db)), { sectionIds: [wages], businessTag: null, sorted: true });
    expect(await refusal(set(casey, { sortedByAi: true }))).toMatch(/only in the step that marks it sorted/);
    expect((await noteRow(noteId)).sortedByAi).toBe(false);
    // In the sorting step itself, in your own name.
    await set(kale, { sortedAt: null, sortedBy: null });
    expect(await refusal(set(kale, { sortedAt: new Date(), sortedBy: casey.id, sortedByAi: true }))).toMatch(/in your own name/);
    expect(await set(kale, { sortedAt: new Date(), sortedBy: kale.id, sortedByAi: true })).toHaveLength(1);
    expect((await noteRow(noteId)).sortedByAi).toBe(true);
    // Unsorting must clear it; anyone who may sort can clear it.
    expect(await refusal(set(casey, { sortedAt: null, sortedBy: null }))).toMatch(/^23514/);
    expect(await set(casey, { sortedByAi: false })).toHaveLength(1);
    // An Advisor changes nothing on a note.
    expect(await set(karen, { sortedByAi: true }).catch(() => [])).toEqual([]);
  });

  it("sets the wording mark only when the note's author changes the wording, and never takes it away", async () => {
    const noteId = await newNote(kale, "first words");
    const set = (as: Actor, values: Partial<typeof notes.$inferInsert>) =>
      asUser(as.id, (tx) => tx.update(notes).set(values).where(eq(notes.id, noteId)).returning({ id: notes.id }));
    // Not without a change of wording.
    expect(await refusal(set(kale, { wordingByAi: true }))).toMatch(/^42501|^23514/);
    // Not by someone else, with or without new words: the AI gives nobody a way to change another person's note.
    expect(await refusal(set(casey, { wordingByAi: true }))).toMatch(/^42501|^23514/);
    expect(await refusal(set(casey, { body: doc("better words"), bodyText: "better words", wordingByAi: true }))).toMatch(
      /Only the person who wrote a note can change its wording/,
    );
    expect((await noteRow(noteId)).bodyText).toBe("first words");
    // By the author, together with the new wording; the earlier wording is kept.
    expect(await set(kale, { body: doc("better words"), bodyText: "better words", wordingByAi: true })).toHaveLength(1);
    const row = await noteRow(noteId);
    expect([row.bodyText, row.wordingByAi]).toEqual(["better words", true]);
    expect(row.editedAt).not.toBeNull();
    expect((await asSystem((db) => db.select().from(noteRevisions).where(eq(noteRevisions.noteId, noteId)))).map((r) => r.bodyText)).toEqual(["first words"]);
    // Never taken away again: not alone, not with a later edit, not by full access.
    const never = /never taken away/;
    expect(await refusal(set(kale, { wordingByAi: false }))).toMatch(never);
    expect(await refusal(set(kale, { body: doc("third"), bodyText: "third", wordingByAi: false }))).toMatch(never);
    expect(await refusal(asSystem((db) => db.update(notes).set({ wordingByAi: false }).where(eq(notes.id, noteId))))).toMatch(never);
    // The author's own later edit keeps it.
    await editNote(kale, noteId, doc("third words"));
    expect((await noteRow(noteId)).wordingByAi).toBe(true);
  });
});

describe("database rules: the AI's marks on a proposal and a to-do", () => {
  const propose = (by: Actor, title: string) =>
    createProposal(by, {
      kind: "decision",
      sectionId: wages,
      title,
      businessTag: "",
      proposedOfficial: doc(`${title}.`),
      baseVersionId: null,
      noteIds: [],
    });
  const row = async (id: string) => (await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, id))))[0];
  const set = (as: Actor, id: string, values: Partial<typeof proposals.$inferInsert>) =>
    asUser(as.id, (tx) => tx.update(proposals).set(values).where(eq(proposals.id, id)).returning({ id: proposals.id }));

  it("never lets 'made by the AI' change on a proposal or a to-do", async () => {
    const id = await propose(kale, "Start at 15");
    expect(await refusal(set(kale, id, { byAi: true }))).toMatch(NOT_ALLOWED);
    expect(await refusal(set(casey, id, { byAi: true }))).toMatch(NOT_ALLOWED);
    const todo = await addTodo(kale, { title: "Mine, not the AI's" });
    expect(await refusal(asUser(kale.id, (tx) => tx.update(todos).set({ byAi: true }).where(eq(todos.id, todo.id))))).toMatch(NOT_ALLOWED);
    expect([(await row(id)).byAi, (await asSystem((db) => db.select().from(todos).where(eq(todos.id, todo.id))))[0].byAi]).toEqual([false, false]);
  });

  it("sets the wording mark only by the proposer, as a change of the proposal, and never takes it away", async () => {
    const id = await propose(kale, "Start at 16");
    expect(await refusal(set(casey, id, { wordingByAi: true }))).toMatch(/Only the person who made a proposal can change it/);
    expect(await set(karen, id, { wordingByAi: true }).catch(() => [])).toEqual([]);
    expect(await set(kale, id, { wordingByAi: true })).toHaveLength(1);
    const after = await row(id);
    // It counts as a new wording: people who looked at the earlier one are told.
    expect([after.wordingByAi, after.revision]).toEqual([true, 2]);
    expect(await refusal(set(kale, id, { wordingByAi: false }))).toMatch(/never taken away/);
    expect((await row(id)).wordingByAi).toBe(true);
  });

  it("keeps the words from before the AI's wording only with the mark, written in that one step and never again", async () => {
    const id = await propose(kale, "Start at 17");
    const mine = doc("my own words");
    // Not without the mark, not by someone else, and it has to be a document.
    expect(await refusal(set(kale, id, { wordingOriginal: mine }))).toMatch(/^23514/);
    expect(await refusal(set(casey, id, { wordingByAi: true, wordingOriginal: mine }))).toMatch(/Only the person who made a proposal can change it/);
    expect(await refusal(set(kale, id, { wordingByAi: true, wordingOriginal: { type: "words" } }))).toMatch(/^23514/);
    expect(await set(kale, id, { wordingByAi: true, wordingOriginal: mine })).toHaveLength(1);
    expect((await row(id)).wordingOriginal).toEqual(mine);
    // Afterwards nobody changes it or takes it away.
    const never = /kept as they are/;
    expect(await refusal(set(kale, id, { wordingOriginal: doc("other words") }))).toMatch(never);
    expect(await refusal(set(kale, id, { wordingOriginal: null }))).toMatch(never);
    expect(await refusal(asSystem((db) => db.update(proposals).set({ wordingOriginal: doc("other words") }).where(eq(proposals.id, id))))).toMatch(/^42501/);
    // A proposal marked without one stays without one.
    const bare = await propose(kale, "Start at 18");
    await set(kale, bare, { wordingByAi: true });
    expect(await refusal(set(kale, bare, { wordingOriginal: mine }))).toMatch(never);
    expect([(await row(id)).wordingOriginal, (await row(bare)).wordingOriginal]).toEqual([mine, null]);
  });

  it("does not set the wording mark once someone else has approved or endorsed, or once decided", async () => {
    const endorsed = await propose(kale, "Start at 17");
    await endorseProposal(karen, endorsed, { revision: 1, currentVersionId: null });
    expect(await refusal(set(kale, endorsed, { wordingByAi: true }))).toMatch(/someone else has approved or endorsed/);
    const decided = await propose(kale, "Start at 18");
    await approveProposal(casey, decided, { revision: 1, currentVersionId: null });
    expect(await refusal(set(kale, decided, { wordingByAi: true }))).toMatch(/has been decided cannot be changed/);
    expect([(await row(endorsed)).wordingByAi, (await row(decided)).wordingByAi]).toEqual([false, false]);
  });
});
