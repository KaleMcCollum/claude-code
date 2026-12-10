"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import {
  type MilestoneInput,
  addMilestone,
  editMilestone,
  loadMilestone,
  removeMilestone,
  restoreMilestone,
  setMilestoneStatus,
} from "@/lib/milestones";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/milestones.ts check the person's
// permission again and every field of the form, and the database checks a
// third time.
//
// The milestone form (new and edit) holds typed fields in the open page.
// So nothing these two actions answer with asks for a reload, and a
// refused press has the form's page drawn again in place
// (`redrawFormPage`), which hands the form what is true now (the people
// and the records there are, the time the milestone was last changed)
// while it keeps everything typed. tests/todo-milestone-forms.test.ts
// walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireMilestoneId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The milestone form as the browser sends it, one value per box:
 *   { name: what was typed (text),
 *     assignedTo: a person's id, "" for "Unassigned",
 *     tiedTo: "" for nothing, or the kind and the record's id with a
 *       colon between them: "todo:<id>", "order:<id>", "quote:<id>",
 *     targetDate: "2027-02-01" (read only while tiedTo is ""),
 *     status: "not_started" | "in_progress" | "done" (read only while
 *       tiedTo is "") }
 * While "Tied to" names a record the form shows no date and no status
 * box; whatever it sends for them is not read. Leaving `status` out keeps
 * the status (a new one starts as Not started).
 */
function readForm(form: unknown): MilestoneInput {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    name: form.name,
    assignedTo: form.assignedTo,
    tiedTo: form.tiedTo,
    targetDate: form.targetDate,
    status: form.status,
  };
}

/** Would the New milestone page still show its form? It asks only whether the person may manage records. */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "manage_records");
}

/** Would the Edit milestone page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(milestoneId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof milestoneId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadMilestone(tx, milestoneId, centralDateKey())));
  };
}

/** "Add milestone". Hands back its id so the screen can go on from there. */
export async function addMilestoneAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addMilestone(actor, readForm(form));
    return { data: { id } };
  }, redrawFormPage(newFormStillShown));
}

/**
 * "Save" on the edit form. `seen` is the `seen` value the edit page handed
 * the form (the time the record was last changed,
 * `updatedAt.toISOString()`), read from the form's prop at the moment of
 * sending. When someone else changed the milestone meanwhile the press is
 * refused, the page is drawn again, and the same press sent once more
 * replaces their changes.
 */
export async function editMilestoneAction(
  milestoneId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireMilestoneId(milestoneId, goneWhileEditing("milestone"));
    const result = await editMilestone(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(milestoneId)));
}

/**
 * The status of a milestone that is tied to nothing, set from the timeline
 * or from its page: "not_started", "in_progress" or "done". A milestone
 * that is tied takes its status from its record: the press is refused in a
 * sentence that says so.
 */
export async function setMilestoneStatusAction(milestoneId: unknown, status: unknown): Promise<ActionResult> {
  return runAction((actor) => setMilestoneStatus(actor, requireMilestoneId(milestoneId, goneSentence("milestone")), status));
}

/** "Remove" on a milestone's page. It is hidden, not deleted. */
export async function removeMilestoneAction(milestoneId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeMilestone(actor, requireMilestoneId(milestoneId, goneSentence("milestone"))));
}

/** "Restore" in the "Removed" fold, or on a removed milestone's page. */
export async function restoreMilestoneAction(milestoneId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreMilestone(actor, requireMilestoneId(milestoneId, goneSentence("milestone"))));
}
