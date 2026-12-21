"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import {
  type PaymentInput,
  addPayment,
  editPayment,
  loadPayment,
  removePayment,
  restorePayment,
} from "@/lib/payments";
import { type Actor, AppError, can } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/payments.ts check the person's
// permission again and every field of the form, and the database checks a
// third time.
//
// The payment form (new and edit) holds several typed fields in the open
// page. So nothing these two actions answer with asks for a reload, and a
// refused press has the form's page drawn again in place
// (`redrawFormPage`), which hands the form what is true now (the vendors
// and quotes there are, the time the record was last changed) while it
// keeps everything typed. tests/record-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requirePaymentId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The payment form as the browser sends it, one value per box:
 *   { paidOn: "2026-12-01" | "",
 *     vendorId: the "Paid to" box: the chosen vendor's id, "new" for "New
 *       vendor", "typed" for "Someone else (type the name)", "" when
 *       nothing is chosen yet,
 *     newVendor: what was typed in "Company or name" (read only with "new"),
 *     paidTo: what was typed in "Who was paid" (read only with "typed"),
 *     amount: what was typed ("1200", "$1,200.00"),
 *     method: "check" | "card" | "cash" | "bank_transfer" | "other" | "",
 *     purpose: what was typed (text),
 *     businessTag: "garden_center" | "coffee_shop" | "both" (required),
 *     quoteId: the id of the quote it pays, "" for no quote,
 *     addKey: a new payment only: the key the New payment page was drawn
 *       with (`newPaymentKey`), so that a press that arrives twice is one
 *       payment }
 */
function readForm(form: unknown): PaymentInput & { addKey?: unknown } {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    paidOn: form.paidOn,
    vendorId: form.vendorId,
    newVendor: form.newVendor,
    paidTo: form.paidTo,
    amount: form.amount,
    method: form.method,
    purpose: form.purpose,
    businessTag: form.businessTag,
    quoteId: form.quoteId,
    addKey: form.addKey,
  };
}

/** Would the New payment page still show its form? It asks only whether the person may manage records. */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "manage_records");
}

/** Would the Edit payment page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(paymentId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof paymentId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadPayment(tx, paymentId)));
  };
}

/**
 * "Add payment". Hands back its id so the screen can go to its page. With
 * "New vendor" chosen in "Paid to", the vendor is added in the same step.
 */
export async function addPaymentAction(form: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addPayment(actor, readForm(form));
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
export async function editPaymentAction(
  paymentId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requirePaymentId(paymentId, goneWhileEditing("payment"));
    const result = await editPayment(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(paymentId)));
}

/** "Remove" on a payment's page. It is hidden, not deleted, and no longer counted in the sums. */
export async function removePaymentAction(paymentId: unknown): Promise<ActionResult> {
  return runAction((actor) => removePayment(actor, requirePaymentId(paymentId, goneSentence("payment"))));
}

/** "Restore" in the "Removed" fold, or on a removed payment's page. */
export async function restorePaymentAction(paymentId: unknown): Promise<ActionResult> {
  return runAction((actor) => restorePayment(actor, requirePaymentId(paymentId, goneSentence("payment"))));
}
