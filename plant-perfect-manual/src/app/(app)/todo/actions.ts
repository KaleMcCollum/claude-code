"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import { sendNoticesAfterThis } from "@/lib/notices/after";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";
import {
  type TodoInput,
  addTodo,
  editTodo,
  loadTodo,
  removeTodo,
  restoreTodo,
  setTodoStatus,
  tickTodo,
  todoStartFromNote,
} from "@/lib/todos";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/todos.ts check the person's permission
// again and every field of the form, and the database checks a third time.
//
// The to-do forms (the quick-add line of the To-do page, the full form for
// a new to-do, the form that makes one from a note, the edit page) hold
// typed fields in the open page. So nothing the add and edit actions
// answer with asks for a reload, and a refused press has the form's page
// drawn again in place (`redrawFormPage`), which hands the form what is
// true now (the people and sections there are, the time the record was
// last changed) while it keeps everything typed.
// tests/todo-milestone-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireTodoId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * A to-do form as the browser sends it, one value per box:
 *   { title: what was typed (text),
 *     dueDate: "2026-12-01" | "",
 *     description: the editor's document, or null when the box is empty,
 *     assignedTo: a person's id, "" for "Unassigned",
 *     status: "open" | "in_progress" | "done",
 *     priority: "high" | "normal" | "low",
 *     businessTag: "garden_center" | "coffee_shop" | "both" | "",
 *     sectionId: a manual section's id, "" for no section,
 *     sourceNoteId: the note the to-do is made from (new to-dos only) }
 * The quick-add line sends `title` and `dueDate` and nothing else: a new
 * to-do then starts Open, of Normal priority, Unassigned. Leaving
 * `description`, `status` or `priority` out of the edit form keeps them
 * as they are.
 */
function readForm(form: unknown): TodoInput & { sourceNoteId?: unknown } {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    title: form.title,
    dueDate: form.dueDate,
    description: form.description,
    assignedTo: form.assignedTo,
    status: form.status,
    priority: form.priority,
    businessTag: form.businessTag,
    sectionId: form.sectionId,
    sourceNoteId: form.sourceNoteId,
  };
}

/**
 * Would the page still show the form a new to-do was sent from? The To-do
 * page (quick-add) and the New to-do page ask only whether the person may
 * manage records. The page that makes a to-do from a note also needs the
 * note: it shows its form only while `todoStartFromNote` finds it.
 */
function newFormStillShown(form: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (!can(actor, "manage_records")) return false;
    const noteId = isRecord(form) ? form.sourceNoteId : undefined;
    if (noteId === undefined || noteId === null || noteId === "") return true;
    return asUser(actor.id, async (tx) => (await todoStartFromNote(tx, noteId)) !== null);
  };
}

/** Would the Edit to-do page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(todoId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof todoId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadTodo(tx, todoId, centralDateKey())));
  };
}

/**
 * "Save" on the quick-add line, on the New to-do form, and on the form
 * that makes a to-do from a note. Hands back the new to-do's id.
 */
export async function addTodoAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addTodo(actor, readForm(form));
    // (Whoever it was given to is emailed once this answer has been sent.)
    await sendNoticesAfterThis();
    return { data: { id } };
  }, redrawFormPage(newFormStillShown(form)));
}

/**
 * "Save" on the edit form. `seen` is the `seen` value the edit page handed
 * the form (the time the record was last changed,
 * `updatedAt.toISOString()`), read from the form's prop at the moment of
 * sending. When someone else changed the to-do meanwhile (a tick counts)
 * the press is refused, the page is drawn again, and the same press sent
 * once more replaces their changes.
 */
export async function editTodoAction(todoId: unknown, form: unknown, seen: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireTodoId(todoId, goneWhileEditing("to-do"));
    // (The note a to-do was made from never changes: `editTodo` does not read it.)
    const result = await editTodo(actor, id, readForm(form), seen);
    await sendNoticesAfterThis();
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(todoId)));
}

/**
 * The checkbox on a to-do's row, in the list and on Today: `done` is true
 * for a tick (Done) and false for an untick (Open). The last press wins;
 * a press that changes nothing is quietly accepted.
 */
export async function tickTodoAction(todoId: unknown, done: unknown): Promise<ActionResult> {
  return runAction((actor) => tickTodo(actor, requireTodoId(todoId, goneSentence("to-do")), done));
}

/** The status, set on the to-do's own page: "open", "in_progress" or "done". */
export async function setTodoStatusAction(todoId: unknown, status: unknown): Promise<ActionResult> {
  return runAction((actor) => setTodoStatus(actor, requireTodoId(todoId, goneSentence("to-do")), status));
}

/** "Remove" on a to-do's page. It is hidden, not deleted. */
export async function removeTodoAction(todoId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeTodo(actor, requireTodoId(todoId, goneSentence("to-do"))));
}

/** "Restore" in the "Removed" fold, or on a removed to-do's page. */
export async function restoreTodoAction(todoId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreTodo(actor, requireTodoId(todoId, goneSentence("to-do"))));
}
