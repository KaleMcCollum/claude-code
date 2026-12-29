import { and, desc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { asSystem } from "@/db/client";
import { activityLog, aiActions, approvals, noteRevisions, noteSections, notes, officialVersions, proposals, todos } from "@/db/schema";
import { aiActionFor, aiActionsForNotes } from "@/lib/ai/log";
import { countSendableNotes, sortBatchWords, sortNoteWithAi, sortUnsortedWithAi } from "@/lib/ai/sort";
import { AiUnavailable } from "@/lib/ai/shapes";
import { listActivity } from "@/lib/activity";
import { addNote, editNote, loadNote, removeNote, sortNote } from "@/lib/notes";
import { type Actor, AppError } from "@/lib/permissions";
import { approveProposal, loadProposal, proposalsForNotes, waitingOn, activeApprovers } from "@/lib/proposals";
import { docToText } from "@/lib/richtext";
import { archiveSection, flattenTree, loadTree } from "@/lib/sections";
import { addTodo, todosForNotes } from "@/lib/todos";
import { NOTHING, countingAi, doc, sectionId, setAi } from "./helpers/ai";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

let kale: Actor;
let casey: Actor;
beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  await setAi(kale, true);
});
afterEach(() => vi.restoreAllMocks());

const noteRow = async (id: string) => (await asSystem((db) => db.select().from(notes).where(eq(notes.id, id))))[0];
const filings = (noteId: string) =>
  asSystem((db) => db.select().from(noteSections).where(and(eq(noteSections.noteId, noteId), isNull(noteSections.removedAt))));
const actions = (noteId: string) => asSystem((db) => db.select().from(aiActions).where(eq(aiActions.noteId, noteId)));
const todosOf = (noteId: string) => asSystem((db) => db.select().from(todos).where(eq(todos.sourceNoteId, noteId)));
const proposalsOf = async (noteId: string) => {
  const lines = (await asSystem((db) => proposalsForNotes(db, [noteId]))).get(noteId) ?? [];
  return Promise.all(lines.map(async (line) => (await asSystem((db) => loadProposal(db, line.id)))!));
};
const logFor = (noteId: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, noteId)).orderBy(desc(activityLog.id)));

describe("sorting a note with the AI", () => {
  it("never changes the note's words", async () => {
    const body = doc("Budget talk:  the  patio heaters, 2 of them.", "We need to ask Casey for the invoice by 2027-01-15");
    const { id } = await addNote(kale, { body });
    const before = await noteRow(id);
    expect(await sortNoteWithAi(kale, id, { ai: countingAi().ai })).toEqual({ outcome: "sorted" });
    const after = await noteRow(id);
    expect(JSON.stringify(after.body)).toBe(JSON.stringify(before.body));
    expect(after.bodyText).toBe(before.bodyText);
    expect(after.editedAt).toBeNull();
    expect(after.wordingByAi).toBe(false);
    expect(after.createdBy).toBe(before.createdBy);
    expect(await asSystem((db) => db.select().from(noteRevisions).where(eq(noteRevisions.noteId, id)))).toEqual([]);
  });

  it("files the note, marks the filing and the sorting as the AI's, and sets the business tag only when there is none", async () => {
    const budget = await sectionId("Budget");
    const signage = await sectionId("Signage");
    const { id } = await addNote(kale, { body: doc("The budget for signage at the garden center went up") });
    const tagged = await addNote(kale, { body: doc("More budget for the garden center") });
    await sortNote(kale, tagged.id, await asSystem((db) => loadTree(db)), { sectionIds: [], businessTag: "both", sorted: false });

    expect((await sortNoteWithAi(kale, id, { ai: countingAi().ai })).outcome).toBe("sorted");
    expect((await sortNoteWithAi(kale, tagged.id, { ai: countingAi().ai })).outcome).toBe("sorted");

    const links = await filings(id);
    expect(links.map((link) => link.sectionId).sort()).toEqual([budget, signage].sort());
    expect(links.every((link) => link.byAi && link.createdBy === kale.id)).toBe(true);
    const row = await noteRow(id);
    expect([row.sortedByAi, row.sortedBy, row.businessTag]).toEqual([true, kale.id, "garden_center"]);
    expect(row.sortedAt).not.toBeNull();
    // A tag a person chose is never replaced.
    expect((await noteRow(tagged.id)).businessTag).toBe("both");

    const view = (await asSystem(async (db) => loadNote(db, await loadTree(db), id)))!;
    expect([view.sorted, view.sortedByAi]).toEqual([true, true]);
    // One action in the log of what the AI did, in the person's name, with what Undo needs.
    const [action] = await actions(id);
    expect([action.kind, action.createdBy, action.model, action.undoneAt]).toEqual(["sort", kale.id, "fake", null]);
    expect(action.summary).toBe("Filed under 5.2 Signage, 8.1 Budget and tagged Garden Center");
    expect(action.detail).toEqual({ linkIds: expect.arrayContaining(links.map((link) => link.id)), tagSet: "garden_center" });
    const read = (await asSystem((db) => aiActionsForNotes(db, [id, tagged.id]))).get(id)!;
    expect(read.map((one) => [one.kind, one.summary, one.forName, one.undoneAt])).toEqual([["sort", action.summary, "Kale", null]]);

    // A person's own sorting afterwards takes the AI's mark off the note.
    await sortNote(casey, id, await asSystem((db) => loadTree(db)), { sectionIds: [budget], businessTag: "garden_center", sorted: true });
    expect((await noteRow(id)).sortedByAi).toBe(false);
  });

  it("makes a to-do tied to the note and its section, given to the person named, as the AI's", async () => {
    const { id } = await addNote(kale, { body: doc("Signage. We need to ask Casey about the sign permit by 2027-02-01") });
    await sortNoteWithAi(kale, id, { ai: countingAi().ai });
    const [todo] = await todosOf(id);
    expect([todo.title, todo.assignedTo, todo.dueDate, todo.sectionId, todo.byAi, todo.createdBy, todo.status]).toEqual([
      "We need to ask Casey about the sign permit by 2027-02-01",
      casey.id,
      "2027-02-01",
      await sectionId("Signage"),
      true,
      kale.id,
      "open",
    ]);
    expect((await asSystem((db) => todosForNotes(db, [id]))).get(id)).toEqual([
      { id: todo.id, title: todo.title, status: "open", statusWords: "open", byAi: true },
    ]);
    const action = (await asSystem((db) => aiActionFor(db, { todoId: todo.id })))!;
    expect([action.kind, action.noteId, action.summary]).toEqual(["todo", id, `Made the to-do "${todo.title}"`]);
    // A to-do a person made has no such action.
    const own = await addTodo(kale, { title: "Sweep the lot" });
    expect(await asSystem((db) => aiActionFor(db, { todoId: own.id }))).toBeNull();
  });

  it("makes proposals for a new section and for a decision: open, never approved, with the official text untouched", async () => {
    const wages = await sectionId("Wages");
    const versionsBefore = await asSystem((db) => db.select().from(officialVersions));
    const shape = async () => flattenTree(await asSystem((db) => loadTree(db))).map((node) => `${node.number} ${node.title}`);
    const treeBefore = await shape();
    const { id } = await addNote(kale, { body: doc("Wages: we decided seasonal staff start at $15. Nowhere fits the rest") });
    expect((await sortNoteWithAi(kale, id, { ai: countingAi().ai })).outcome).toBe("sorted");

    const made = await proposalsOf(id);
    expect(made).toHaveLength(2);
    const structure = made.find((view) => view.type === "structure")!;
    const decision = made.find((view) => view.type !== "structure")!;
    for (const view of made) {
      expect([view.status, view.byAi, view.proposedById, view.revision]).toEqual(["open", true, kale.id, 1]);
      // The AI approves nothing: not even in the name of the person it ran for.
      expect(await asSystem((db) => db.select().from(approvals).where(eq(approvals.proposalId, view.id)))).toEqual([]);
      const waiting = waitingOn(view, await asSystem((db) => activeApprovers(db)))!;
      expect(JSON.stringify(waiting)).toContain(kale.id);
      expect(JSON.stringify(waiting)).toContain(casey.id);
      const action = (await asSystem((db) => aiActionFor(db, { proposalId: view.id })))!;
      expect([action.kind, action.noteId]).toEqual(["proposal", id]);
    }
    expect(structure.structureChange).toMatchObject({ action: "add", title: "Notes that fit nowhere" });
    expect([decision.sectionId, decision.title]).toEqual([wages, "Wages: we decided seasonal staff start at $15"]);
    // Nothing official changed, and no section was added.
    expect(await asSystem((db) => db.select().from(officialVersions))).toEqual(versionsBefore);
    expect(await shape()).toEqual(treeBefore);

    // The person it ran for approves like anyone, and it still takes the other Owner.
    const seen = { revision: decision.revision, currentVersionId: null };
    await approveProposal(kale, decision.id, seen);
    expect((await asSystem((db) => loadProposal(db, decision.id)))!.status).toBe("open");
    await approveProposal(casey, decision.id, seen);
    expect((await asSystem((db) => loadProposal(db, decision.id)))!.status).toBe("approved");
  });

  it("proposes a decision as the current official text plus one line, carried over untouched", async () => {
    const hiring = await sectionId("Hiring");
    // Official text first, by the two Owners.
    const { createProposal } = await import("@/lib/proposals");
    const first = await createProposal(kale, {
      kind: "decision",
      sectionId: hiring,
      title: "How we hire",
      businessTag: "",
      proposedOfficial: doc("We hire in March.", "Two interviews each."),
      baseVersionId: null,
      noteIds: [],
    });
    await approveProposal(casey, first, { revision: 1, currentVersionId: null });
    const [current] = await asSystem((db) => db.select().from(officialVersions).where(eq(officialVersions.sectionId, hiring)));

    const { id } = await addNote(casey, { body: doc("Hiring: we decided to add a paid trial day") });
    await sortNoteWithAi(casey, id, { ai: countingAi().ai });
    const [proposal] = await asSystem((db) => db.select().from(proposals).where(and(eq(proposals.sectionId, hiring), eq(proposals.status, "open"))));
    expect(docToText(proposal.proposedOfficial as never)).toBe(
      "We hire in March.\nTwo interviews each.\nHiring: we decided to add a paid trial day.",
    );
    expect([proposal.baseVersionId, proposal.proposedBy, proposal.byAi]).toEqual([current.id, casey.id, true]);
    expect((await asSystem((db) => db.select().from(officialVersions).where(eq(officialVersions.sectionId, hiring))))).toEqual([current]);
  });

  it("writes every line in the activity log as the AI's, tied to the action, for the person it ran for", async () => {
    const { id } = await addNote(kale, { body: doc("Benefits. We need to price dental. We decided to offer dental") });
    await sortNoteWithAi(kale, id, { ai: countingAi().ai });
    const { rows } = await listActivity(kale, { limit: 4 });
    const mine = rows.filter((row) => row.byAi);
    expect(mine.map((row) => row.summary).sort()).toEqual(
      [
        expect.stringMatching(/^AI filed a note from .+ under 2\.2 Benefits$/),
        'AI added the to-do "We need to price dental" from a note',
        expect.stringMatching(/^AI proposed: /),
      ].sort(),
    );
    expect(mine.every((row) => row.userName === "Kale" && row.aiActionId !== null && row.aiUndone === false)).toBe(true);
    expect(new Set(mine.map((row) => row.aiActionId))).toEqual(new Set((await actions(id)).map((action) => action.id)));
    // A person's own line carries no mark.
    await addNote(kale, { body: doc("plain") });
    const [plain] = (await listActivity(kale, { limit: 1 })).rows;
    expect([plain.byAi, plain.aiActionId, plain.aiUndone]).toEqual([false, null, false]);
  });

  it("sends only what sorting needs", async () => {
    const counting = countingAi();
    const { id } = await addNote(kale, { body: doc("Scheduling for spring") });
    await sortNoteWithAi(kale, id, { ai: counting.ai });
    const [sent] = counting.sent;
    expect(Object.keys(sent).sort()).toEqual(["note", "open_proposals", "open_todos", "people", "sections"]);
    expect(sent.note).toEqual({ text: "Scheduling for spring", written_by: kale.id, day: (await noteRow(id)).logDate });
    expect(sent.people.map((person) => Object.keys(person).sort())).toEqual([["id", "name"], ["id", "name"]]);
    expect(JSON.stringify(sent)).not.toContain("example.com");
    expect(sent.sections.every((section) => Object.keys(section).sort().join() === "id,name,number,parent")).toBe(true);
  });
});

describe("a note is sent once", () => {
  it("is not sent again after an answer that found no section, by the button or by itself", async () => {
    const counting = countingAi(() => NOTHING);
    const { id } = await addNote(kale, { body: doc("Something about nothing in particular") });
    expect(await sortNoteWithAi(kale, id, { ai: counting.ai })).toEqual({ outcome: "no_section" });
    expect((await noteRow(id)).sortedAt).toBeNull();
    expect((await actions(id)).map((action) => [action.kind, action.summary])).toEqual([["sort", "Found no section for this note"]]);
    expect((await logFor(id))[0].summary).toMatch(/^AI looked at a note from .+ and found no section for it$/);

    expect(await sortNoteWithAi(kale, id, { ai: counting.ai })).toEqual({ outcome: "left" });
    const batch = await sortUnsortedWithAi(kale, { ai: counting.ai });
    expect(batch.off).toBe(false);
    // (The button took other notes that were waiting; this one was not among them.)
    expect(counting.sent.filter((sent) => sent.note.text === "Something about nothing in particular")).toHaveLength(1);
    expect(await actions(id)).toHaveLength(1);
  });

  it("applies once when two runs start at the same moment", async () => {
    const counting = countingAi();
    const { id } = await addNote(kale, { body: doc("Training. We need to book the trainer") });
    const outcomes = await Promise.all([sortNoteWithAi(kale, id, { ai: counting.ai }), sortNoteWithAi(casey, id, { ai: counting.ai })]);
    expect(outcomes.map((one) => one.outcome).sort()).toEqual(["left", "sorted"]);
    expect(await actions(id)).toHaveLength(2);
    expect(await todosOf(id)).toHaveLength(1);
    expect(await filings(id)).toHaveLength(1);
  });

  it("skips a to-do, a new section and a decision that are already there", async () => {
    await addTodo(casey, { title: "we need to order mulch" });
    const first = await addNote(kale, { body: doc("Perennials. We need to order mulch. We decided to stock hostas. Nowhere fits this") });
    const second = await addNote(casey, { body: doc("Perennials again. We decided to stock hostas. Nowhere fits this either") });
    const proposalsBefore = (await asSystem((db) => db.select().from(proposals))).length;
    await sortNoteWithAi(kale, first.id, { ai: countingAi().ai });
    expect(await todosOf(first.id)).toEqual([]);
    expect((await asSystem((db) => db.select().from(proposals))).length).toBe(proposalsBefore + 1);
    // (The made-up section is waiting from an earlier test already; the decision is new here.)
    await sortNoteWithAi(casey, second.id, { ai: countingAi().ai });
    expect((await asSystem((db) => db.select().from(proposals))).length).toBe(proposalsBefore + 1);
    expect((await actions(second.id)).map((action) => action.kind)).toEqual(["sort"]);
    expect(await filings(second.id)).toHaveLength(1);
  });
});

describe("when the AI gives no usable answer", () => {
  const untouched = async (id: string) => {
    expect((await noteRow(id)).sortedAt).toBeNull();
    expect(await filings(id)).toEqual([]);
    expect(await actions(id)).toEqual([]);
    expect(await todosOf(id)).toEqual([]);
  };

  it("asks once more after one bad answer and applies the good one", async () => {
    const { id } = await addNote(kale, { body: doc("Bad answer once, about the budget") });
    const counting = countingAi();
    expect(await sortNoteWithAi(kale, id, { ai: counting.ai })).toEqual({ outcome: "sorted" });
    expect(counting.calls()).toBe(2);
    expect(await filings(id)).toHaveLength(1);
  });

  it("leaves the note Unsorted after two bad answers, and after an answer naming a section that does not exist", async () => {
    const { id } = await addNote(kale, { body: doc("Bad answer twice, about the budget") });
    const counting = countingAi();
    expect(await sortNoteWithAi(kale, id, { ai: counting.ai })).toEqual({ outcome: "failed", failure: "invalid" });
    expect(counting.calls()).toBe(2);
    await untouched(id);

    const made = countingAi(() => ({ ...NOTHING, sections: ["99999999-9999-4999-8999-999999999999"] }));
    expect((await sortNoteWithAi(kale, id, { ai: made.ai })).failure).toBe("invalid");
    await untouched(id);
    // It can be tried again later: nothing says it was sent.
    expect((await sortNoteWithAi(kale, id, { ai: countingAi(() => NOTHING).ai })).outcome).toBe("no_section");
  });

  it("leaves the note Unsorted when the service fails, refuses or takes too long", async () => {
    const { id } = await addNote(kale, { body: doc("No service today, about the budget") });
    expect(await sortNoteWithAi(kale, id, { ai: countingAi().ai })).toEqual({ outcome: "failed", failure: "connection" });
    for (const reason of ["refusal", "key", "busy", "cut_off"] as const) {
      const failing = countingAi(() => {
        throw new AiUnavailable(reason);
      });
      expect(await sortNoteWithAi(kale, id, { ai: failing.ai })).toEqual({ outcome: "failed", failure: reason });
      expect(failing.calls()).toBe(1);
    }
    const hanging = countingAi(() => new Promise(() => {}));
    expect(await sortNoteWithAi(kale, id, { ai: hanging.ai, deadlineMs: 40 })).toEqual({ outcome: "failed", failure: "timeout" });
    await untouched(id);
  });

  it("leaves alone a note that was removed, sorted or edited, before or while the AI was asked", async () => {
    const budget = await sectionId("Budget");
    const tree = await asSystem((db) => loadTree(db));
    const removed = await addNote(kale, { body: doc("Budget one") });
    await removeNote(kale, removed.id);
    const sorted = await addNote(kale, { body: doc("Budget two") });
    await sortNote(kale, sorted.id, tree, { sectionIds: [budget], businessTag: null, sorted: true });
    const never = countingAi();
    expect((await sortNoteWithAi(kale, removed.id, { ai: never.ai })).outcome).toBe("left");
    expect((await sortNoteWithAi(kale, sorted.id, { ai: never.ai })).outcome).toBe("left");
    expect((await sortNoteWithAi(kale, "not-an-id", { ai: never.ai })).outcome).toBe("left");
    expect(never.calls()).toBe(0);

    // While the AI is thinking: the answer is for words that are no longer the note's, so it is dropped.
    const meanwhile: [string, (id: string) => Promise<unknown>][] = [
      ["edited", (id) => editNote(kale, id, doc("Signage instead"))],
      ["removed", (id) => removeNote(kale, id)],
      ["sorted", (id) => sortNote(kale, id, tree, { sectionIds: [], businessTag: null, sorted: true })],
    ];
    for (const [what, change] of meanwhile) {
      const { id } = await addNote(kale, { body: doc("Budget three. We need to count the tills") });
      const slow = countingAi(async (input) => {
        await change(id);
        return { ...NOTHING, sections: [input.sections.find((section) => section.name === "Budget")!.id] };
      });
      expect((await sortNoteWithAi(kale, id, { ai: slow.ai })).outcome, what).toBe("left");
      expect(await actions(id), what).toEqual([]);
      expect((await filings(id)).filter((link) => link.byAi), what).toEqual([]);
    }
  });

  it("drops an answer that arrives after AI was switched off", async () => {
    const { id } = await addNote(kale, { body: doc("Budget four, switched off meanwhile. We need to count the hoses") });
    const slow = countingAi(async (input) => {
      await setAi(kale, false);
      return { ...NOTHING, sections: [input.sections.find((section) => section.name === "Budget")!.id] };
    });
    try {
      expect((await sortNoteWithAi(kale, id, { ai: slow.ai })).outcome).toBe("left");
    } finally {
      await setAi(kale, true);
    }
    expect(slow.calls()).toBe(1);
    expect(await actions(id)).toEqual([]);
    expect(await filings(id)).toEqual([]);
    expect(await todosOf(id)).toEqual([]);
    expect((await noteRow(id)).sortedAt).toBeNull();
  });

  it("drops an output the rules refuse and keeps the others", async () => {
    const budget = await sectionId("Budget");
    const offices = await sectionId("Offices and Finishing");
    const { id } = await addNote(kale, { body: doc("Paint and money") });
    const ai = countingAi(async () => {
      // Archived a moment after the sections were read.
      await archiveSection(casey, offices);
      return {
        ...NOTHING,
        sections: [budget],
        todos: [
          { title: "Pick the office paint", assigned_to: null, due_date: null, section: offices },
          { title: "Set the paint money aside", assigned_to: null, due_date: null, section: budget },
        ],
        decision: { section: offices, title: "Offices are white", line: "The offices are painted white." },
      };
    });
    expect(await sortNoteWithAi(kale, id, { ai: ai.ai })).toEqual({ outcome: "sorted" });
    expect((await todosOf(id)).map((todo) => todo.title)).toEqual(["Set the paint money aside"]);
    expect((await actions(id)).map((action) => action.kind).sort()).toEqual(["sort", "todo"]);
    expect(await proposalsOf(id)).toEqual([]);
  });
});

describe("Sort with AI", () => {
  it("takes the ten oldest unsorted notes that were not sent before, and says what is left", async () => {
    // Everything unsorted so far is put out of the way first.
    await sortUnsortedWithAi(kale, { ai: countingAi(() => NOTHING).ai });
    await sortUnsortedWithAi(kale, { ai: countingAi(() => NOTHING).ai });
    const ids: string[] = [];
    for (let n = 1; n <= 12; n += 1) {
      ids.push((await addNote(kale, { body: doc(n % 2 ? `Budget line ${n}` : `Loose thought ${n}`), now: new Date(Date.now() - (13 - n) * 1000) })).id);
    }
    const counting = countingAi();
    const first = await sortUnsortedWithAi(kale, { ai: counting.ai });
    expect(first).toEqual({ off: false, sorted: 5, notSorted: 5, waiting: 2, failure: null });
    expect(counting.calls()).toBe(10);
    expect(counting.sent.map((sent) => sent.note.text).sort()).toEqual(
      ids.slice(0, 10).map((_, index) => ((index + 1) % 2 ? `Budget line ${index + 1}` : `Loose thought ${index + 1}`)).sort(),
    );
    expect(sortBatchWords(first)).toBe("Sorted 5 notes. 5 could not be sorted and are still here. 2 more are waiting. Press Sort with AI again.");
    const second = await sortUnsortedWithAi(kale, { ai: counting.ai });
    expect(second).toEqual({ off: false, sorted: 1, notSorted: 1, waiting: 0, failure: null });
    expect((await sortUnsortedWithAi(kale, { ai: counting.ai })).sorted).toBe(0);
    expect(counting.calls()).toBe(12);
  });

  it("starts no new note once forty seconds have passed", async () => {
    for (let n = 1; n <= 7; n += 1) await addNote(kale, { body: doc(`Late budget line ${n}`) });
    const counting = countingAi();
    let time = 0;
    const clock = () => {
      const now = time;
      time += 25_000;
      return now;
    };
    // (The clock is read once at the start and once before each group of five.)
    const result = await sortUnsortedWithAi(kale, { ai: counting.ai, clock });
    expect(result).toEqual({ off: false, sorted: 5, notSorted: 0, waiting: 2, failure: null });
    expect(counting.calls()).toBe(5);
    await sortUnsortedWithAi(kale, { ai: counting.ai });
  });

  it("says so when the service cannot be reached, and leaves every note as it was", async () => {
    const { id } = await addNote(kale, { body: doc("No service for this budget note") });
    const result = await sortUnsortedWithAi(kale, { ai: countingAi().ai });
    expect(result).toEqual({ off: false, sorted: 0, notSorted: 1, waiting: 0, failure: "connection" });
    expect(sortBatchWords(result)).toMatch(/could not be reached, so nothing was sorted\. The notes are still here/);
    expect((await noteRow(id)).sortedAt).toBeNull();
    const wrongKey = countingAi(() => {
      throw new AiUnavailable("key");
    });
    expect(sortBatchWords(await sortUnsortedWithAi(kale, { ai: wrongKey.ai }))).toMatch(/key was not accepted/);
  });

  /** Everything unsorted so far is looked at once, so it is not sent again. */
  const clearWaiting = async () => {
    for (let n = 0; n < 20 && (await asSystem((db) => countSendableNotes(db))) > 0; n += 1) {
      await sortUnsortedWithAi(kale, { ai: countingAi(() => NOTHING).ai });
    }
    expect(await asSystem((db) => countSendableNotes(db))).toBe(0);
  };

  it("goes on to newer notes past the ones the AI could not sort, and says so when it could sort none", async () => {
    await clearWaiting();
    for (let n = 1; n <= 10; n += 1) {
      await addNote(kale, { body: doc(`Stubborn note ${n}`), now: new Date(Date.now() - (30 - n) * 1000) });
    }
    const refusing = () =>
      countingAi((input) => {
        if (input.note.text.startsWith("Stubborn")) throw new AiUnavailable("refusal");
        return { ...NOTHING, sections: [input.sections.find((section) => section.name === "Budget")!.id] };
      });
    // Only notes the AI cannot sort: the service was reached, so the sentence does not say it was not.
    const none = refusing();
    const allRefused = await sortUnsortedWithAi(kale, { ai: none.ai });
    expect(allRefused).toEqual({ off: false, sorted: 0, notSorted: 10, waiting: 0, failure: "refusal" });
    expect(sortBatchWords(allRefused)).toBe("The AI could not sort these notes. They are still here. Sort them by hand.");
    expect(sortBatchWords({ ...allRefused, failure: "invalid" })).toBe(sortBatchWords(allRefused));
    expect(sortBatchWords({ ...allRefused, failure: "timeout" })).toMatch(/could not be reached/);

    // A newer note behind them is reached at the same press.
    const good = await addNote(kale, { body: doc("Fresh budget note behind the stubborn ones") });
    const some = refusing();
    const result = await sortUnsortedWithAi(kale, { ai: some.ai });
    expect(result).toEqual({ off: false, sorted: 1, notSorted: 10, waiting: 0, failure: null });
    expect(some.calls()).toBe(11);
    expect((await noteRow(good.id)).sortedAt).not.toBeNull();
    expect(sortBatchWords(result)).toBe("Sorted 1 note. 10 could not be sorted and are still here.");
    await clearWaiting();
  });

  it("stops at the first group when the service itself fails, and never sends more than thirty notes at a press", async () => {
    await clearWaiting();
    for (let n = 1; n <= 32; n += 1) await addNote(kale, { body: doc(`Queue note ${n}`) });
    const down = countingAi(() => {
      throw new AiUnavailable("connection");
    });
    expect(await sortUnsortedWithAi(kale, { ai: down.ai })).toEqual({ off: false, sorted: 0, notSorted: 5, waiting: 27, failure: "connection" });
    expect(down.calls()).toBe(5);
    const refusing = countingAi(() => {
      throw new AiUnavailable("refusal");
    });
    expect(await sortUnsortedWithAi(kale, { ai: refusing.ai })).toEqual({ off: false, sorted: 0, notSorted: 30, waiting: 2, failure: "refusal" });
    expect(refusing.calls()).toBe(30);
    await clearWaiting();
  });

  it("has nothing to send once every unsorted note was looked at, and says they need a person", async () => {
    await clearWaiting();
    const { id } = await addNote(kale, { body: doc("A thought that fits nowhere") });
    expect(await asSystem((db) => countSendableNotes(db))).toBe(1);
    expect((await sortNoteWithAi(kale, id, { ai: countingAi(() => NOTHING).ai })).outcome).toBe("no_section");
    // Still unsorted, and no longer something the button would take: the pages draw no button for it.
    expect((await noteRow(id)).sortedAt).toBeNull();
    expect(await asSystem((db) => countSendableNotes(db))).toBe(0);
    const never = countingAi();
    const result = await sortUnsortedWithAi(kale, { ai: never.ai });
    expect(result).toEqual({ off: false, sorted: 0, notSorted: 0, waiting: 0, failure: null });
    expect(never.calls()).toBe(0);
    expect(sortBatchWords(result)).toBe("There is nothing left for the AI to sort. The notes still here need sorting by hand.");
  });

  it("is not for an Advisor: neither the button nor one note", async () => {
    const karen = await insertUser("Karen", "karen@example.com", "advisor");
    const { id } = await addNote(kale, { body: doc("Budget for Karen to read") });
    const counting = countingAi();
    await expect(sortUnsortedWithAi(karen, { ai: counting.ai })).rejects.toThrow(AppError);
    await expect(sortNoteWithAi(karen, id, { ai: counting.ai })).rejects.toThrow(AppError);
    expect(counting.calls()).toBe(0);
  });
});
