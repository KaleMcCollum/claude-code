"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import { type HandbookInput, addHandbook, editHandbook, loadHandbook, removeHandbook, restoreHandbook } from "@/lib/handbooks";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/handbooks.ts check the person's
// permission again, every field and every part, and the database checks a
// third time.
//
// The handbook form (new and edit) holds what was typed and the chosen
// parts in the open page. So a refused press has the form's page drawn
// again in place (`redrawFormPage`), which hands the form what is true now
// (the sections that can be chosen, the time the handbook was last
// changed) while it keeps everything typed.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireHandbookId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/** The handbook form as the browser sends it: `{ title, subtitle: what was typed, sectionIds: the parts in order }`. */
function readForm(form: unknown): HandbookInput {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return { title: form.title, subtitle: form.subtitle, sectionIds: form.sectionIds };
}

/** Would the New handbook page still show its form? */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "handbook");
}

/** Would the Edit handbook page still show its form? The page asks the same. */
function editFormStillShown(handbookId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof handbookId !== "string" || !can(actor, "handbook")) return false;
    const handbook = await asUser(actor.id, (tx) => loadHandbook(tx, handbookId));
    return handbook !== null && handbook.removedAt === null;
  };
}

/** "Save" on the New handbook form. Hands back the new handbook's id so the screen can go to its page. */
export async function addHandbookAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addHandbook(actor, readForm(form));
    return { data: { id } };
  }, redrawFormPage(newFormStillShown));
}

/**
 * "Save" on the edit form. `seen` is the time the handbook was last
 * changed as the edit page read it (`updatedAt.toISOString()`). When
 * someone else changed the handbook meanwhile the press is refused, the
 * page is drawn again, and the same press sent once more replaces their
 * changes.
 */
export async function editHandbookAction(handbookId: unknown, form: unknown, seen: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireHandbookId(handbookId, goneWhileEditing("handbook"));
    const result = await editHandbook(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(handbookId)));
}

/** "Remove" on a handbook's page. The handbook is hidden, not deleted. */
export async function removeHandbookAction(handbookId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeHandbook(actor, requireHandbookId(handbookId, goneSentence("handbook"))));
}

/** "Restore" in the list of removed handbooks, or on a removed handbook's page. */
export async function restoreHandbookAction(handbookId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreHandbook(actor, requireHandbookId(handbookId, goneSentence("handbook"))));
}
