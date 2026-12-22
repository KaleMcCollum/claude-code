import { asc, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { documents } from "@/db/schema";
import { type Actor, AppError, can } from "./permissions";
import { isTextPictureKind } from "./record-fields";
import { type RichDoc, pictureIds } from "./richtext";

/**
 * Pictures inside text (Phase 4, slice 5).
 *
 * A picture in a text is a document of the library, named in the text by
 * its id and nothing else (`richtext.ts`). There is no table that says
 * which text shows which document: the stored text is the one record of
 * that, and this file reads it. A link row saying the same would be a
 * second record of one fact, and could disagree with the text.
 *
 * Two rules live here:
 *  - `checkPictures`: every save of a text that may hold pictures asks it,
 *    inside its own transaction, before it writes. A picture that is new
 *    to the text has to be a picture in Documents that is not removed, and
 *    only someone who may manage records can put one in.
 *  - `textUsesOf` (in `text-picture-uses.ts`, which names proposals and
 *    notes and so cannot be imported by their rules): every stored text
 *    that shows a document. A document
 *    that any text shows, now or in an earlier version, cannot be removed
 *    (`removeDocument`), so a picture in text always shows, to everyone
 *    who can read the text.
 */

export const NO_PERMISSION_FOR_PICTURES = "You don't have permission to add pictures. Take the picture out, then save again.";
export const PICTURE_NOT_IN_DOCUMENTS =
  "A picture in this text is not in Documents, so nothing was saved. Take that picture out and add it again.";
export const PICTURE_WAS_REMOVED =
  "A picture in this text was removed from Documents, so nothing was saved. Take that picture out, or restore it in Documents, then save again.";
export const PICTURE_IS_ANOTHER_KIND =
  "A picture in this text is a file that cannot be shown inside text, so nothing was saved. Take that picture out, then save again.";

/**
 * Check the pictures of a text that is about to be saved. Call it inside
 * the save's own transaction, before the write.
 *
 * `alreadyThere`: the stored text this save replaces or starts from (a
 * note's current wording; for official text and a proposal, the section's
 * current official text and, on an edit, the proposal's text as it is).
 * A picture that is in one of them is kept with no further question: a
 * document that a stored text shows cannot have been removed.
 *
 * Every other picture is new to the text. The person has to be allowed to
 * manage records, and the document has to be there, not removed, and one
 * of the three kinds of picture. Its row is held until the save is done,
 * so that a Remove pressed in the same moment either comes first (and the
 * save is refused) or comes after (and finds the picture in the text).
 */
export async function checkPictures(tx: Tx, actor: Actor, doc: RichDoc, alreadyThere: (RichDoc | null | undefined)[]): Promise<void> {
  const known = new Set(alreadyThere.flatMap((text) => pictureIds(text)));
  // In id order: two saves that add the same pictures hold them in the same order.
  const added = pictureIds(doc)
    .filter((id) => !known.has(id))
    .sort();
  if (added.length === 0) return;
  if (!can(actor, "manage_records")) throw new AppError(NO_PERMISSION_FOR_PICTURES);
  const rows = await tx
    .select({ id: documents.id, kind: documents.kind, removedAt: documents.removedAt })
    .from(documents)
    .where(inArray(documents.id, added))
    .orderBy(asc(documents.id))
    .for("update");
  const found = new Map(rows.map((row) => [row.id, row]));
  if (added.some((id) => !found.has(id))) throw new AppError(PICTURE_NOT_IN_DOCUMENTS);
  if (rows.some((row) => row.removedAt !== null)) throw new AppError(PICTURE_WAS_REMOVED);
  if (rows.some((row) => !isTextPictureKind(row.kind))) throw new AppError(PICTURE_IS_ANOTHER_KIND);
}

