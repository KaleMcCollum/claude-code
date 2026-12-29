"use server";

import { type ActionResult, runAction } from "@/lib/actions";
import { draftOfficialWithAi } from "@/lib/ai/draft";
import { sortBatchWords, sortUnsortedWithAi } from "@/lib/ai/sort";
import { undoAiAction } from "@/lib/ai/undo";
import { type UploadSuggestion, suggestForDocument } from "@/lib/ai/upload";
import { suggestNoteWording, suggestTextWording } from "@/lib/ai/wording";
import { editNote } from "@/lib/notes";
import { AppError } from "@/lib/permissions";
import type { RichDoc } from "@/lib/richtext";
import { isUuid } from "@/lib/sections";

// The buttons of the AI features (Phase 5). Everything arriving here comes
// from a browser, so every value is checked before use, and each rule
// function checks the person's permission again. Nothing here talks to the
// AI service itself: that is src/lib/ai/client.ts, reached only through the
// rule functions, on the server. No answer from here ever holds the key.

const UNREADABLE = "That could not be read. Reload the page and try again.";

function requireId(value: unknown, missing = UNREADABLE): string {
  if (typeof value !== "string" || !isUuid(value)) throw new AppError(missing);
  return value;
}

function requireDoc(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("That text could not be read. Please try again.");
  }
  return value as Record<string, unknown>;
}

/** "Sort with AI" on Today and on the Daily Log page: the oldest unsorted notes, ten at a press. */
export async function sortWithAiAction(): Promise<ActionResult> {
  return runAction(async (actor) => {
    const result = await sortUnsortedWithAi(actor);
    const words = sortBatchWords(result);
    // Nothing was sorted at all: said as a refusal, so it stands out.
    if (result.off || result.failure) throw new AppError(words);
    return words;
  });
}

/** "Undo" on something the AI did. Owners only. The answer says what happened, in a sentence. */
export async function undoAiActionAction(actionId: unknown): Promise<ActionResult> {
  return runAction(async (actor) => (await undoAiAction(actor, requireId(actionId, "That AI action could not be found. Reload the page."))).words);
}

/** "Draft with AI" on a section page. Hands back the proposal that holds the draft. */
export async function draftWithAiAction(sectionId: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction<{ id: string }>(async (actor) => {
    const { proposalId } = await draftOfficialWithAi(actor, requireId(sectionId, "That section could not be found. Reload the page and try again."));
    return { data: { id: proposalId } };
  });
}

/** "Suggest wording" on a note, for its author. Saves nothing: hands back the suggestion to show beside their words. */
export async function suggestNoteWordingAction(noteId: unknown): Promise<ActionResult<{ suggestion: RichDoc }>> {
  return runAction<{ suggestion: RichDoc }>(async (actor) => ({
    data: await suggestNoteWording(actor, requireId(noteId, "That note could not be found. Reload the page and try again.")),
  }));
}

/**
 * "Use this wording", or Save after "Change it first": the author's own
 * edit of their note, with the text they chose. The earlier wording is kept
 * as for any edit, and the note is marked "wording suggested by AI".
 */
export async function takeNoteWordingAction(noteId: unknown, doc: unknown): Promise<ActionResult> {
  return runAction(async (actor) => {
    await editNote(actor, requireId(noteId, "That note could not be found. Reload the page and try again."), requireDoc(doc), { wordingByAi: true });
  });
}

/** "Suggest wording" under the proposed official text of the proposal form. Saves nothing. */
export async function suggestTextWordingAction(doc: unknown, sectionId: unknown): Promise<ActionResult<{ suggestion: RichDoc }>> {
  return runAction<{ suggestion: RichDoc }>(async (actor) => ({
    data: await suggestTextWording(actor, requireDoc(doc), typeof sectionId === "string" && isUuid(sectionId) ? sectionId : null),
  }));
}

/** After an upload on the Documents page: what the AI suggests for the file, or nothing. Saves nothing. */
export async function suggestForDocumentAction(documentId: unknown): Promise<ActionResult<{ suggestion: UploadSuggestion | null }>> {
  return runAction<{ suggestion: UploadSuggestion | null }>(async (actor) => ({
    data: { suggestion: typeof documentId === "string" ? await suggestForDocument(actor, documentId) : null },
  }));
}
