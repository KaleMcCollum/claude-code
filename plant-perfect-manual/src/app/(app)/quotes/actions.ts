"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import { linkDocumentToRecord } from "@/lib/documents";
import { type Actor, AppError, can } from "@/lib/permissions";
import {
  type QuoteInput,
  addQuote,
  editQuote,
  loadQuote,
  removeQuote,
  restoreQuote,
  setQuoteStatus,
} from "@/lib/quotes";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/quotes.ts check the person's permission
// again and every field of the form, and the database checks a third time.
//
// The quote form (new and edit) holds several typed fields in the open
// page. So nothing these two actions answer with asks for a reload, and a
// refused press has the form's page drawn again in place
// (`redrawFormPage`), which hands the form what is true now (the vendors
// and sections there are, the time the record was last changed) while it
// keeps everything typed. tests/record-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireQuoteId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The quote form as the browser sends it, one value per box:
 *   { project: what was typed (text),
 *     vendorId: the chosen vendor's id, "new" for "New vendor", "" when
 *       nothing is chosen yet,
 *     newVendor: what was typed in "Company or name" (read only with "new"),
 *     amount: what was typed ("4200", "$4,200.50"), "" for none,
 *     receivedOn, validUntil, workDate: "2026-12-01" | "",
 *     status: "requested" | "received" | "approved" | "declined",
 *     businessTag: "garden_center" | "coffee_shop" | "both" (required),
 *     sectionId: a manual section's id, "" for no section,
 *     notes: the editor's document, or null when the box is empty }
 * Leaving `notes` out altogether keeps the notes as they are, and leaving
 * `status` out keeps the status (a new one starts as Requested).
 */
function readForm(form: unknown): QuoteInput {
  if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
  return {
    project: form.project,
    vendorId: form.vendorId,
    newVendor: form.newVendor,
    amount: form.amount,
    receivedOn: form.receivedOn,
    validUntil: form.validUntil,
    workDate: form.workDate,
    status: form.status,
    businessTag: form.businessTag,
    sectionId: form.sectionId,
    notes: form.notes,
  };
}

/** Would the New quote page still show its form? It asks only whether the person may manage records. */
async function newFormStillShown(actor: Actor): Promise<boolean> {
  return can(actor, "manage_records");
}

/** Would the Edit quote page still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(quoteId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof quoteId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadQuote(tx, quoteId)));
  };
}

/**
 * "Add quote". Hands back its id so the screen can go to its page. With
 * "New vendor" chosen, the vendor is added in the same step. `fileId`: a
 * document of the library to put on the new quote (left out otherwise).
 */
export async function addQuoteAction(form: unknown, fileId?: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { id } = await addQuote(actor, readForm(form));
    // "Make a quote from it" (a file uploaded on the Documents page): the
    // file is put on the new quote, by the same rule as "Choose from
    // Documents". The quote is saved either way: when the file can no longer
    // be chosen, the quote's page opens at its files, where one can be added.
    if (typeof fileId === "string" && isUuid(fileId)) {
      try {
        await linkDocumentToRecord(actor, fileId, { kind: "quote", id });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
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
export async function editQuoteAction(
  quoteId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireQuoteId(quoteId, goneWhileEditing("quote"));
    const result = await editQuote(actor, id, readForm(form), seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(quoteId)));
}

/**
 * The status, set from the list or from the quote's page: "requested",
 * "received", "approved" or "declined". The last press wins; a press that
 * changes nothing is quietly accepted.
 */
export async function setQuoteStatusAction(quoteId: unknown, status: unknown): Promise<ActionResult> {
  return runAction((actor) => setQuoteStatus(actor, requireQuoteId(quoteId, goneSentence("quote")), status));
}

/** "Remove" on a quote's page. It is hidden, not deleted. */
export async function removeQuoteAction(quoteId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeQuote(actor, requireQuoteId(quoteId, goneSentence("quote"))));
}

/** "Restore" in the "Removed" fold, or on a removed quote's page. */
export async function restoreQuoteAction(quoteId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreQuote(actor, requireQuoteId(quoteId, goneSentence("quote"))));
}
