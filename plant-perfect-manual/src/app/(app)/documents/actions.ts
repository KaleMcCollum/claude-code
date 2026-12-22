"use server";

import { asUser } from "@/db/client";
import { type ActionResult, redrawFormPage, runAction } from "@/lib/actions";
import {
  type DocumentInput,
  type UploadStart,
  editDocument,
  linkDocumentToRecord,
  linkDocumentToSection,
  loadDocument,
  recordDocument,
  removeDocument,
  renameDocument,
  restoreDocument,
  startUpload,
  takeOffDocument,
} from "@/lib/documents";
import { type Actor, AppError } from "@/lib/permissions";
import { FORM_UNREADABLE, canEditRecord, goneSentence, goneWhileEditing } from "@/lib/records";
import { isUuid } from "@/lib/sections";

// Everything arriving here comes from a browser, so every value is checked
// before use. The rules in src/lib/documents.ts check the person's
// permission again and every value, and the database checks a third time.
//
// A file comes in in two steps (see src/lib/documents.ts): the browser asks
// `startUploadAction` where to send the bytes, sends them there, and then
// calls `recordDocumentAction`. How the bytes travel is known to one piece
// in the browser (src/components/records/upload.ts) and to the upload
// route; no page ever builds an address for a file's bytes itself.
//
// The Edit form of a document holds typed fields in the open page. So
// nothing `editDocumentAction` answers with asks for a reload, and a
// refused press has the form's page drawn again in place
// (`redrawFormPage`). tests/document-forms.test.ts walks every refusal.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireDocumentId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(notFound);
  return value;
}

/**
 * The first step of an upload ("Upload" in the library, "Add file" on a
 * record's page). Hands back where the browser sends the bytes of one
 * file: `{ key, url, method, headers, maxBytes }`. One call per file.
 */
export async function startUploadAction(): Promise<ActionResult<UploadStart>> {
  return runAction<UploadStart>(async (actor) => ({ data: await startUpload(actor) }));
}

/**
 * The second step, once the bytes have been sent. `file` is
 *   { key: the key `startUploadAction` handed out,
 *     name: the file's own name,
 *     businessTag: "garden_center" | "coffee_shop" | "both" | "" (leave it
 *       out, and a file added on a record takes that record's business),
 *     attachTo: { kind: "note" | "quote" | "payment" | "proposal", id }
 *       when the file was added on a record's page (leave it out in the
 *       library) }
 * Hands back the new document's id. Nothing else about the file is read
 * from here: its size and what kind of file it is come from the file as
 * it was stored.
 */
export async function recordDocumentAction(file: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const sent = isRecord(file) ? file : {};
    const { id } = await recordDocument(actor, { key: sent.key, name: sent.name, businessTag: sent.businessTag, attachTo: sent.attachTo, forText: sent.forText });
    return { data: { id } };
  });
}

/**
 * A new name typed into a document's row in the library, right after it
 * was sent or later. The last name wins. Hands back the name as it is kept
 * now (`data.name`), for the row it was typed in.
 */
export async function renameDocumentAction(documentId: unknown, name: unknown): Promise<ActionResult<{ name: string }>> {
  return runAction<{ name: string }>(async (actor) => {
    const result = await renameDocument(actor, requireDocumentId(documentId, goneSentence("document")), name);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { name: result.name } };
  });
}

/** Would the Edit page of this document still show its form? The page asks `canEditRecord` too. */
function editFormStillShown(documentId: unknown) {
  return async (actor: Actor): Promise<boolean> => {
    if (typeof documentId !== "string") return false;
    return asUser(actor.id, async (tx) => canEditRecord(actor, await loadDocument(tx, documentId)));
  };
}

/**
 * "Save" on a document's Edit form: `form` is
 *   { name: what was typed (text),
 *     businessTag: "garden_center" | "coffee_shop" | "both" | "" }
 * and `seen` the value the edit page handed the form (the time the
 * document was last changed, `updatedAt.toISOString()`), read from the
 * form's prop at the moment of sending. When someone else changed the
 * document meanwhile the press is refused, the page is drawn again, and
 * the same press sent once more replaces their changes.
 */
export async function editDocumentAction(
  documentId: unknown,
  form: unknown,
  seen: unknown,
): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const id = requireDocumentId(documentId, goneWhileEditing("document"));
    if (!isRecord(form)) throw new AppError(FORM_UNREADABLE);
    const input: DocumentInput = { name: form.name, businessTag: form.businessTag };
    const result = await editDocument(actor, id, input, seen);
    return { message: result.changed ? "Saved." : "No changes to save.", data: { id } };
  }, redrawFormPage(editFormStillShown(documentId)));
}

/** "Link" beside the section box on a document's page: one more manual section for this document. */
export async function linkDocumentToSectionAction(documentId: unknown, sectionId: unknown): Promise<ActionResult> {
  return runAction((actor) => linkDocumentToSection(actor, requireDocumentId(documentId, goneSentence("document")), sectionId));
}

/**
 * "Choose from Documents" on a record: put a document that is already in
 * the library on a note, a quote, a payment or a proposal. `documentId` is
 * what the box of documents shows (`listDocumentChoices`; empty when none
 * is chosen), `attachTo` is `{ kind, id }` of the record, as an upload on
 * that record sends it.
 */
export async function linkDocumentToRecordAction(documentId: unknown, attachTo: unknown): Promise<ActionResult> {
  return runAction((actor) => linkDocumentToRecord(actor, documentId, attachTo));
}

/**
 * "Take off", on a document's page (a section, or a record it is attached
 * to) and on a record's page (a file). `linkId` is the `linkId` the
 * reader handed out with that section, record or file.
 */
export async function takeOffDocumentAction(linkId: unknown): Promise<ActionResult> {
  return runAction((actor) => takeOffDocument(actor, linkId));
}

/** "Remove" on a document's page. It is hidden, not deleted, and its file is kept. */
export async function removeDocumentAction(documentId: unknown): Promise<ActionResult> {
  return runAction((actor) => removeDocument(actor, requireDocumentId(documentId, goneSentence("document"))));
}

/** "Restore" in the "Removed" fold, or on a removed document's page. */
export async function restoreDocumentAction(documentId: unknown): Promise<ActionResult> {
  return runAction((actor) => restoreDocument(actor, requireDocumentId(documentId, goneSentence("document"))));
}
