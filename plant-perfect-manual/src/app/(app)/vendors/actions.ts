"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";
import { type VendorInput, addVendor, editVendor, loadVendor, removeVendor, restoreVendor } from "@/lib/vendors";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/vendors.ts check the person's permission
// again and every field of the form, and the database checks a third time.
//
// The vendor form (new and edit) holds several typed fields in the open
// page. So nothing these two actions answer with asks for a reload, and a
// refused press has the form's page drawn again in place (`redrawFormPage`),
// which hands the form what is true now while it keeps everything typed.
// tests/record-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireVendorId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The vendor form as the browser sends it, one value per box:
 *   { name, company, phone, email, handles: what was typed (text),
 *     businessTag: "garden_center" | "coffee_shop" | "both" | "" (none),
 *     lastContacted: "2026-11-10" | "" (none),
 *     notes: the editor's document, or null when the box is empty }
 * Leaving `notes` out altogether keeps a vendor's notes as they are (for a
 * form whose editor had not finished loading when Save was pressed).
 */
function readForm(form: unknown): VendorInput {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    name: form.name,
    company: form.company,
    phone: form.phone,
    email: form.email,
    handles: form.handles,
    businessTag: form.businessTag,
    lastContacted: form.lastContacted,
    notes: form.notes,
  };
}

/** Would the New vendor page still show its form? It asks only whether the person may manage records. */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "manage_records");
}

/** Would the Edit vendor page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(vendorId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof vendorId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadVendor(tx, vendorId)));
  };
}

/** "Add vendor". Hands back the new vendor's id so the screen can go to its page. */
export async function addVendorAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addVendor(actor, readForm(form));
    return { data: { id } };
  }, redrawFormPage(newFormStillShown));
}

/**
 * "Save" on the edit form. `seen` is the `seen` value the edit page handed
 * the form (the time the vendor was last changed, `updatedAt.toISOString()`),
 * read from the form's prop at the moment of sending. When someone else
 * changed the vendor meanwhile the press is refused, the page is drawn
 * again, and the same press sent once more replaces their changes.
 */
export async function editVendorAction(
  vendorId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireVendorId(vendorId, goneWhileEditing("vendor"));
    const result = await editVendor(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(vendorId)));
}

/** "Remove" on a vendor's page. The vendor is hidden, not deleted. */
export async function removeVendorAction(vendorId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeVendor(actor, requireVendorId(vendorId, goneSentence("vendor"))));
}

/** "Restore" in the "Removed" fold, or on a removed vendor's page. */
export async function restoreVendorAction(vendorId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreVendor(actor, requireVendorId(vendorId, goneSentence("vendor"))));
}
