import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** Lets one test make the line an Undo writes in the activity log fail. */
const failTheUndoLine = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/activity", async (original) => {
  const real = await original<typeof import("@/lib/activity")>();
  return {
    ...real,
    logActivity: (...args: Parameters<typeof real.logActivity>) => {
      if (failTheUndoLine.on && args[2].action === "ai.undone") throw new Error("made to fail");
      return real.logActivity(...args);
    },
  };
});

import { asSystem } from "@/db/client";
import { activityLog, aiActions, noteSections, notes, proposals, todos } from "@/db/schema";
import { listActivity } from "@/lib/activity";
import { aiActionsForNotes } from "@/lib/ai/log";
import { sortNoteWithAi, sortUnsortedWithAi } from "@/lib/ai/sort";
import { canUndoAi, undoAiAction } from "@/lib/ai/undo";
import { addNote, sortNote } from "@/lib/notes";
import { type Actor, AppError } from "@/lib/permissions";
import { approveProposal, declineProposal, editProposal, endorseProposal } from "@/lib/proposals";
import { loadTree } from "@/lib/sections";
import { formatDate } from "@/lib/time";
import { addMilestone, removeMilestone, tieValue } from "@/lib/milestones";
import { removeTodo, tickTodo } from "@/lib/todos";
import { NOTHING, countingAi, doc, sectionId, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

let kale: Actor;
let casey: Actor;
let karen: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  await setAi(kale, true);
});

const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
const liveFilings = (noteId: string) =>
  asSystem((db) => db.select().from(noteSections).where(and(eq(noteSections.noteId, noteId), isNull(noteSections.removedAt))));
const actionRow = async (id: string) => (await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.id, id))))[0];
const tree = () => asSystem((db) => loadTree(db));

/** A note sorted by the AI for Kale, and the actions it left, by kind. */
async function sorted(text: string) {
  const { id } = await addNote(kale, { body: doc(text) });
  expect((await sortNoteWithAi(kale, id, { ai: countingAi().ai })).outcome).toBe("sorted");
  const made = await asSystem((db) => db.select().from(aiActions).where(eq(aiActions.noteId, id)));
  const of = (kind: string) => made.find((action) => action.kind === kind)!;
  return { noteId: id, sort: of("sort"), todo: of("todo"), proposal: of("proposal") };
}
const proposalRow = async (id: string) => (await asSystem((db) => db.select().from(proposals).where(eq(proposals.id, id))))[0];
const todoRow = async (id: string) => (await asSystem((db) => db.select().from(todos).where(eq(todos.id, id))))[0];

describe("undoing the AI's filing of a note", () => {
  it("takes the note out of the sections, clears the tag, marks it Unsorted, and leaves its words alone", async () => {
    const { noteId, sort } = await sorted("Budget and signage at the garden center");
    const before = await noteRow(noteId);
    expect(await undoAiAction(casey, sort.id)).toEqual({ done: true, words: "Undone." });
    const after = await noteRow(noteId);
    expect([after.sortedAt, after.sortedBy, after.sortedByAi, after.businessTag]).toEqual([null, null, false, null]);
    expect(after.bodyText).toBe(before.bodyText);
    expect(await liveFilings(noteId)).toEqual([]);
    // Nothing is deleted: the filings are still there, marked as taken out by the Owner.
    const all = await asSystem((db) => db.select().from(noteSections).where(eq(noteSections.noteId, noteId)));
    expect(all).toHaveLength(2);
    expect(all.every((link) => link.removedBy === casey.id && link.byAi)).toBe(true);

    const row = await actionRow(sort.id);
    expect([row.undoneBy, row.undoResult]).toEqual([casey.id, "Undone."]);
    expect(row.undoneAt).not.toBeNull();
    const [read] = (await asSystem((db) => aiActionsForNotes(db, [noteId]))).get(noteId)!;
    expect([read.undoneByName, read.undoResult]).toEqual(["Casey", "Undone."]);
  });

  it("writes one line in the activity log, and the AI's own line then shows as undone", async () => {
    const { noteId, sort } = await sorted("Budget for the log");
    await undoAiAction(casey, sort.id);
    const lines = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "ai.undone")));
    const mine = lines.filter((line) => line.entityId === noteId);
    expect(mine.map((line) => [line.userId, line.summary])).toEqual([
      [casey.id, "Pressed Undo on what the AI did (filed under 8.1 Budget). Undone."],
    ]);
    const { rows } = await listActivity(kale, { limit: 10 });
    const filed = rows.find((row) => row.aiActionId === sort.id)!;
    expect([filed.byAi, filed.aiUndone, filed.userName]).toEqual([true, true, "Kale"]);
    // The line for the Undo itself is the Owner's own: no mark and no second Undo.
    const undo = rows.find((row) => row.summary.startsWith("Pressed Undo") && row.userName === "Casey")!;
    expect([undo.byAi, undo.aiActionId]).toEqual([false, null]);
  });

  it("is quiet the second time", async () => {
    const { noteId, sort } = await sorted("Budget twice");
    await undoAiAction(casey, sort.id);
    const before = await actionRow(sort.id);
    const count = async () => (await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.action, "ai.undone")))).length;
    const lines = await count();
    expect(await undoAiAction(kale, sort.id)).toEqual({ done: false, words: "Undone." });
    expect(await actionRow(sort.id)).toEqual(before);
    expect(await count()).toBe(lines);
    expect((await noteRow(noteId)).sortedAt).toBeNull();
  });

  it("does not send the note to the AI again", async () => {
    const { noteId, sort } = await sorted("Budget, once and never again");
    await undoAiAction(kale, sort.id);
    const counting = countingAi(() => NOTHING);
    expect((await sortNoteWithAi(kale, noteId, { ai: counting.ai })).outcome).toBe("left");
    await sortUnsortedWithAi(kale, { ai: counting.ai });
    expect(counting.sent.filter((sent) => sent.note.text === "Budget, once and never again")).toEqual([]);
    expect((await noteRow(noteId)).sortedAt).toBeNull();
  });

  it("leaves a tag a person changed, and says so", async () => {
    const { noteId, sort } = await sorted("Budget at the garden center, tag changed");
    const budget = await sectionId("Budget");
    await asSystem((db) => db.update(notes).set({ businessTag: "both" }).where(eq(notes.id, noteId)));
    expect(await undoAiAction(casey, sort.id)).toEqual({
      done: true,
      words: "Undone in part. The business tag was changed since, so it was left.",
    });
    const row = await noteRow(noteId);
    expect([row.businessTag, row.sortedAt]).toEqual(["both", null]);
    expect((await liveFilings(noteId)).map((link) => link.sectionId)).not.toContain(budget);
  });

  it("leaves a note a person sorted again exactly as that person left it, the AI's filings they kept included", async () => {
    const { noteId, sort } = await sorted("Budget and signage, sorted again by hand");
    const budget = await sectionId("Budget");
    const wages = await sectionId("Wages");
    // Casey keeps Budget, drops Signage and adds Wages.
    await sortNote(casey, noteId, await tree(), { sectionIds: [budget, wages], businessTag: null, sorted: true });
    const result = await undoAiAction(kale, sort.id);
    expect(result.words).toBe("Nothing was taken back. The note was sorted by a person since, so it stays sorted.");
    const row = await noteRow(noteId);
    expect(row.sortedAt).not.toBeNull();
    expect((await liveFilings(noteId)).map((link) => link.sectionId).sort()).toEqual([budget, wages].sort());
    expect((await actionRow(sort.id)).undoneAt).not.toBeNull();
  });

  it("never leaves a note Sorted under no section: the one filing a person kept stays, with its tag", async () => {
    const { noteId, sort } = await sorted("Budget at the garden center, kept by hand");
    const budget = await sectionId("Budget");
    // Casey saves the sort form with the AI's section, and changes only the tag.
    await sortNote(casey, noteId, await tree(), { sectionIds: [budget], businessTag: "both", sorted: true });
    expect((await noteRow(noteId)).sortedByAi).toBe(false);
    expect((await undoAiAction(kale, sort.id)).words).toBe(
      "Nothing was taken back. The note was sorted by a person since, so it stays sorted.",
    );
    const row = await noteRow(noteId);
    expect([row.sortedAt !== null, row.businessTag]).toEqual([true, "both"]);
    expect((await liveFilings(noteId)).map((link) => link.sectionId)).toEqual([budget]);
  });

  it("has nothing to take back when a person already took the note out", async () => {
    const { noteId, sort } = await sorted("Budget, taken out by hand");
    await sortNote(casey, noteId, await tree(), { sectionIds: [], businessTag: null, sorted: true });
    const result = await undoAiAction(kale, sort.id);
    expect(result.words).toBe("Nothing was taken back. The note was sorted by a person since, so it stays sorted.");
    expect((await noteRow(noteId)).sortedAt).not.toBeNull();
    expect((await actionRow(sort.id)).undoneAt).not.toBeNull();
  });
});

describe("undoing a to-do the AI made", () => {
  it("removes it", async () => {
    const { todo } = await sorted("Budget. We need to count the planters");
    expect(await undoAiAction(casey, todo.id)).toEqual({ done: true, words: "Undone. The to-do was removed." });
    const row = await todoRow(todo.todoId!);
    expect(row.removedAt).not.toBeNull();
    expect(row.removedBy).toBe(casey.id);
    // One line for it, the Undo's own.
    const lines = await asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, todo.todoId!)));
    expect(lines.map((line) => line.action).sort()).toEqual(["ai.undone", "todo.added"]);
  });

  it("keeps one a person has ticked or changed since, and says who and when", async () => {
    const { todo } = await sorted("Budget. We need to count the benches");
    await tickTodo(casey, todo.todoId!, true);
    const row = await todoRow(todo.todoId!);
    expect(await undoAiAction(kale, todo.id)).toEqual({
      done: true,
      words: `Casey changed this to-do on ${formatDate(row.updatedAt)}, so it was kept. Remove it from its own page if it is not wanted.`,
    });
    expect((await todoRow(todo.todoId!)).removedAt).toBeNull();
    expect((await actionRow(todo.id)).undoneAt).not.toBeNull();
  });

  it("keeps one that a milestone has been tied to since, and says so", async () => {
    const { todo } = await sorted("Budget. We need to count the trellises");
    const milestone = await addMilestone(casey, { name: "Trellises counted", assignedTo: "", tiedTo: tieValue("todo", todo.todoId!) });
    expect(await undoAiAction(kale, todo.id)).toEqual({
      done: true,
      words: "A milestone is tied to this to-do, so it was kept. Remove it from its own page if it is not wanted.",
    });
    expect((await todoRow(todo.todoId!)).removedAt).toBeNull();
    expect((await actionRow(todo.id)).undoneAt).not.toBeNull();

    // A milestone that was removed again does not hold the to-do.
    const second = await sorted("Budget. We need to count the arbors");
    const gone = await addMilestone(casey, { name: "Arbors counted", assignedTo: "", tiedTo: tieValue("todo", second.todo.todoId!) });
    await removeMilestone(casey, gone.id);
    expect((await undoAiAction(kale, second.todo.id)).words).toBe("Undone. The to-do was removed.");
    expect(milestone.id).not.toBe(gone.id);
  });

  it("has nothing to do when it was removed already", async () => {
    const { todo } = await sorted("Budget. We need to count the carts");
    await removeTodo(casey, todo.todoId!);
    const before = await todoRow(todo.todoId!);
    expect((await undoAiAction(kale, todo.id)).words).toBe("The to-do had been removed already.");
    expect(await todoRow(todo.todoId!)).toEqual(before);
  });
});

describe("undoing a proposal the AI made", () => {
  const decided = (what: string) => sorted(`Wages: we decided ${what}`);

  it("withdraws it when the Owner is the person it ran for, and declines it otherwise", async () => {
    const mine = await decided("to pay weekly");
    expect(await undoAiAction(kale, mine.proposal.id)).toEqual({ done: true, words: "Undone. The proposal was withdrawn." });
    const withdrawn = await proposalRow(mine.proposal.proposalId!);
    expect([withdrawn.status, withdrawn.decidedBy]).toEqual(["withdrawn", kale.id]);

    const theirs = await decided("to pay on Fridays");
    expect(await undoAiAction(casey, theirs.proposal.id)).toEqual({ done: true, words: "Undone. The proposal was declined." });
    const declined = await proposalRow(theirs.proposal.proposalId!);
    expect([declined.status, declined.decidedBy, declined.declineReason]).toEqual(["declined", casey.id, null]);
  });

  it("keeps one that somebody has approved or endorsed, and says who", async () => {
    const approvedOnce = await decided("to pay monthly");
    await approveProposal(casey, approvedOnce.proposal.proposalId!, { revision: 1, currentVersionId: null });
    expect((await undoAiAction(kale, approvedOnce.proposal.id)).words).toBe(
      "Casey has already approved this, so it was not undone. Open the proposal to decline or withdraw it.",
    );
    expect((await proposalRow(approvedOnce.proposal.proposalId!)).status).toBe("open");
    expect((await actionRow(approvedOnce.proposal.id)).undoneAt).not.toBeNull();
    await declineProposal(casey, approvedOnce.proposal.proposalId!, "");

    const endorsed = await decided("to pay in cash");
    await endorseProposal(karen, endorsed.proposal.proposalId!, { revision: 1, currentVersionId: null });
    expect((await undoAiAction(casey, endorsed.proposal.id)).words).toBe(
      "Karen has already endorsed this, so it was not undone. Open the proposal to decline or withdraw it.",
    );
    expect((await proposalRow(endorsed.proposal.proposalId!)).status).toBe("open");
    await declineProposal(casey, endorsed.proposal.proposalId!, "");
  });

  it("keeps one that was edited since", async () => {
    const made = await decided("to pay by check");
    const row = await proposalRow(made.proposal.proposalId!);
    await editProposal(kale, row.id, {
      kind: "decision",
      sectionId: row.sectionId!,
      title: "Pay by check, every second Friday",
      businessTag: "",
      proposedOfficial: doc("We pay by check, every second Friday."),
      baseVersionId: row.baseVersionId,
      noteIds: [made.noteId],
    });
    expect((await undoAiAction(casey, made.proposal.id)).words).toBe(
      "Kale has already edited this, so it was not undone. Open the proposal to decline or withdraw it.",
    );
    expect((await proposalRow(row.id)).status).toBe("open");
    await declineProposal(casey, row.id, "");
  });

  it("leaves a decision that was approved, and one already declined", async () => {
    const made = await decided("to pay every two weeks");
    const id = made.proposal.proposalId!;
    await approveProposal(kale, id, { revision: 1, currentVersionId: null });
    await approveProposal(casey, id, { revision: 1, currentVersionId: null });
    const row = await proposalRow(id);
    expect(row.status).toBe("approved");
    expect((await undoAiAction(casey, made.proposal.id)).words).toBe(
      `This was approved on ${formatDate(row.decidedAt!)}, so it is a decision now. To change it, propose a change.`,
    );
    expect(await proposalRow(id)).toEqual(row);

    const other = await sorted("Benefits: we decided on dental");
    await declineProposal(casey, other.proposal.proposalId!, "Not this year");
    const before = await proposalRow(other.proposal.proposalId!);
    expect((await undoAiAction(kale, other.proposal.id)).words).toBe("The proposal had been declined already.");
    expect(await proposalRow(other.proposal.proposalId!)).toEqual(before);
  });
});

describe("who may undo", () => {
  it("is not an Advisor, and Undo is shown only to Owners and only until it is pressed", async () => {
    const { noteId, sort } = await sorted("Budget for Karen");
    await expect(undoAiAction(karen, sort.id)).rejects.toThrow(AppError);
    expect((await actionRow(sort.id)).undoneAt).toBeNull();
    expect((await noteRow(noteId)).sortedAt).not.toBeNull();
    expect([canUndoAi(karen, sort), canUndoAi(kale, sort)]).toEqual([false, true]);
    await undoAiAction(kale, sort.id);
    expect(canUndoAi(kale, await actionRow(sort.id))).toBe(false);
  });

  it("refuses an action that does not exist", async () => {
    await expect(undoAiAction(kale, "99999999-9999-4999-8999-999999999999")).rejects.toThrow(AppError);
    await expect(undoAiAction(kale, "nonsense")).rejects.toThrow(AppError);
  });

  it("does all of it or none of it", async () => {
    const { noteId, sort, todo } = await sorted("Budget, all or nothing. We need to weigh the gravel");
    // The last step of an undo (its line in the activity log) fails: nothing of it may stay.
    failTheUndoLine.on = true;
    try {
      await expect(undoAiAction(casey, sort.id)).rejects.toThrow("made to fail");
      await expect(undoAiAction(casey, todo.id)).rejects.toThrow("made to fail");
    } finally {
      failTheUndoLine.on = false;
    }
    const row = await noteRow(noteId);
    expect([row.sortedByAi, row.sortedBy]).toEqual([true, kale.id]);
    expect(await liveFilings(noteId)).toHaveLength(1);
    expect((await todoRow(todo.todoId!)).removedAt).toBeNull();
    expect([(await actionRow(sort.id)).undoneAt, (await actionRow(todo.id)).undoneAt]).toEqual([null, null]);
    // And it still works afterwards.
    expect((await undoAiAction(casey, todo.id)).done).toBe(true);
  });
});
