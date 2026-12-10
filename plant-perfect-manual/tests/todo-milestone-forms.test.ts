import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { editMilestone, loadMilestone, tieValue } from "@/lib/milestones";
import { addNote, removeNote, restoreNote } from "@/lib/notes";
import { addOrder } from "@/lib/orders";
import type { Actor } from "@/lib/permissions";
import { addQuote, removeQuote, restoreQuote } from "@/lib/quotes";
import type { RichDoc } from "@/lib/richtext";
import { archiveSection, flattenTree, loadTree, restoreSection } from "@/lib/sections";
import { editTodo, loadTodo, tickTodo } from "@/lib/todos";
import { changeUserRole } from "@/lib/users";
import { addVendor } from "@/lib/vendors";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";

/**
 * The forms of a to-do (the quick-add line of the To-do page, the full
 * form, the form that makes a to-do from a note, the edit page) and of a
 * milestone (new and edit) hold typed fields in the open page. They make
 * the two promises every record form makes (tests/record-forms.test.ts):
 *
 *  - No refusal of such a form ever says "reload". Every refused press in
 *    this file is checked for the word (see `press`), and the last group
 *    presses the refusals the stories above it do not reach.
 *  - A refused press has the form's page drawn again in place, but never
 *    where the page would no longer show the form (the record, or the note
 *    a to-do is being made from, was removed meanwhile; the person may no
 *    longer manage records).
 *
 * The framework's "draw this page again" is stood in for by a counter
 * here, as are the signed-in person and the refresh after a successful
 * change. Everything else is the real thing, database included.
 */
const signedIn: { actor: Actor | null } = { actor: null };
const redraws = { count: 0 };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {},
  refresh: () => {
    redraws.count += 1;
  },
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { addTodoAction, editTodoAction, removeTodoAction, restoreTodoAction, setTodoStatusAction, tickTodoAction } = await import("@/app/(app)/todo/actions");
const { addMilestoneAction, editMilestoneAction, removeMilestoneAction, restoreMilestoneAction, setMilestoneStatusAction } = await import(
  "@/app/(app)/timeline/actions"
);

withTestDatabase();

const TODAY = "2026-11-30";
const doc = (text: string): RichDoc => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
/** What the full to-do form sends (new and edit). */
const todoForm = (fields: Record<string, unknown> = {}) => ({
  title: "Call the electrician",
  dueDate: "",
  description: null,
  assignedTo: "",
  status: "open",
  priority: "normal",
  businessTag: "",
  sectionId: "",
  ...fields,
});
/** What the milestone form sends (new and edit). */
const milestoneForm = (fields: Record<string, unknown> = {}) => ({
  name: "Sign installed",
  assignedTo: "",
  tiedTo: "",
  targetDate: "2027-02-01",
  status: "not_started",
  ...fields,
});
const todoSeen = async (id: string) => (await asSystem((db) => loadTodo(db, id, TODAY)))!.updatedAt.toISOString();
const milestoneSeen = async (id: string) => (await asSystem((db) => loadMilestone(db, id, TODAY)))!.updatedAt.toISOString();
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const idOf = (result: unknown) => (result as { data: { id: string } }).data.id;
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

/**
 * Run one press of a form's button; hand back the answer and whether the
 * page was drawn again. Whatever the press is refused with, it must not
 * ask for a reload.
 */
async function press<T extends { ok: boolean; error?: string }>(work: () => Promise<T>): Promise<{ result: T; redrawn: boolean }> {
  redraws.count = 0;
  const result = await work();
  if (!result.ok) expect(result.error).not.toMatch(/reload/i);
  return { result, redrawn: redraws.count > 0 };
}

const SIGNED_OUT =
  "You have been signed out, so this was not saved. To keep what you typed, leave this page open, sign in again in a new browser tab, then come back to this page and press the button again.";
const FORM_UNREADABLE = "That could not be read, so nothing was saved. What you typed is still on this page: press the button again.";
const STILL_HERE = "What you typed is still on this page: copy it if you want to keep it.";
const NO_PERMISSION = "You don't have permission to do that.";
const NOTE_GONE = `The note this to-do was being made from can no longer be found (it may have been removed), so nothing was saved. ${STILL_HERE}`;
const NOT_TIED = "Nothing (it has its own date and status)";

let kale: Actor;
let casey: Actor;
let karen: Actor;
let signage: string;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
  signage = flattenTree(await asSystem((db) => loadTree(db))).find((node) => node.title === "Signage")!.id;
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the to-do forms", () => {
  let id: string;

  it("the quick-add line sends a title and a due date, and gets the new to-do's id back", async () => {
    signedIn.actor = kale;
    const quick = await press(() => addTodoAction({ title: "  Order the   open sign ", dueDate: "2026-12-04" }));
    expect(quick.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(quick.redrawn).toBe(false);
    expect(await asSystem((db) => loadTodo(db, idOf(quick.result), TODAY))).toMatchObject({
      title: "Order the open sign",
      dueDate: "2026-12-04",
      status: "open",
      priority: "normal",
      assignedTo: null,
    });
    // The due date is optional.
    const bare = await press(() => addTodoAction({ title: "Call the electrician", dueDate: "" }));
    expect(bare.result).toMatchObject({ ok: true });
    id = idOf(bare.result);
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ title: "Call the electrician", dueDate: null });
  });

  it("the full form sends every box", async () => {
    signedIn.actor = casey;
    const added = await press(() =>
      addTodoAction(todoForm({ title: "Hang the banner", description: doc("Above the door"), assignedTo: kale.id, dueDate: "2026-12-01", status: "in_progress", priority: "high", businessTag: "both", sectionId: signage })),
    );
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(await asSystem((db) => loadTodo(db, idOf(added.result), TODAY))).toMatchObject({
      title: "Hang the banner",
      description: doc("Above the door"),
      assignedTo: { id: kale.id, name: "Kale" },
      status: "in_progress",
      priority: "high",
      businessTag: "both",
      section: { id: signage, archived: false },
    });
  });

  it("a refused Add says which box to fill in or choose again, and the page is drawn again with the form kept", async () => {
    signedIn.actor = kale;
    const empty = await press(() => addTodoAction({ title: "   ", dueDate: "" }));
    expect(empty.result).toEqual({ ok: false, error: 'Fill in "Title" before saving.' });
    expect(empty.redrawn).toBe(true);
    const notADay = await press(() => addTodoAction({ title: "Call the plumber", dueDate: "2026-02-30" }));
    expect(notADay.result).toEqual({
      ok: false,
      error: '"Due date" is not a date the app can read. Choose the day from the calendar, or type it like 2026-11-30.',
    });
    expect(notADay.redrawn).toBe(true);
    // A section archived, and a person made an Advisor, while the form was open: the redrawn page offers what there is now.
    await archiveSection(casey, signage);
    const archived = await press(() => addTodoAction(todoForm({ sectionId: signage })));
    expect(archived.result).toEqual({
      ok: false,
      error: 'That section can no longer be chosen (it may have been archived). Choose another section, or "No section".',
    });
    expect(archived.redrawn).toBe(true);
    await restoreSection(casey, signage);
    const advisor = await press(() => addTodoAction(todoForm({ assignedTo: karen.id })));
    expect(advisor.result).toEqual({
      ok: false,
      error: 'That person can no longer be chosen (they may have been removed, or may no longer change records). Choose someone else, or "Unassigned".',
    });
    expect(advisor.redrawn).toBe(true);
    for (const notAForm of ["not a form", null, ["a", "list"], 7]) {
      const unreadable = await press(() => addTodoAction(notAForm));
      expect(unreadable.result).toEqual({ ok: false, error: FORM_UNREADABLE });
      expect(unreadable.redrawn).toBe(true);
      expect((await press(async () => editTodoAction(id, notAForm, await todoSeen(id)))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
  });

  it("a to-do made from a note keeps the note; when the note was removed meanwhile the page is left as it is", async () => {
    const note = await addNote(kale, { body: doc("The electrician still has to see the panel"), now: new Date("2026-11-20T16:00:00Z") });
    signedIn.actor = casey;
    const made = await press(() => addTodoAction(todoForm({ title: "Show the electrician the panel", sourceNoteId: note.id })));
    expect(made.result).toMatchObject({ ok: true });
    expect((await asSystem((db) => loadTodo(db, idOf(made.result), TODAY)))!.sourceNote).toMatchObject({ id: note.id, label: "Note by Kale, Nov 20, 2026", removed: false });
    // A refusal about a box: the page that makes a to-do from this note is drawn again.
    const empty = await press(() => addTodoAction(todoForm({ title: "", sourceNoteId: note.id })));
    expect(empty.result).toEqual({ ok: false, error: 'Fill in "Title" before saving.' });
    expect(empty.redrawn).toBe(true);
    // The note was removed while the form was open: drawing the page again would take the form away.
    await removeNote(kale, note.id);
    const gone = await press(() => addTodoAction(todoForm({ title: "Check the breaker", sourceNoteId: note.id })));
    expect(gone.result).toEqual({ ok: false, error: NOTE_GONE });
    expect(gone.redrawn).toBe(false);
    // The same for any other refusal of that form.
    const emptyToo = await press(() => addTodoAction(todoForm({ title: "", sourceNoteId: note.id })));
    expect(emptyToo.result).toEqual({ ok: false, error: 'Fill in "Title" before saving.' });
    expect(emptyToo.redrawn).toBe(false);
    for (const noNote of [NO_SUCH_ID, "not-an-id", 7, [note.id]]) {
      const missing = await press(() => addTodoAction(todoForm({ title: "Check the breaker", sourceNoteId: noNote })));
      expect(missing.result, String(noNote)).toEqual({ ok: false, error: NOTE_GONE });
      expect(missing.redrawn).toBe(false);
    }
    await restoreNote(kale, note.id);
    expect((await press(() => addTodoAction(todoForm({ title: "Check the breaker", sourceNoteId: note.id })))).result).toMatchObject({ ok: true });
  });

  it("Save on the edit form answers in a sentence, and a save that changes nothing says so", async () => {
    signedIn.actor = kale;
    await tick();
    const saved = await press(async () => editTodoAction(id, todoForm({ description: doc("Before Friday"), priority: "high" }), await todoSeen(id)));
    expect(saved.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(saved.redrawn).toBe(false);
    const same = await press(async () => editTodoAction(id, todoForm({ description: doc("Before Friday"), priority: "high" }), await todoSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
    // The note a to-do was made from is not a box of the edit form: sending one changes nothing.
    const note = await addNote(kale, { body: doc("Unrelated"), now: new Date("2026-11-21T16:00:00Z") });
    const withNote = await press(async () => editTodoAction(id, todoForm({ description: doc("Before Friday"), priority: "high", sourceNoteId: note.id }), await todoSeen(id)));
    expect(withNote.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
    expect((await asSystem((db) => loadTodo(db, id, TODAY)))!.sourceNote).toBeNull();
  });

  it("someone else changed the to-do meanwhile (a tick counts): refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = todoForm({ description: doc("Before Friday"), priority: "high", dueDate: "2026-12-02" });
    const opened = await todoSeen(id);
    await tick();
    await tickTodo(casey, id, true);

    signedIn.actor = kale;
    const stale = await press(() => editTodoAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this to-do while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    // The redrawn page hands the form the newer time. The form kept what was typed and sends it again.
    await tick();
    const again = await press(async () => editTodoAction(id, mine, await todoSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ dueDate: "2026-12-02", status: "open", statusByName: "Kale" });

    // Their own change from another window is told in its own words.
    const before = await todoSeen(id);
    await tick();
    await editTodo(kale, id, todoForm({ description: doc("Before Friday"), priority: "low", dueDate: "2026-12-02" }), before);
    const own = await press(() => editTodoAction(id, todoForm({ description: doc("Before Friday"), priority: "high", dueDate: "2026-12-03" }), before));
    expect(own.result).toEqual({
      ok: false,
      error:
        "You changed this to-do somewhere else while you had it open here. Press Save again to replace those changes with what is in this form, or leave the page to keep them.",
    });
    expect(own.redrawn).toBe(true);
  });

  it("removed meanwhile, not found, or by someone who may not: refused in its own sentence, and the page is left as it is", async () => {
    const mine = todoForm({ title: "Call the electrician today" });
    const opened = await todoSeen(id);
    signedIn.actor = casey;
    expect(await removeTodoAction(id)).toEqual({ ok: true });
    signedIn.actor = kale;
    const removed = await press(() => editTodoAction(id, mine, opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this to-do while you had it open, so nothing was saved. ${STILL_HERE}` });
    expect(removed.redrawn).toBe(false);
    expect(await restoreTodoAction(id)).toEqual({ ok: true });

    // (An id arrives from a browser: a list that holds the real id is no id.)
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined, [id]]) {
      const missing = await press(async () => editTodoAction(bad, mine, await todoSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: `That to-do could not be found, so nothing was saved. ${STILL_HERE}` });
      expect(missing.redrawn).toBe(false);
    }
    signedIn.actor = karen;
    const advisor = await press(async () => editTodoAction(id, mine, await todoSeen(id)));
    expect(advisor.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisor.redrawn).toBe(false);
    const advisorAdds = await press(() => addTodoAction({ title: "Sneaky", dueDate: "" }));
    expect(advisorAdds.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisorAdds.redrawn).toBe(false);
    signedIn.actor = null;
    expect((await press(() => addTodoAction({ title: "Nobody", dueDate: "" }))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect((await press(async () => editTodoAction(id, mine, await todoSeen(id)))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ title: "Call the electrician", removedAt: null });
  });

  it("the tick, the status, Remove and Restore are buttons: one press each, by any Owner, and the last press wins", async () => {
    signedIn.actor = casey;
    expect(await tickTodoAction(id, true)).toEqual({ ok: true });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ status: "done", statusByName: "Casey" });
    // A second tick changes nothing and is quietly accepted.
    signedIn.actor = kale;
    expect(await tickTodoAction(id, true)).toEqual({ ok: true });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ status: "done", statusByName: "Casey" });
    expect(await tickTodoAction(id, false)).toEqual({ ok: true });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ status: "open", statusByName: "Kale" });
    expect(await setTodoStatusAction(id, "in_progress")).toEqual({ ok: true });
    expect(await setTodoStatusAction(id, "in_progress")).toEqual({ ok: true });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ status: "in_progress" });
    expect(await setTodoStatusAction(id, "started")).toEqual({ ok: false, error: "Choose Open, In progress or Done." });
    for (const notATick of ["true", 1, null, undefined, "done"]) {
      expect(await tickTodoAction(id, notATick)).toEqual({ ok: false, error: "That tick could not be read, so nothing was changed. Reload the page and try again." });
    }
    for (const bad of [NO_SUCH_ID, "not-an-id", 42, undefined, [id]]) {
      const notFound = { ok: false, error: "That to-do could not be found. Reload the page and try again." };
      expect(await tickTodoAction(bad, true)).toEqual(notFound);
      expect(await setTodoStatusAction(bad, "done")).toEqual(notFound);
      expect(await removeTodoAction(bad)).toEqual(notFound);
      expect(await restoreTodoAction(bad)).toEqual(notFound);
    }
    signedIn.actor = karen;
    expect(await tickTodoAction(id, true)).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await setTodoStatusAction(id, "done")).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await removeTodoAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await restoreTodoAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await tickTodoAction(id, true)).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await setTodoStatusAction(id, "done")).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await removeTodoAction(id)).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadTodo(db, id, TODAY))).toMatchObject({ status: "in_progress", removedAt: null });
    // A tick on a to-do that was removed says so.
    signedIn.actor = kale;
    expect(await removeTodoAction(id)).toEqual({ ok: true });
    expect(await tickTodoAction(id, true)).toEqual({ ok: false, error: "That to-do was removed. Restore it first." });
    expect(await setTodoStatusAction(id, "done")).toEqual({ ok: false, error: "That to-do was removed. Restore it first." });
    expect(await restoreTodoAction(id)).toEqual({ ok: true });
  });
});

describe("the milestone form", () => {
  let id: string;
  let quoteId: string;
  let orderId: string;
  let todoId: string;

  beforeAll(async () => {
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const vendor = (await addVendor(kale, { ...blank, company: "Prairie Sign Works" })).id;
    quoteId = (await addQuote(kale, { project: "Front sign", vendorId: vendor, amount: "", receivedOn: "", validUntil: "", workDate: "2027-01-20", businessTag: "garden_center", sectionId: "" })).id;
    orderId = (await addOrder(kale, { vendorId: vendor, what: "Sign posts", dueDate: "2026-12-15", businessTag: "" })).id;
    signedIn.actor = kale;
    todoId = idOf(await addTodoAction({ title: "Pick the sign colours", dueDate: "2026-12-05" }));
  });

  it("Add hands back the new milestone's id; with its own date and status, or tied to a record", async () => {
    signedIn.actor = kale;
    const added = await press(() => addMilestoneAction(milestoneForm({ assignedTo: casey.id })));
    expect(added.result).toMatchObject({ ok: true, data: { id: expect.any(String) } });
    expect(added.redrawn).toBe(false);
    id = idOf(added.result);
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({
      name: "Sign installed",
      date: "2027-02-01",
      statusWords: "Not started",
      assignedTo: { id: casey.id, name: "Casey" },
      tie: null,
    });
    const tied = await press(() => addMilestoneAction(milestoneForm({ name: "Sign ordered", tiedTo: tieValue("order", orderId), targetDate: "", status: "" })));
    expect(tied.result).toMatchObject({ ok: true });
    expect(await asSystem((db) => loadMilestone(db, idOf(tied.result), TODAY))).toMatchObject({
      date: "2026-12-15",
      statusWords: "Not started",
      targetDate: null,
      status: null,
      tie: { kind: "order", id: orderId, label: "Sign posts (Prairie Sign Works)" },
    });
  });

  it("a refused Add says what to fill in or choose, and the page is drawn again with the form kept", async () => {
    signedIn.actor = kale;
    const noName = await press(() => addMilestoneAction(milestoneForm({ name: "" })));
    expect(noName.result).toEqual({ ok: false, error: 'Fill in "Name" before saving.' });
    expect(noName.redrawn).toBe(true);
    const noDate = await press(() => addMilestoneAction(milestoneForm({ targetDate: "" })));
    expect(noDate.result).toEqual({ ok: false, error: 'Choose a date for "Target date".' });
    expect(noDate.redrawn).toBe(true);
    // A record that was removed while the form was open: the redrawn page offers the records there are.
    await removeQuote(casey, quoteId);
    const removedQuote = await press(() => addMilestoneAction(milestoneForm({ tiedTo: tieValue("quote", quoteId) })));
    expect(removedQuote.result).toEqual({
      ok: false,
      error: `The quote "Front sign" (Prairie Sign Works) has been removed, so a milestone can't be tied to it. Choose another record, or "${NOT_TIED}".`,
    });
    expect(removedQuote.redrawn).toBe(true);
    await restoreQuote(casey, quoteId);
    const noSuchTodo = await press(() => addMilestoneAction(milestoneForm({ tiedTo: tieValue("todo", NO_SUCH_ID) })));
    expect(noSuchTodo.result).toEqual({ ok: false, error: `That to-do could not be found. Choose another record, or "${NOT_TIED}".` });
    expect(noSuchTodo.redrawn).toBe(true);
    for (const notAForm of ["not a form", null, ["a", "list"], 7]) {
      expect((await press(() => addMilestoneAction(notAForm))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
      expect((await press(async () => editMilestoneAction(id, notAForm, await milestoneSeen(id)))).result).toEqual({ ok: false, error: FORM_UNREADABLE });
    }
  });

  it("Save on the edit form: tying, untying, and a save that changes nothing", async () => {
    signedIn.actor = kale;
    await tick();
    const tied = await press(async () => editMilestoneAction(id, milestoneForm({ assignedTo: casey.id, tiedTo: tieValue("quote", quoteId) }), await milestoneSeen(id)));
    expect(tied.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(tied.redrawn).toBe(false);
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({
      date: "2027-01-20",
      statusWords: "Requested",
      tieWords: 'The date and status come from the quote "Front sign" (Prairie Sign Works). Change them there.',
    });
    // While it is tied the form has no date and no status box; whatever arrives for them is not read.
    const same = await press(async () => editMilestoneAction(id, milestoneForm({ assignedTo: casey.id, tiedTo: tieValue("quote", quoteId), targetDate: "not a date", status: "whatever" }), await milestoneSeen(id)));
    expect(same.result).toEqual({ ok: true, message: "No changes to save.", data: { id } });
    // Untying asks for a date again.
    await tick();
    const noDate = await press(async () => editMilestoneAction(id, milestoneForm({ assignedTo: casey.id, tiedTo: "", targetDate: "" }), await milestoneSeen(id)));
    expect(noDate.result).toEqual({ ok: false, error: 'Choose a date for "Target date".' });
    expect(noDate.redrawn).toBe(true);
    const untied = await press(async () => editMilestoneAction(id, milestoneForm({ assignedTo: casey.id, tiedTo: "", targetDate: "2027-01-20", status: "in_progress" }), await milestoneSeen(id)));
    expect(untied.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({ date: "2027-01-20", statusWords: "In progress", statusByName: "Kale", tie: null });
  });

  it("someone else changed the milestone meanwhile: refused with their name, the page is drawn again, and the next press goes through", async () => {
    const mine = milestoneForm({ assignedTo: casey.id, targetDate: "2027-01-25", status: "in_progress" });
    const opened = await milestoneSeen(id);
    await tick();
    await editMilestone(casey, id, milestoneForm({ name: "Front sign installed", assignedTo: casey.id, targetDate: "2027-01-20", status: "in_progress" }), opened);

    signedIn.actor = kale;
    const stale = await press(() => editMilestoneAction(id, mine, opened));
    expect(stale.result).toEqual({
      ok: false,
      error:
        "Casey changed this milestone while you had it open. Press Save again to replace their changes with what is in this form, or leave the page to keep theirs.",
    });
    expect(stale.redrawn).toBe(true);
    await tick();
    const again = await press(async () => editMilestoneAction(id, mine, await milestoneSeen(id)));
    expect(again.result).toEqual({ ok: true, message: "Saved.", data: { id } });
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({ name: "Sign installed", date: "2027-01-25" });
  });

  it("removed meanwhile, not found, or by someone who may not: refused in its own sentence, and the page is left as it is", async () => {
    const mine = milestoneForm({ name: "Sign lit", assignedTo: casey.id, targetDate: "2027-01-25", status: "in_progress" });
    const opened = await milestoneSeen(id);
    signedIn.actor = casey;
    expect(await removeMilestoneAction(id)).toEqual({ ok: true });
    signedIn.actor = kale;
    const removed = await press(() => editMilestoneAction(id, mine, opened));
    expect(removed.result).toEqual({ ok: false, error: `Casey removed this milestone while you had it open, so nothing was saved. ${STILL_HERE}` });
    expect(removed.redrawn).toBe(false);
    expect(await restoreMilestoneAction(id)).toEqual({ ok: true });

    // (An id arrives from a browser: a list that holds the real id is no id.)
    for (const bad of [NO_SUCH_ID, "not-an-id", 7, undefined, [id]]) {
      const missing = await press(async () => editMilestoneAction(bad, mine, await milestoneSeen(id)));
      expect(missing.result).toEqual({ ok: false, error: `That milestone could not be found, so nothing was saved. ${STILL_HERE}` });
      expect(missing.redrawn).toBe(false);
    }
    signedIn.actor = karen;
    const advisor = await press(async () => editMilestoneAction(id, mine, await milestoneSeen(id)));
    expect(advisor.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisor.redrawn).toBe(false);
    const advisorAdds = await press(() => addMilestoneAction(milestoneForm()));
    expect(advisorAdds.result).toEqual({ ok: false, error: NO_PERMISSION });
    expect(advisorAdds.redrawn).toBe(false);
    signedIn.actor = null;
    expect((await press(() => addMilestoneAction(milestoneForm()))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect((await press(async () => editMilestoneAction(id, mine, await milestoneSeen(id)))).result).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({ name: "Sign installed", removedAt: null });
  });

  it("the status is set with one press, by any Owner, and the last press wins; a tied milestone says where its status comes from", async () => {
    signedIn.actor = casey;
    expect(await setMilestoneStatusAction(id, "done")).toEqual({ ok: true });
    signedIn.actor = kale;
    expect(await setMilestoneStatusAction(id, "not_started")).toEqual({ ok: true });
    expect(await setMilestoneStatusAction(id, "not_started")).toEqual({ ok: true });
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({ statusWords: "Not started", statusByName: "Kale" });
    expect(await setMilestoneStatusAction(id, "open")).toEqual({ ok: false, error: "Choose Not started, In progress or Done." });
    const tied = idOf(await addMilestoneAction(milestoneForm({ name: "Colours picked", tiedTo: tieValue("todo", todoId) })));
    expect(await setMilestoneStatusAction(tied, "done")).toEqual({ ok: false, error: "This milestone takes its status from the to-do it is tied to. Change it there." });
    for (const bad of [NO_SUCH_ID, "not-an-id", 42, undefined, [id]]) {
      const notFound = { ok: false, error: "That milestone could not be found. Reload the page and try again." };
      expect(await setMilestoneStatusAction(bad, "done")).toEqual(notFound);
      expect(await removeMilestoneAction(bad)).toEqual(notFound);
      expect(await restoreMilestoneAction(bad)).toEqual(notFound);
    }
    signedIn.actor = karen;
    expect(await setMilestoneStatusAction(id, "done")).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await removeMilestoneAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    expect(await restoreMilestoneAction(id)).toEqual({ ok: false, error: NO_PERMISSION });
    signedIn.actor = null;
    expect(await setMilestoneStatusAction(id, "done")).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await removeMilestoneAction(id)).toEqual({ ok: false, error: SIGNED_OUT });
    expect(await asSystem((db) => loadMilestone(db, id, TODAY))).toMatchObject({ statusWords: "Not started", removedAt: null });
  });
});

describe("no refusal of a to-do form or the milestone form asks for a reload", () => {
  it("every way a press of these forms can be refused", async () => {
    signedIn.actor = kale;
    const blank = { name: "", phone: "", email: "", handles: "", businessTag: "", lastContacted: "" };
    const vendor = (await addVendor(kale, { ...blank, company: "Northside Electric" })).id;
    const orderId = (await addOrder(kale, { vendorId: vendor, what: "Breaker panel", dueDate: "2026-12-20", businessTag: "" })).id;
    const todoId = idOf(await addTodoAction(todoForm({ title: "Walked through" })));
    const milestoneId = idOf(await addMilestoneAction(milestoneForm({ name: "Walked through" })));
    const long = "x".repeat(161);
    const half = String.fromCodePoint(0x1f331).slice(0, 1);

    const badTodoForms = [
      null,
      [],
      "text",
      {},
      todoForm({ title: "" }),
      todoForm({ title: " \n\t " }),
      todoForm({ title: long }),
      todoForm({ title: half }),
      todoForm({ title: 5 }),
      todoForm({ title: ["Call the electrician"] }),
      todoForm({ dueDate: "2026-02-30" }),
      todoForm({ dueDate: "soon" }),
      todoForm({ dueDate: 12 }),
      todoForm({ description: "words" }),
      todoForm({ description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: half }] }] } }),
      todoForm({ assignedTo: "not-an-id" }),
      todoForm({ assignedTo: NO_SUCH_ID }),
      todoForm({ assignedTo: karen.id }),
      todoForm({ assignedTo: 4 }),
      todoForm({ status: "started" }),
      todoForm({ status: 1 }),
      todoForm({ priority: "urgent" }),
      todoForm({ priority: 1 }),
      todoForm({ businessTag: "bakery" }),
      todoForm({ sectionId: "not-an-id" }),
      todoForm({ sectionId: NO_SUCH_ID }),
    ];
    const badMilestoneForms = [
      null,
      [],
      "text",
      {},
      milestoneForm({ name: "" }),
      milestoneForm({ name: long }),
      milestoneForm({ name: half }),
      milestoneForm({ name: 5 }),
      milestoneForm({ assignedTo: "not-an-id" }),
      milestoneForm({ assignedTo: NO_SUCH_ID }),
      milestoneForm({ assignedTo: karen.id }),
      milestoneForm({ targetDate: "" }),
      milestoneForm({ targetDate: "2026-02-30" }),
      milestoneForm({ targetDate: 12 }),
      milestoneForm({ status: "open" }),
      milestoneForm({ status: 2 }),
      milestoneForm({ tiedTo: "quote" }),
      milestoneForm({ tiedTo: `payment:${orderId}` }),
      milestoneForm({ tiedTo: "order:not-an-id" }),
      milestoneForm({ tiedTo: `order:${orderId}:more` }),
      milestoneForm({ tiedTo: orderId }),
      milestoneForm({ tiedTo: 5 }),
      milestoneForm({ tiedTo: tieValue("order", NO_SUCH_ID) }),
      milestoneForm({ tiedTo: tieValue("quote", orderId) }),
      milestoneForm({ tiedTo: tieValue("todo", orderId) }),
    ];
    let refusals = 0;
    for (const form of badTodoForms) {
      for (const send of [() => addTodoAction(form), async () => editTodoAction(todoId, form, await todoSeen(todoId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    for (const form of badMilestoneForms) {
      for (const send of [() => addMilestoneAction(form), async () => editMilestoneAction(milestoneId, form, await milestoneSeen(milestoneId))]) {
        const { result } = await press(send);
        expect(result.ok, JSON.stringify(form)).toBe(false);
        refusals += 1;
      }
    }
    // A time the form sends back that cannot be read, on both edit forms.
    for (const seen of [undefined, null, "", "last Tuesday", 12, "2026-11-30"]) {
      expect((await press(() => editTodoAction(todoId, todoForm({ title: "Changed" }), seen))).result.ok).toBe(false);
      expect((await press(() => editMilestoneAction(milestoneId, milestoneForm({ name: "Changed" }), seen))).result.ok).toBe(false);
      refusals += 2;
    }
    // Someone who was an Owner when the page was drawn and is not any more.
    await changeUserRole(kale, casey.id, "advisor");
    try {
      signedIn.actor = casey;
      expect((await press(async () => editTodoAction(todoId, todoForm({ title: "Changed" }), await todoSeen(todoId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(async () => editMilestoneAction(milestoneId, milestoneForm({ name: "Changed" }), await milestoneSeen(milestoneId)))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addTodoAction({ title: "Changed", dueDate: "" }))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addMilestoneAction(milestoneForm({ name: "Changed" })))).result).toEqual({ ok: false, error: NO_PERMISSION });
      expect((await press(() => addMilestoneAction(milestoneForm({ name: "Changed", tiedTo: tieValue("order", orderId) })))).result).toEqual({ ok: false, error: NO_PERMISSION });
    } finally {
      await changeUserRole(kale, casey.id, "owner");
      signedIn.actor = kale;
    }
    expect(refusals).toBe(2 * badTodoForms.length + 2 * badMilestoneForms.length + 12);
    // Nothing was saved along the way.
    expect(await asSystem((db) => loadTodo(db, todoId, TODAY))).toMatchObject({ title: "Walked through", status: "open" });
    expect(await asSystem((db) => loadMilestone(db, milestoneId, TODAY))).toMatchObject({ name: "Walked through", date: "2027-02-01" });
  });
});
