"use client";

import { createContext, useContext } from "react";
import { type PicturePlace, picturesSetting } from "@/lib/record-fields";

/**
 * Whether the signed-in person may put pictures into text: whoever may
 * manage records (Owners), because a picture in a text is a document of
 * the library. The app's layout says it once, from the person's
 * permissions, around every signed-in page; the pieces that open an editor
 * for notes, comments, official text and a proposal's text read it here
 * and hand the editor its `pictures` setting. (The notes of an operations
 * record take no pictures and never ask.)
 */
const MayAddPicturesContext = createContext<boolean>(false);

export function MayAddPictures({ allowed, children }: { allowed: boolean; children: React.ReactNode }) {
  return <MayAddPicturesContext.Provider value={allowed}>{children}</MayAddPicturesContext.Provider>;
}

/**
 * What an editor in a place that takes pictures is told (the decision itself
 * is `picturesSetting` in `record-fields.ts`, where it is tested):
 *  - `"add"` for someone who may add pictures;
 *  - `"keep"` for anyone else in an editor that opens on stored text (a
 *    note being edited, official text, a proposal's text): the pictures in
 *    it stay, and can be taken out, but none can be added. No role the app
 *    ships with gets here today (an Advisor edits none of those); it is
 *    there so that a role added later cannot silently lose the pictures of
 *    a text it saves;
 *  - nothing for anyone else in an editor that starts empty (a comment, a
 *    new note): a pasted picture is dropped and the words are kept.
 */
export function usePicturesFor(place: PicturePlace): "add" | "keep" | undefined {
  return picturesSetting(useContext(MayAddPicturesContext), place);
}
