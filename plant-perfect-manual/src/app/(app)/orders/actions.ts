"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import {
  type OrderInput,
  addOrder,
  editOrder,
  loadOrder,
  removeOrder,
  restoreOrder,
  setOrderStatus,
} from "@/lib/orders";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";
import { centralDateKey } from "@/lib/time";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/orders.ts check the person's permission
// again and every field of the form, and the database checks a third time.
//
// The order deadline form (new and edit) holds several typed fields in the
// open page. So nothing these two actions answer with asks for a reload,
// and a refused press has the form's page drawn again in place
// (`redrawFormPage`), which hands the form what is true now (the vendors
// there are, the time the record was last changed) while it keeps
// everything typed. tests/record-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireOrderId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The order deadline form as the browser sends it, one value per box:
 *   { vendorId: the chosen vendor's id, "new" for "New vendor", "" when
 *       nothing is chosen yet,
 *     newVendor: what was typed in "Company or name" (read only with "new"),
 *     what: what was typed (text),
 *     dueDate: "2026-12-01" | "",
 *     status: "not_started" | "submitted" | "confirmed",
 *     businessTag: "garden_center" | "coffee_shop" | "both" | "" (none),
 *     notes: the editor's document, or null when the box is empty }
 * Leaving `notes` out altogether keeps the notes as they are, and leaving
 * `status` out keeps the status (a new one starts as Not started).
 */
function readForm(form: unknown): OrderInput {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    vendorId: form.vendorId,
    newVendor: form.newVendor,
    what: form.what,
    dueDate: form.dueDate,
    status: form.status,
    businessTag: form.businessTag,
    notes: form.notes,
  };
}

/** Would the New order deadline page still show its form? It asks only whether the person may manage records. */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "manage_records");
}

/** Would the Edit order deadline page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(orderId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof orderId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadOrder(tx, orderId, centralDateKey())));
  };
}

/**
 * "Add order deadline". Hands back its id so the screen can go to its
 * page. With "New vendor" chosen, the vendor is added in the same step.
 */
export async function addOrderAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addOrder(actor, readForm(form));
    return { data: { id } };
  }, redrawFormPage(newFormStillShown));
}

/**
 * "Save" on the edit form. `seen` is the `seen` value the edit page handed
 * the form (the time the record was last changed,
 * `updatedAt.toISOString()`), read from the form's prop at the moment of
 * sending. When someone else changed the record meanwhile the press is
 * refused, the page is drawn again, and the same press sent once more
 * replaces their changes.
 */
export async function editOrderAction(
  orderId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireOrderId(orderId, goneWhileEditing("order deadline"));
    const result = await editOrder(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(orderId)));
}

/**
 * The status, set from the list or from the record's page: "not_started",
 * "submitted" or "confirmed". The last press wins; a press that changes
 * nothing is quietly accepted.
 */
export async function setOrderStatusAction(orderId: unknown, status: unknown): Promise<ActionResult> {
  return runAction((actor) =>
    setOrderStatus(actor, requireOrderId(orderId, goneSentence("order deadline")), status),
  );
}

/** "Remove" on an order deadline's page. It is hidden, not deleted. */
export async function removeOrderAction(orderId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeOrder(actor, requireOrderId(orderId, goneSentence("order deadline"))));
}

/** "Restore" in the "Removed" fold, or on a removed order deadline's page. */
export async function restoreOrderAction(orderId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreOrder(actor, requireOrderId(orderId, goneSentence("order deadline"))));
}
