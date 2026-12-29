import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, asUser } from "@/db/client";
import { activityLog, sections, todos } from "@/db/schema";
import { addNote, removeNote, restoreNote, sortNote } from "@/lib/notes";
import type { Actor } from "@/lib/permissions";
import { ASSIGNEE_NOT_ON_OFFER, FORM_UNREADABLE, overdueWords, statusSetLine } from "@/lib/records";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import {
  SOURCE_NOTE_GONE,
  TICK_UNREADABLE,
  TODO_ADD_FROM_TODAY_PATH,
  TODO_LABELS,
  TODO_ORDERS,
  TODO_ORDER_LABELS,
  TODO_PRIORITIES,
  TODO_PRIORITY_LABELS,
  TODO_QUICK_DUE_LABEL,
  TODO_SHOWS,
  TODO_SHOW_LABELS,
  TODO_STATUSES,
  TODO_STATUS_LABELS,
  type TodoInput,
  addTodo,
  editTodo,
  isTodoOrder,
  isTodoShow,
  listRemovedTodos,
  listTodos,
  listTodosDue,
  listTodosOfSection,
  loadTodo,
  notePath,
  quickAddDue,
  removeTodo,
  restoreTodo,
  setTodoStatus,
  sourceNoteLabel,
  tickTodo,
  todoFromNotePath,
  todoPath,
  todoDueWords,
  todoPriorityWords,
  todoStartFromNote,
  todosForNotes,
} from "@/lib/todos";
import { changeUserRole, removeUser } from "@/lib/users";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

withTestDatabase();

/**
 * To-dos. Everything in them is made up.
 */

const TODAY = "2026-11-30";
const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const view = async (id: string) => (await asSystem((db) => loadTodo(db, id, TODAY)))!;
/** What an edit page hands its form: the time the record was last changed. */
const seenOf = async (id: string) => (await view(id)).updatedAt.toISOString();
const row = async (id: string) => (await asSystem((db) => db.select().from(todos).where(eq(todos.id, id))))[0];
const logOf = (id: string) =>
  asSystem((db) => db.select().from(activityLog).where(eq(activityLog.entityId, id)).orderBy(asc(activityLog.id)));
/** The titles of the list, with the ordering and the filter given. */
const shown = async (filters: Parameters<typeof listTodos>[2] = {}) => (await asSystem((db) => listTodos(db, TODAY, filters))).rows.map((todo) => todo.title);
/** A moment, so that two changes never carry the same time. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A time in the past, a number of minutes after noon on November 2, 2026 (so that "in the order they were added" is known). */
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 18, minutes));
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";
const DENIED = "You don't have permission to do that.";
const NOT_ON_OFFER = 'That section can no longer be chosen (it may have been archived). Choose another section, or "No section".';

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signage: string;
let construction: string;
let wages: string;
/** A section's number and name as they are right now ("5.2 Signage"). A section that is restored comes back last in its group. */
const numbered = async (id: string) => {
  const node = flattenTree(await asSystem((db) => loadTree(db))).find((section) => section.id === id)!;
  return `${node.number} ${node.title}`;
};

/** What the full to-do form sends, with `fields` filled in. */
const form = (fields: Partial<TodoInput> & { sourceNoteId?: unknown; now?: Date } = {}) => ({
  title: "Call the electrician",
  description: null as unknown,
  assignedTo: "",
  dueDate: "",
  businessTag: "",
  sectionId: "",
  ...fields,
});

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  const tree = flattenTree(await asSystem((db) => loadTree(db)));
  signage = tree.find((node) => node.title === "Signage")!.id;
  construction = tree.find((node) => node.title === "Construction")!.id;
  wages = tree.find((node) => node.title === "Wages")!.id;
});

describe("adding a to-do", () => {
  it("the quick-add line sends a title and nothing else: the to-do starts Open, of Normal priority, Unassigned, with no due date", async () => {
    const { id } = await addTodo(kale, { title: "  Call   the electrician ", now: at(0) });
    expect(await view(id)).toMatchObject({
      id,
      title: "Call the electrician",
      description: null,
      assignedTo: null,
      dueDate: null,
      status: "open",
      statusByName: "Kale",
      overdue: false,
      priority: "normal",
      businessTag: null,
      section: null,
      sourceNote: null,
      byAi: false,
      removedAt: null,
      removedByName: null,
    });
    const stored = await row(id);
    expect(stored).toMatchObject({ createdBy: kale.id, updatedBy: kale.id, statusBy: kale.id, descriptionText: "", byAi: false });
    // Who set the status and when start as who added it and when.
    expect(stored.statusAt).toEqual(stored.createdAt);
    expect(stored.createdAt).toEqual(at(0));
    expect((await logOf(id)).map((entry) => [entry.action, entry.entityType, entry.summary, entry.userId])).toEqual([
      ["todo.added", "todo", 'Added the to-do "Call the electrician"', kale.id],
    ]);
    expect((await logOf(id))[0].data).toEqual({ assignedTo: null, dueDate: null, status: "open", priority: "normal", businessTag: null, sectionId: null, sourceNoteId: null });
  });

  it("the quick-add line can send a due date with it, which may be today, past or to come", async () => {
    const { id } = await addTodo(casey, { title: "Order the open sign", dueDate: "2026-12-04", now: at(1) });
    expect(await view(id)).toMatchObject({ title: "Order the open sign", dueDate: "2026-12-04", overdue: false, status: "open", statusByName: "Casey" });
    const late = await addTodo(casey, { title: "Renew the seed license", dueDate: "2026-11-20", now: at(2) });
    expect(await view(late.id)).toMatchObject({ dueDate: "2026-11-20", overdue: true });
    expect(overdueWords("2026-11-20", TODAY)).toBe("Overdue, was due Nov 20");
    // Due today is not overdue.
    const today = await addTodo(casey, { title: "Water the seedlings", dueDate: TODAY, now: at(3) });
    expect((await view(today.id)).overdue).toBe(false);
  });

  it("the full form keeps the description, the person, the priority, the business and the section", async () => {
    const before = (await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0];
    const { id } = await addTodo(
      kale,
      form({
        title: "Hang the road sign",
        description: doc("  Two people.  Bring the tall ladder. "),
        assignedTo: casey.id,
        dueDate: "2026-12-10",
        priority: "high",
        businessTag: "both",
        sectionId: signage,
        now: at(4),
      }),
    );
    expect(await view(id)).toMatchObject({
      title: "Hang the road sign",
      // Long text is kept exactly as typed.
      description: doc("  Two people.  Bring the tall ladder. "),
      assignedTo: { id: casey.id, name: "Casey" },
      dueDate: "2026-12-10",
      priority: "high",
      businessTag: "both",
      section: { id: signage, label: "5.2 Signage", archived: false },
      status: "open",
    });
    expect(await row(id)).toMatchObject({ descriptionText: "Two people.  Bring the tall ladder.", assignedTo: casey.id });
    expect((await logOf(id))[0].data).toEqual({ assignedTo: casey.id, dueDate: "2026-12-10", status: "open", priority: "high", businessTag: "both", sectionId: signage, sourceNoteId: null });
    // The words of the description never go into the log.
    expect(JSON.stringify(await logOf(id))).not.toContain("ladder");
    // Linking a to-do to a section is not a change to the section.
    expect((await asSystem((db) => db.select().from(sections).where(eq(sections.id, signage))))[0]).toEqual(before);
  });

  it("can be recorded as already In progress or Done", async () => {
    const { id } = await addTodo(casey, form({ title: "Paint the office", status: "in_progress", priority: "low", now: at(5) }));
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey", priority: "low" });
    expect((await logOf(id))[0].summary).toBe('Added the to-do "Paint the office", already In progress');
    const done = await addTodo(casey, form({ title: "Pick the paint", status: "done", dueDate: "2026-11-01", now: at(6) }));
    // Done is never overdue, whatever its date.
    expect(await view(done.id)).toMatchObject({ status: "done", overdue: false });
    expect((await logOf(done.id))[0].summary).toBe('Added the to-do "Pick the paint", already Done');
  });

  it("refuses a form that is not filled in or cannot be read, naming the field as it is labelled", async () => {
    await expect(addTodo(kale, form({ title: "   " }))).rejects.toThrow('Fill in "Title" before saving.');
    await expect(addTodo(kale, { title: "" })).rejects.toThrow('Fill in "Title" before saving.');
    await expect(addTodo(kale, form({ title: "x".repeat(161) }))).rejects.toThrow('"Title" can be up to 160 characters. This is 161.');
    await expect(addTodo(kale, form({ title: 5 }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addTodo(kale, form({ dueDate: "next week" }))).rejects.toThrow('"Due date" is not a date the app can read.');
    await expect(addTodo(kale, form({ dueDate: "2026-02-30" }))).rejects.toThrow('"Due date" is not a date the app can read.');
    await expect(addTodo(kale, form({ status: "waiting" }))).rejects.toThrow("Choose Open, In progress or Done.");
    await expect(addTodo(kale, form({ priority: "urgent" }))).rejects.toThrow("Choose a priority: High, Normal or Low.");
    await expect(addTodo(kale, form({ businessTag: "bakery" }))).rejects.toThrow("Choose Garden Center, Coffee Shop or Both.");
    await expect(addTodo(kale, form({ sectionId: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addTodo(kale, form({ assignedTo: "not-an-id" }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addTodo(kale, form({ assignedTo: 7 }))).rejects.toThrow(FORM_UNREADABLE);
    await expect(addTodo(kale, form({ description: 5 }))).rejects.toThrow("That text could not be read. Please try again.");
    await expect(addTodo(kale, null as unknown as TodoInput)).rejects.toThrow(FORM_UNREADABLE);
    expect(Object.values(TODO_LABELS)).toEqual(["Title", "Description", "Assigned to", "Due date", "Status", "Priority", "Business", "Linked section", "Made from"]);
    expect(TODO_QUICK_DUE_LABEL).toBe("Due");
    // "Add to-do" on Today opens the quick-add line with its Due box at today; any other address leaves the box empty.
    expect(TODO_ADD_FROM_TODAY_PATH).toBe("/todo?new=1&due=today");
    expect(new URLSearchParams(TODO_ADD_FROM_TODAY_PATH.split("?")[1]).get("due")).toBe("today");
    expect(quickAddDue("today", TODAY)).toBe(TODAY);
    expect([undefined, "", "tomorrow", "2026-12-24", ["today"], 1].map((value) => quickAddDue(value, TODAY))).toEqual(["", "", "", "", "", ""]);
    expect(TODO_STATUSES.map((status) => TODO_STATUS_LABELS[status])).toEqual(["Open", "In progress", "Done"]);
    expect(TODO_PRIORITIES.map((priority) => TODO_PRIORITY_LABELS[priority])).toEqual(["High", "Normal", "Low"]);
    // A priority is said in words only when it is not the usual one.
    expect(TODO_PRIORITIES.map(todoPriorityWords)).toEqual(["High priority", null, "Low priority"]);
  });

  it("refuses a section that is not among the sections in use, and a person who is not offered", async () => {
    await expect(addTodo(kale, form({ sectionId: NO_SUCH_ID }))).rejects.toThrow(NOT_ON_OFFER);
    await archiveSection(kale, wages);
    try {
      await expect(addTodo(kale, form({ sectionId: wages }))).rejects.toThrow(NOT_ON_OFFER);
    } finally {
      await restoreSection(kale, wages);
    }
    // "Assigned to" offers the people who may manage records and have not been removed.
    expect(ASSIGNEE_NOT_ON_OFFER).toBe('That person can no longer be chosen (they may have been removed, or may no longer be an Owner). Choose someone else, or "Unassigned".');
    await expect(addTodo(kale, form({ assignedTo: karen.id }))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    await expect(addTodo(kale, form({ assignedTo: NO_SUCH_ID }))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    const gone = await insertUser("Gus", "gus@example.com", "owner");
    await removeUser(kale, gone.id);
    await expect(addTodo(kale, form({ assignedTo: gone.id }))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    expect(await asSystem((db) => db.select().from(todos).where(eq(todos.title, "Call the electrician")))).toHaveLength(1);
  });

  it("is for Owners only", async () => {
    const before = (await asSystem((db) => db.select().from(todos))).length;
    await expect(addTodo(karen, form())).rejects.toThrow(DENIED);
    await expect(addTodo(karen, { title: "Sneaky to-do" })).rejects.toThrow(DENIED);
    expect((await asSystem((db) => db.select().from(todos))).length).toBe(before);
  });

  it("the app asks for the permission itself, before the database is asked", async () => {
    // Someone the database would let through (an Owner there), whose sign-in does not carry the
    // permission: the rules refuse on their own, so neither check is hidden behind the other.
    const withoutIt = { ...kale, permissions: kale.permissions.filter((permission) => permission !== "manage_records") };
    const { id } = await addTodo(kale, form({ title: "Checked twice", now: at(7) }));
    await expect(addTodo(withoutIt, form({ title: "Sneaky to-do" }))).rejects.toThrow(DENIED);
    await expect(editTodo(withoutIt, id, form({ title: "Sneaky to-do" }), await seenOf(id))).rejects.toThrow(DENIED);
    await expect(setTodoStatus(withoutIt, id, "done")).rejects.toThrow(DENIED);
    await expect(tickTodo(withoutIt, id, true)).rejects.toThrow(DENIED);
    await expect(removeTodo(withoutIt, id)).rejects.toThrow(DENIED);
    expect(await view(id)).toMatchObject({ title: "Checked twice", status: "open", removedAt: null });
    await removeTodo(kale, id);
    await expect(restoreTodo(withoutIt, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).not.toBeNull();
    expect(await asSystem((db) => db.select().from(todos).where(eq(todos.title, "Sneaky to-do")))).toEqual([]);
  });

  it("the database has the last word: someone who was an Owner a moment ago changes nothing, and nothing is logged", async () => {
    const { id } = await addTodo(kale, form({ title: "Last word", now: at(8) }));
    // Casey's open page still says Owner; Kale has just made her an Advisor.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      await expect(addTodo(casey, form({ title: "Sneaky to-do" }))).rejects.toThrow(DENIED);
      await expect(editTodo(casey, id, form({ title: "Sneaky to-do" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setTodoStatus(casey, id, "in_progress")).rejects.toThrow(DENIED);
      await expect(tickTodo(casey, id, true)).rejects.toThrow(DENIED);
      await expect(removeTodo(casey, id)).rejects.toThrow(DENIED);
      await removeTodo(kale, id);
      await expect(restoreTodo(casey, id)).rejects.toThrow(DENIED);
    } finally {
      await changeUserRole(kale, casey.id, "owner");
    }
    expect(await view(id)).toMatchObject({ title: "Last word", status: "open", removedByName: "Kale" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.userId])).toEqual([
      ["todo.added", kale.id],
      ["todo.removed", kale.id],
    ]);
  });
});

describe("what a list says about a to-do's due date", () => {
  it("says overdue in words, today as today, another day as its date, and nothing for no date", () => {
    const today = "2026-11-30";
    expect(todoDueWords({ dueDate: null, overdue: false }, today)).toBeNull();
    expect(todoDueWords({ dueDate: "2026-11-30", overdue: false }, today)).toBe("Due today");
    expect(todoDueWords({ dueDate: "2026-12-03", overdue: false }, today)).toBe("Due Dec 3");
    expect(todoDueWords({ dueDate: "2027-01-04", overdue: false }, today)).toBe("Due Jan 4, 2027");
    // A to-do that is done keeps its date and is never called overdue.
    expect(todoDueWords({ dueDate: "2026-11-03", overdue: false }, today)).toBe("Due Nov 3");
    expect(todoDueWords({ dueDate: "2026-11-03", overdue: true }, today)).toBe(overdueWords("2026-11-03", today));
    expect(todoDueWords({ dueDate: "2026-11-03", overdue: true }, today)).toBe("Overdue, was due Nov 3");
  });
});

describe("a to-do made from a note", () => {
  let noteId: string;
  let logDate: string;

  it("starts with the note as its source, the note's business, and its section when it is filed under exactly one", async () => {
    const note = await addNote(kale, { body: doc("The electrician still has not called back about the panel") });
    noteId = note.id;
    logDate = note.logDate;
    const tree = await asSystem((db) => loadTree(db));
    // Not sorted yet: no business, no section.
    expect(await asSystem((db) => todoStartFromNote(db, noteId))).toEqual({
      sourceNote: { id: noteId, logDate, label: sourceNoteLabel({ authorName: "Kale", logDate, removed: false }), removed: false },
      businessTag: null,
      section: null,
    });
    expect(sourceNoteLabel({ authorName: "Kale", logDate: "2026-11-10", removed: false })).toBe("Note by Kale, Nov 10, 2026");
    expect(sourceNoteLabel({ authorName: "Kale", logDate: "2026-11-10", removed: true })).toBe("Note by Kale, Nov 10, 2026 (removed)");
    await sortNote(kale, noteId, tree, { sectionIds: [construction], businessTag: "garden_center", sorted: true });
    expect(await asSystem((db) => todoStartFromNote(db, noteId))).toMatchObject({ businessTag: "garden_center", section: { id: construction, label: "5.1 Construction" } });
    // Filed under two sections: the app does not guess which.
    await sortNote(kale, noteId, tree, { sectionIds: [construction, signage], businessTag: "garden_center", sorted: true });
    expect(await asSystem((db) => todoStartFromNote(db, noteId))).toMatchObject({ businessTag: "garden_center", section: null });
    // One of the two has been archived since: the one still in use is the starting value.
    await archiveSection(kale, signage);
    try {
      expect((await asSystem((db) => todoStartFromNote(db, noteId)))!.section).toEqual({ id: construction, label: "5.1 Construction" });
    } finally {
      await restoreSection(kale, signage);
    }
    // An Advisor's page can read it too (though only an Owner is shown the form).
    expect(await asUser(karen.id, (tx) => todoStartFromNote(tx, noteId))).toMatchObject({ sourceNote: { id: noteId } });
    expect(todoFromNotePath(noteId)).toBe(`/todo/new?note=${noteId}`);
    expect(notePath({ id: noteId, logDate })).toBe(`/daily-log/${logDate}#note-${noteId}`);
  });

  it("keeps the note as where it came from, and the note lists it wherever the note shows", async () => {
    const first = await addTodo(casey, form({ title: "Call the electrician again", businessTag: "garden_center", sectionId: construction, sourceNoteId: noteId, now: at(10) }));
    expect((await view(first.id)).sourceNote).toEqual({ id: noteId, logDate, label: sourceNoteLabel({ authorName: "Kale", logDate, removed: false }), removed: false });
    expect((await logOf(first.id))[0]).toMatchObject({ summary: 'Added the to-do "Call the electrician again" from a note', userId: casey.id });
    expect((await logOf(first.id))[0].data).toMatchObject({ sourceNoteId: noteId });
    const second = await addTodo(kale, form({ title: "Get a second electrician's number", sourceNoteId: noteId, status: "in_progress", now: at(11) }));
    expect((await logOf(second.id))[0].summary).toBe('Added the to-do "Get a second electrician\'s number" from a note, already In progress');
    const other = await addNote(casey, { body: doc("A note nothing was made from") });
    const lines = await asSystem((db) => todosForNotes(db, [noteId, other.id, "not-an-id"]));
    // Oldest first, each with its status in small words.
    expect(lines.get(noteId)).toEqual([
      { id: first.id, title: "Call the electrician again", status: "open", statusWords: "open", byAi: false },
      { id: second.id, title: "Get a second electrician's number", status: "in_progress", statusWords: "in progress", byAi: false },
    ]);
    expect(lines.has(other.id)).toBe(false);
    expect(await asSystem((db) => todosForNotes(db, []))).toEqual(new Map());
    // A to-do that is done stays listed, as done; one that was removed is not listed.
    await tickTodo(kale, first.id, true);
    await removeTodo(kale, second.id);
    expect((await asSystem((db) => todosForNotes(db, [noteId]))).get(noteId)).toEqual([{ id: first.id, title: "Call the electrician again", status: "done", statusWords: "done", byAi: false }]);
    await restoreTodo(kale, second.id);
    await tickTodo(kale, first.id, false);
    // An Advisor sees the same lines.
    expect((await asUser(karen.id, (tx) => todosForNotes(tx, [noteId]))).get(noteId)).toHaveLength(2);
  });

  it("a note that was removed, or is not there, cannot be a to-do's source; a to-do made earlier keeps the link and says so", async () => {
    expect(SOURCE_NOTE_GONE).toBe(
      "The note this to-do was being made from can no longer be found (it may have been removed), so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await expect(addTodo(kale, form({ title: "From nowhere", sourceNoteId: NO_SUCH_ID }))).rejects.toThrow(SOURCE_NOTE_GONE);
    await expect(addTodo(kale, form({ title: "From nowhere", sourceNoteId: "not-an-id" }))).rejects.toThrow(SOURCE_NOTE_GONE);
    await expect(addTodo(kale, form({ title: "From nowhere", sourceNoteId: 12 }))).rejects.toThrow(SOURCE_NOTE_GONE);
    const id = (await asSystem((db) => db.select().from(todos).where(eq(todos.title, "Call the electrician again"))))[0].id;
    await removeNote(kale, noteId);
    try {
      await expect(addTodo(kale, form({ title: "From nowhere", sourceNoteId: noteId }))).rejects.toThrow(SOURCE_NOTE_GONE);
      expect(await asSystem((db) => todoStartFromNote(db, noteId))).toBeNull();
      expect((await view(id)).sourceNote).toEqual({ id: noteId, logDate, label: sourceNoteLabel({ authorName: "Kale", logDate, removed: true }), removed: true });
      // Saving the to-do's own form still works: the note is not a box of the form.
      await tick();
      expect(await editTodo(kale, id, form({ title: "Call the electrician again", businessTag: "garden_center", sectionId: construction, dueDate: "2026-12-02" }), await seenOf(id))).toEqual({ changed: true });
      expect((await row(id)).sourceNoteId).toBe(noteId);
    } finally {
      await restoreNote(kale, noteId);
    }
    expect((await view(id)).sourceNote).toMatchObject({ removed: false });
    expect(await asSystem((db) => db.select().from(todos).where(eq(todos.title, "From nowhere")))).toEqual([]);
    // (What the address of the page holds can be anything: a list that holds the real id is no id.)
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, null, undefined, [noteId], { id: noteId }]) expect(await asSystem((db) => todoStartFromNote(db, bad))).toBeNull();
  });
});

describe("the list of to-dos", () => {
  // Not removed so far, in the order they were added:
  //   Call the electrician (no date), Order the open sign (Dec 4), Renew the seed license (Nov 20),
  //   Water the seedlings (Nov 30), Hang the road sign (Dec 10, High, Casey, 5.2 Signage),
  //   Paint the office (no date, Low, In progress), Pick the paint (Nov 1, Done),
  //   Call the electrician again (Dec 2, 5.1 Construction), Get a second electrician's number (no date, In progress).

  it("shows what is not done, by due date, those with no date last", async () => {
    expect(await shown()).toEqual([
      "Renew the seed license",
      "Water the seedlings",
      "Call the electrician again",
      "Order the open sign",
      "Hang the road sign",
      // No due date: in the order of their priority, then as they were added.
      "Call the electrician",
      "Get a second electrician's number",
      "Paint the office",
    ]);
    expect((await asSystem((db) => listTodos(db, TODAY))).more).toBe(false);
    expect(await shown({ order: "due", show: "not_done" })).toEqual(await shown());
    expect(await shown({ order: null, show: null })).toEqual(await shown());
  });

  it("to-dos due on the same day stand High, Normal, Low, then in the order they were added", async () => {
    const low = await addTodo(kale, form({ title: "Same day, low", dueDate: "2026-12-04", priority: "low", now: at(20) }));
    const high = await addTodo(kale, form({ title: "Same day, high", dueDate: "2026-12-04", priority: "high", now: at(21) }));
    const normal = await addTodo(kale, form({ title: "Same day, normal", dueDate: "2026-12-04", now: at(22) }));
    // (Several more of Normal priority, so that "in the order they were added" cannot come out right by chance.)
    const more = [];
    for (const n of [1, 2, 3, 4]) more.push(await addTodo(kale, form({ title: `Same day, normal, later ${n}`, dueDate: "2026-12-04", now: at(22 + n) })));
    const list = await shown();
    expect(list.slice(list.indexOf("Same day, high"), list.indexOf("Same day, high") + 8)).toEqual([
      "Same day, high",
      "Order the open sign",
      "Same day, normal",
      "Same day, normal, later 1",
      "Same day, normal, later 2",
      "Same day, normal, later 3",
      "Same day, normal, later 4",
      "Same day, low",
    ]);
    for (const { id } of [low, high, normal, ...more]) await removeTodo(kale, id);
  });

  it("can show one status, or all of them", async () => {
    expect(await shown({ show: "open" })).toEqual([
      "Renew the seed license",
      "Water the seedlings",
      "Call the electrician again",
      "Order the open sign",
      "Hang the road sign",
      "Call the electrician",
    ]);
    expect(await shown({ show: "in_progress" })).toEqual(["Get a second electrician's number", "Paint the office"]);
    expect(await shown({ show: "done" })).toEqual(["Pick the paint"]);
    expect(await shown({ show: "all" })).toEqual([
      "Pick the paint",
      "Renew the seed license",
      "Water the seedlings",
      "Call the electrician again",
      "Order the open sign",
      "Hang the road sign",
      "Call the electrician",
      "Get a second electrician's number",
      "Paint the office",
    ]);
    expect(TODO_SHOWS.map((show) => TODO_SHOW_LABELS[show])).toEqual(["Not done", "Open", "In progress", "Done", "All"]);
    expect(TODO_ORDERS.map((order) => TODO_ORDER_LABELS[order])).toEqual(["Due date", "Assigned to", "Section"]);
    // What the address holds is read with these.
    expect([isTodoShow("done"), isTodoShow("finished"), isTodoShow(undefined), isTodoOrder("section"), isTodoOrder("priority"), isTodoOrder(["due"])]).toEqual([true, false, false, true, false, false]);
  });

  it("ordered by the person assigned: people A to Z, then Unassigned, each by due date", async () => {
    const mine = await addTodo(kale, form({ title: "Kale's own", assignedTo: kale.id, dueDate: "2026-12-20", now: at(23) }));
    const hers = await addTodo(kale, form({ title: "Casey's early one", assignedTo: casey.id, dueDate: "2026-12-01", now: at(24) }));
    const list = await asSystem((db) => listTodos(db, TODAY, { order: "assigned" }));
    expect(list.rows.map((todo) => [todo.assignedTo?.name ?? "Unassigned", todo.title])).toEqual([
      ["Casey", "Casey's early one"],
      ["Casey", "Hang the road sign"],
      ["Kale", "Kale's own"],
      ["Unassigned", "Renew the seed license"],
      ["Unassigned", "Water the seedlings"],
      ["Unassigned", "Call the electrician again"],
      ["Unassigned", "Order the open sign"],
      ["Unassigned", "Call the electrician"],
      ["Unassigned", "Get a second electrician's number"],
      ["Unassigned", "Paint the office"],
    ]);
    await removeTodo(kale, mine.id);
    await removeTodo(kale, hers.id);
  });

  it("ordered by section: in the order of the manual, then archived sections, then to-dos with no section", async () => {
    const early = await addTodo(kale, form({ title: "Wage sheet", sectionId: wages, dueDate: "2027-01-05", now: at(25) }));
    const list = async () => (await asSystem((db) => listTodos(db, TODAY, { order: "section" }))).rows.map((todo) => [todo.section?.label ?? "No section", todo.title]);
    // (A section that was archived and restored by a test further up came back last in its group.)
    expect([await numbered(wages), await numbered(construction), await numbered(signage)]).toEqual(["2.5 Wages", "5.1 Construction", "5.3 Signage"]);
    expect((await list()).slice(0, 4)).toEqual([
      ["2.5 Wages", "Wage sheet"],
      ["5.1 Construction", "Call the electrician again"],
      ["5.3 Signage", "Hang the road sign"],
      ["No section", "Renew the seed license"],
    ]);
    // A section that is no longer in use comes after the manual, before "no section", and is named so.
    await archiveSection(kale, wages);
    try {
      expect((await list()).slice(0, 4)).toEqual([
        ["5.1 Construction", "Call the electrician again"],
        ["5.3 Signage", "Hang the road sign"],
        ["Wages (archived)", "Wage sheet"],
        ["No section", "Renew the seed license"],
      ]);
    } finally {
      await restoreSection(kale, wages);
    }
    await removeTodo(kale, early.id);
  });

  it("stops at a number of rows and says there are more; an Advisor reads everything", async () => {
    const first = await asSystem((db) => listTodos(db, TODAY, {}, 2));
    expect(first.rows.map((todo) => todo.title)).toEqual(["Renew the seed license", "Water the seedlings"]);
    expect(first.more).toBe(true);
    expect((await asSystem((db) => listTodos(db, TODAY, {}, 8))).more).toBe(false);
    expect((await asSystem((db) => listTodos(db, TODAY, { show: "in_progress" }, 1))).more).toBe(true);
    const seen = await asUser(karen.id, (tx) => listTodos(tx, TODAY, { show: "all" }));
    expect(seen.rows).toHaveLength(9);
    expect(seen.rows.find((todo) => todo.title === "Hang the road sign")).toMatchObject({ assignedTo: { name: "Casey" }, description: doc("  Two people.  Bring the tall ladder. ") });
  });

  it("what is overdue depends on the day it is read", async () => {
    const lateOn = async (today: string) => (await asSystem((db) => listTodos(db, today))).rows.filter((todo) => todo.overdue).map((todo) => todo.title);
    expect(await lateOn(TODAY)).toEqual(["Renew the seed license"]);
    expect(await lateOn("2026-11-20")).toEqual([]);
    expect(await lateOn("2026-12-03")).toEqual(["Renew the seed license", "Water the seedlings", "Call the electrician again"]);
  });

  it("the to-dos for Today are those not done and due today or earlier, the longest overdue first", async () => {
    const due = await asSystem((db) => listTodosDue(db, TODAY));
    expect(due.rows.map((todo) => [todo.title, todo.overdue])).toEqual([
      ["Renew the seed license", true],
      ["Water the seedlings", false],
    ]);
    expect(due.more).toBe(false);
    expect((await asSystem((db) => listTodosDue(db, "2026-12-04"))).rows.map((todo) => todo.title)).toEqual([
      "Renew the seed license",
      "Water the seedlings",
      "Call the electrician again",
      "Order the open sign",
    ]);
    expect(await asSystem((db) => listTodosDue(db, "2026-12-04", 3))).toMatchObject({ more: true, rows: { length: 3 } });
    // A day before anything is due: nothing, and a to-do with no date is never among them.
    expect((await asSystem((db) => listTodosDue(db, "2026-11-01"))).rows).toEqual([]);
  });

  it("a section's to-dos that are not done can be read on their own", async () => {
    const also = await addTodo(kale, form({ title: "Order sign brackets", sectionId: signage, now: at(26) }));
    const finished = await addTodo(kale, form({ title: "Measure the sign post", sectionId: signage, status: "done", now: at(27) }));
    expect((await asSystem((db) => listTodosOfSection(db, signage, TODAY))).rows.map((todo) => todo.title)).toEqual(["Hang the road sign", "Order sign brackets"]);
    expect(await asSystem((db) => listTodosOfSection(db, signage, TODAY, 1))).toMatchObject({ more: true, rows: [{ title: "Hang the road sign" }] });
    expect(await asSystem((db) => listTodosOfSection(db, wages, TODAY))).toEqual({ rows: [], more: false });
    expect(await asSystem((db) => listTodosOfSection(db, "not-an-id", TODAY))).toEqual({ rows: [], more: false });
    await removeTodo(kale, also.id);
    await removeTodo(kale, finished.id);
    expect((await asSystem((db) => listTodosOfSection(db, signage, TODAY))).rows.map((todo) => todo.title)).toEqual(["Hang the road sign"]);
  });
});

describe("ticking a to-do", () => {
  const idOf = async (title: string) => (await asSystem((db) => db.select().from(todos).where(eq(todos.title, title))))[0].id;

  it("a tick sets Done and an untick sets Open, each with who and when and a line in the activity log", async () => {
    const id = await idOf("Water the seedlings");
    const before = await row(id);
    await tickTodo(kale, id, true);
    const after = await row(id);
    expect(after).toMatchObject({ status: "done", statusBy: kale.id, updatedBy: kale.id, createdBy: casey.id });
    expect(after.statusAt!.getTime()).toBeGreaterThan(before.statusAt!.getTime());
    expect(Math.abs(after.statusAt!.getTime() - Date.now())).toBeLessThan(60_000);
    const now = await view(id);
    expect(now).toMatchObject({ status: "done", statusByName: "Kale", overdue: false });
    expect(statusSetLine(now, now.history)).toMatch(/^Status set by Kale, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/);
    // Done is not removed: it leaves "Not done" and stands under "Done".
    expect(await shown()).not.toContain("Water the seedlings");
    expect(await shown({ show: "done" })).toContain("Water the seedlings");
    await tickTodo(casey, id, false);
    expect(await view(id)).toMatchObject({ status: "open", statusByName: "Casey" });
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["todo.added", 'Added the to-do "Water the seedlings"', casey.id],
      ["todo.status_set", 'Marked the to-do "Water the seedlings" done', kale.id],
      ["todo.status_set", 'Set the to-do "Water the seedlings" to Open', casey.id],
    ]);
    expect((await logOf(id)).slice(1).map((entry) => entry.data)).toEqual([
      { from: "open", to: "done" },
      { from: "done", to: "open" },
    ]);
  });

  it("a tick on what is already done, and an untick on what is not done, change nothing", async () => {
    const id = await idOf("Paint the office");
    const before = await row(id);
    // In progress is not done: an untick from a page that still showed it ticked leaves it In progress.
    await tickTodo(kale, id, false);
    expect(await row(id)).toEqual(before);
    await tickTodo(kale, id, true);
    const done = await row(id);
    await tickTodo(casey, id, true);
    expect(await row(id)).toEqual(done);
    expect((await logOf(id)).map((entry) => entry.summary)).toEqual(['Added the to-do "Paint the office", already In progress', 'Marked the to-do "Paint the office" done']);
    await setTodoStatus(kale, id, "in_progress");
  });

  it("is refused for anything but a tick or an untick, a to-do that is not there or was removed, and anyone but an Owner", async () => {
    const id = await idOf("Order the open sign");
    for (const bad of ["true", 1, null, undefined, "done"]) await expect(tickTodo(kale, id, bad)).rejects.toThrow(TICK_UNREADABLE);
    await expect(tickTodo(kale, NO_SUCH_ID, true)).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
    await expect(tickTodo(kale, "not-an-id", true)).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
    await expect(tickTodo(karen, id, true)).rejects.toThrow(DENIED);
    await removeTodo(kale, id);
    await expect(tickTodo(kale, id, true)).rejects.toThrow("That to-do was removed. Restore it first.");
    await restoreTodo(kale, id);
    expect((await view(id)).status).toBe("open");
  });
});

describe("setting the status of a to-do", () => {
  const idOf = async (title: string) => (await asSystem((db) => db.select().from(todos).where(eq(todos.title, title))))[0].id;

  it("In progress is chosen on the to-do itself; every change has its own line, and a press that changes nothing is quietly accepted", async () => {
    const id = await idOf("Order the open sign");
    const lines = (await logOf(id)).length;
    await setTodoStatus(casey, id, "in_progress");
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey" });
    const before = await row(id);
    await setTodoStatus(kale, id, "in_progress");
    expect(await row(id)).toEqual(before);
    await setTodoStatus(kale, id, "done");
    await setTodoStatus(kale, id, "open");
    expect((await logOf(id)).slice(lines).map((entry) => [entry.summary, entry.data])).toEqual([
      ['Set the to-do "Order the open sign" to In progress', { from: "open", to: "in_progress" }],
      ['Marked the to-do "Order the open sign" done', { from: "in_progress", to: "done" }],
      ['Set the to-do "Order the open sign" to Open', { from: "done", to: "open" }],
    ]);
  });

  it("is refused for a status that does not exist, a record that is not there or was removed, and anyone but an Owner", async () => {
    const id = await idOf("Order the open sign");
    await expect(setTodoStatus(kale, id, "waiting")).rejects.toThrow("Choose Open, In progress or Done.");
    await expect(setTodoStatus(kale, id, null)).rejects.toThrow("Choose Open, In progress or Done.");
    await expect(setTodoStatus(kale, NO_SUCH_ID, "done")).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
    await expect(setTodoStatus(kale, "not-an-id", "done")).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
    await expect(setTodoStatus(karen, id, "done")).rejects.toThrow(DENIED);
    await removeTodo(kale, id);
    await expect(setTodoStatus(kale, id, "done")).rejects.toThrow("That to-do was removed. Restore it first.");
    await restoreTodo(kale, id);
    expect((await view(id)).status).toBe("open");
  });
});

describe("changing a to-do", () => {
  let id: string;
  const current = (fields: Partial<TodoInput> = {}) =>
    form({
      title: "Hang the road sign",
      description: doc("  Two people.  Bring the tall ladder. "),
      assignedTo: casey.id,
      dueDate: "2026-12-10",
      status: "open",
      priority: "high",
      businessTag: "both",
      sectionId: signage,
      ...fields,
    });

  beforeAll(async () => {
    id = (await asSystem((db) => db.select().from(todos).where(eq(todos.title, "Hang the road sign"))))[0].id;
  });

  it("saves what changed and says which fields in the activity log", async () => {
    expect(await editTodo(casey, id, current({ dueDate: "2026-12-12", priority: "normal" }), await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-12", priority: "normal", status: "open", statusByName: "Kale" });
    expect(await row(id)).toMatchObject({ createdBy: kale.id, updatedBy: casey.id, statusBy: kale.id });
    const last = (await logOf(id)).at(-1)!;
    expect(last).toMatchObject({ action: "todo.changed", userId: casey.id });
    expect(last.summary).toBe('Changed the to-do "Hang the road sign": due date, priority');
    expect(last.data).toEqual({ changes: { dueDate: { from: "2026-12-10", to: "2026-12-12" }, priority: { from: "high", to: "normal" } } });
  });

  it("every field can change, and each is named in the words of the form", async () => {
    await tick();
    await editTodo(
      kale,
      id,
      current({ title: "Hang the road sign and light it", description: doc("Three people."), assignedTo: kale.id, dueDate: "", priority: "low", businessTag: "garden_center", sectionId: construction }),
      await seenOf(id),
    );
    expect(await view(id)).toMatchObject({
      title: "Hang the road sign and light it",
      description: doc("Three people."),
      assignedTo: { id: kale.id, name: "Kale" },
      dueDate: null,
      priority: "low",
      businessTag: "garden_center",
      section: { id: construction, label: "5.1 Construction", archived: false },
    });
    expect((await row(id)).descriptionText).toBe("Three people.");
    const last = (await logOf(id)).at(-1)!;
    expect(last.summary).toBe('Changed the to-do "Hang the road sign and light it": title, description, assigned to, due date, priority, business, linked section');
    expect(last.data).toEqual({
      changes: {
        title: { from: "Hang the road sign", to: "Hang the road sign and light it" },
        description: { changed: true },
        assignedTo: { from: casey.id, to: kale.id },
        dueDate: { from: "2026-12-12", to: null },
        priority: { from: "normal", to: "low" },
        businessTag: { from: "both", to: "garden_center" },
        sectionId: { from: signage, to: construction },
      },
    });
    // The words of the description never go into the log.
    expect(JSON.stringify(await logOf(id))).not.toContain("Three people");
    // Everything can be taken off again, and put back.
    await tick();
    await editTodo(kale, id, current({ description: null, assignedTo: "", dueDate: "", businessTag: "", sectionId: "" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ title: "Hang the road sign", description: null, assignedTo: null, dueDate: null, businessTag: null, section: null, priority: "high" });
    expect(await row(id)).toMatchObject({ description: null, descriptionText: "" });
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
    expect(await view(id)).toMatchObject({ assignedTo: { id: casey.id }, dueDate: "2026-12-10", section: { id: signage }, businessTag: "both" });
  });

  it("a change of status from the form gets a line of its own, and the database stamps who set it", async () => {
    await tick();
    const lines = (await logOf(id)).length;
    await editTodo(casey, id, current({ status: "in_progress", dueDate: "2026-12-11" }), await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey", dueDate: "2026-12-11" });
    expect((await logOf(id)).slice(lines).map((entry) => [entry.action, entry.summary])).toEqual([
      ["todo.changed", 'Changed the to-do "Hang the road sign": due date'],
      ["todo.status_set", 'Set the to-do "Hang the road sign" to In progress'],
    ]);
    // Only the status: one line, the status line.
    await tick();
    await editTodo(kale, id, current({ status: "done", dueDate: "2026-12-11" }), await seenOf(id));
    expect((await logOf(id)).slice(lines + 2).map((entry) => [entry.summary, entry.data])).toEqual([['Marked the to-do "Hang the road sign" done', { from: "in_progress", to: "done" }]]);
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "open", statusByName: "Kale", dueDate: "2026-12-10" });
  });

  it("saving exactly what is stored changes nothing; a form that leaves the status, the priority or the description out leaves them alone", async () => {
    const before = await row(id);
    expect(await editTodo(kale, id, current(), await seenOf(id))).toEqual({ changed: false });
    // A title typed with other spacing is the same title.
    expect(await editTodo(kale, id, current({ title: "  Hang  the road sign " }), await seenOf(id))).toEqual({ changed: false });
    // A second press that arrives after the first went through.
    expect(await editTodo(kale, id, current(), before.createdAt.toISOString())).toEqual({ changed: false });
    const bare = { ...current() };
    delete bare.status;
    delete bare.priority;
    delete (bare as { description?: unknown }).description;
    expect(await editTodo(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    expect(await row(id)).toEqual(before);
    // Left out means "as it is", whatever it is: not "back to Open" or "back to Normal".
    await setTodoStatus(casey, id, "in_progress");
    expect(await editTodo(kale, id, bare, await seenOf(id))).toEqual({ changed: false });
    await tick();
    expect(await editTodo(kale, id, { ...bare, dueDate: "2026-12-15" }, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ status: "in_progress", statusByName: "Casey", priority: "high", dueDate: "2026-12-15", description: doc("  Two people.  Bring the tall ladder. ") });
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
    expect(await view(id)).toMatchObject({ status: "open", dueDate: "2026-12-10" });
  });

  it("is refused when someone else changed it while the form was open (a tick counts), then goes through", async () => {
    const kaleSaw = await seenOf(id);
    await tick();
    await tickTodo(casey, id, true);
    const kaleForm = current({ dueDate: "2026-12-18" });
    await expect(editTodo(kale, id, kaleForm, kaleSaw)).rejects.toThrow(
      "Casey changed this to-do while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    );
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-10", status: "done" });
    // Kale's own change from another window is told as such.
    await tick();
    await setTodoStatus(kale, id, "in_progress");
    await expect(editTodo(kale, id, kaleForm, kaleSaw)).rejects.toThrow("You changed this to-do somewhere else while you had it open here.");
    // With the time of the page as drawn again, the same form replaces the changes.
    await tick();
    expect(await editTodo(kale, id, kaleForm, await seenOf(id))).toEqual({ changed: true });
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-18", status: "open", statusByName: "Kale" });
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
  });

  it("a person who has not changed is kept, also after they stopped being offered; only a new pick has to be on offer", async () => {
    const helper = await insertUser("Hal", "hal@example.com", "owner");
    await tick();
    await editTodo(kale, id, current({ assignedTo: helper.id }), await seenOf(id));
    expect((await view(id)).assignedTo).toEqual({ id: helper.id, name: "Hal" });
    // Hal becomes an Advisor: he keeps what was assigned to him.
    await changeUserRole(kale, helper.id, "advisor");
    expect((await view(id)).assignedTo).toEqual({ id: helper.id, name: "Hal" });
    await tick();
    expect(await editTodo(kale, id, current({ assignedTo: helper.id, dueDate: "2026-12-11" }), await seenOf(id))).toEqual({ changed: true });
    expect((await row(id)).assignedTo).toBe(helper.id);
    expect((await logOf(id)).at(-1)!.summary).toBe('Changed the to-do "Hang the road sign": due date');
    // Hal is removed altogether: still kept, and still named.
    await removeUser(kale, helper.id);
    await tick();
    expect(await editTodo(kale, id, current({ assignedTo: helper.id, dueDate: "2026-12-12" }), await seenOf(id))).toEqual({ changed: true });
    expect((await view(id)).assignedTo).toEqual({ id: helper.id, name: "Hal" });
    // Giving it to someone else who is not offered is refused, and nothing is saved.
    await expect(editTodo(kale, id, current({ assignedTo: karen.id, dueDate: "2026-12-13" }), await seenOf(id))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    await expect(editTodo(kale, id, current({ assignedTo: NO_SUCH_ID, dueDate: "2026-12-13" }), await seenOf(id))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    expect(await view(id)).toMatchObject({ dueDate: "2026-12-12", assignedTo: { id: helper.id } });
    // Once taken off him, he cannot be picked again.
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
    await expect(editTodo(kale, id, current({ assignedTo: helper.id }), await seenOf(id))).rejects.toThrow(ASSIGNEE_NOT_ON_OFFER);
    expect((await view(id)).assignedTo).toEqual({ id: casey.id, name: "Casey" });
  });

  it("a section that has not changed is kept, also after it was archived; only a new pick has to be among the sections in use", async () => {
    await archiveSection(casey, signage);
    await archiveSection(casey, construction);
    try {
      // The to-do keeps the link and names the section with "(archived)".
      expect((await view(id)).section).toEqual({ id: signage, label: "Signage (archived)", archived: true });
      await tick();
      expect(await editTodo(kale, id, current({ dueDate: "2026-12-11" }), await seenOf(id))).toEqual({ changed: true });
      expect((await row(id)).sectionId).toBe(signage);
      // Moving it to another archived section is refused, and nothing is saved.
      await expect(editTodo(kale, id, current({ dueDate: "2026-12-14", sectionId: construction }), await seenOf(id))).rejects.toThrow(NOT_ON_OFFER);
      expect(await view(id)).toMatchObject({ dueDate: "2026-12-11", section: { id: signage } });
    } finally {
      await restoreSection(casey, signage);
      await restoreSection(casey, construction);
    }
    expect((await view(id)).section).toMatchObject({ id: signage, archived: false });
    await tick();
    await editTodo(kale, id, current(), await seenOf(id));
  });

  it("is refused in its own sentence when it was removed meanwhile, cannot be found, or the form cannot be read", async () => {
    const saw = await seenOf(id);
    await tick();
    await removeTodo(casey, id);
    await expect(editTodo(kale, id, current({ title: "Sign" }), saw)).rejects.toThrow(
      "Casey removed this to-do while you had it open, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.",
    );
    await restoreTodo(casey, id);
    const GONE = "That to-do could not be found, so nothing was saved. What you typed is still on this page: copy it if you want to keep it.";
    await expect(editTodo(kale, NO_SUCH_ID, current(), saw)).rejects.toThrow(GONE);
    await expect(editTodo(kale, "not-an-id", current(), saw)).rejects.toThrow(GONE);
    await expect(editTodo(kale, id, current({ title: "Sign" }), "yesterday")).rejects.toThrow(FORM_UNREADABLE);
    await expect(editTodo(kale, id, current({ title: "" }), await seenOf(id))).rejects.toThrow('Fill in "Title" before saving.');
    await expect(editTodo(kale, id, current({ priority: "urgent" }), await seenOf(id))).rejects.toThrow("Choose a priority: High, Normal or Low.");
    await expect(editTodo(karen, id, current(), await seenOf(id))).rejects.toThrow(DENIED);
    expect((await view(id)).title).toBe("Hang the road sign");
  });
});

describe("a change to a to-do that the database does not make", () => {
  it("is never recorded as made: not saved, not logged, and the person is told", async () => {
    const { id } = await addTodo(kale, form({ title: "Not changed by the database", now: at(40) }));
    const removed = await addTodo(kale, form({ title: "Stays removed", now: at(41) }));
    await removeTodo(kale, removed.id);
    // A stand-in for the database leaving a row as it is without saying so (as it does for someone
    // whose permission went a moment ago): every change to a to-do is quietly skipped.
    await asSystem((db) => db.execute(sql`create function skip_for_this_test() returns trigger language plpgsql as $$ begin return null; end $$`));
    await asSystem((db) => db.execute(sql`create trigger skip_for_this_test before update on todos for each row execute function skip_for_this_test()`));
    try {
      await expect(editTodo(kale, id, form({ title: "Changed after all" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(editTodo(kale, id, form({ title: "Not changed by the database", status: "done" }), await seenOf(id))).rejects.toThrow(DENIED);
      await expect(setTodoStatus(kale, id, "in_progress")).rejects.toThrow(DENIED);
      await expect(tickTodo(kale, id, true)).rejects.toThrow(DENIED);
      await expect(removeTodo(kale, id)).rejects.toThrow(DENIED);
      await expect(restoreTodo(kale, removed.id)).rejects.toThrow(DENIED);
    } finally {
      await asSystem((db) => db.execute(sql`drop trigger skip_for_this_test on todos`));
      await asSystem((db) => db.execute(sql`drop function skip_for_this_test()`));
    }
    expect(await view(id)).toMatchObject({ title: "Not changed by the database", status: "open", removedAt: null });
    expect((await logOf(id)).map((entry) => entry.action)).toEqual(["todo.added"]);
    expect((await logOf(removed.id)).map((entry) => entry.action)).toEqual(["todo.added", "todo.removed"]);
    // With the stand-in gone, the same changes go through.
    expect(await editTodo(kale, id, form({ title: "Changed after all" }), await seenOf(id))).toEqual({ changed: true });
    await removeTodo(kale, id);
  });
});

describe("removing a to-do", () => {
  it("hides it from every list without deleting anything, and restoring brings it back", async () => {
    const note = await addNote(kale, { body: doc("Gift cards") });
    const { id } = await addTodo(kale, form({ title: "Print gift cards", dueDate: "2026-11-25", sectionId: signage, description: doc("500 to start."), sourceNoteId: note.id }));
    await removeTodo(casey, id);
    expect(await shown({ show: "all" })).not.toContain("Print gift cards");
    expect((await asSystem((db) => listTodosDue(db, TODAY))).rows.map((todo) => todo.title)).not.toContain("Print gift cards");
    expect((await asSystem((db) => listTodosOfSection(db, signage, TODAY))).rows.map((todo) => todo.title)).not.toContain("Print gift cards");
    expect((await asSystem((db) => todosForNotes(db, [note.id]))).has(note.id)).toBe(false);
    const removed = await row(id);
    expect(removed).toMatchObject({ title: "Print gift cards", removedBy: casey.id, updatedBy: casey.id, statusBy: kale.id });
    expect(Math.abs(removed.removedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await view(id)).toMatchObject({ title: "Print gift cards", removedByName: "Casey" });
    // The most recently removed comes first.
    const fold = await asSystem((db) => listRemovedTodos(db, TODAY));
    expect(fold.map((todo) => todo.title).slice(0, 3)).toEqual(["Print gift cards", "Changed after all", "Stays removed"]);
    expect((await asSystem((db) => listRemovedTodos(db, TODAY, 2))).map((todo) => todo.title)).toEqual(["Print gift cards", "Changed after all"]);
    await removeTodo(kale, id);
    expect((await row(id)).removedBy).toBe(casey.id);

    await restoreTodo(kale, id);
    await restoreTodo(kale, id);
    expect(await view(id)).toMatchObject({ title: "Print gift cards", dueDate: "2026-11-25", overdue: true, description: doc("500 to start."), removedAt: null, removedByName: null, status: "open" });
    expect(await shown()).toContain("Print gift cards");
    expect((await asSystem((db) => listRemovedTodos(db, TODAY))).map((todo) => todo.title)).not.toContain("Print gift cards");
    expect((await logOf(id)).map((entry) => [entry.action, entry.summary, entry.userId])).toEqual([
      ["todo.added", 'Added the to-do "Print gift cards" from a note', kale.id],
      ["todo.removed", 'Removed the to-do "Print gift cards"', casey.id],
      ["todo.restored", 'Restored the to-do "Print gift cards"', kale.id],
    ]);
    expect(todoPath(id)).toBe(`/todo/${id}`);
  });

  it("is for Owners only, and a record that is not there cannot be removed, restored or read", async () => {
    const id = (await asSystem((db) => db.select().from(todos).where(eq(todos.title, "Print gift cards"))))[0].id;
    await expect(removeTodo(karen, id)).rejects.toThrow(DENIED);
    await expect(restoreTodo(karen, id)).rejects.toThrow(DENIED);
    expect((await view(id)).removedAt).toBeNull();
    for (const bad of [NO_SUCH_ID, "not-an-id"]) {
      await expect(removeTodo(kale, bad)).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
      await expect(restoreTodo(kale, bad)).rejects.toThrow("That to-do could not be found. Reload the page and try again.");
      expect(await asSystem((db) => loadTodo(db, bad, TODAY))).toBeNull();
    }
  });
});
