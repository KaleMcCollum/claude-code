import { eq } from "drizzle-orm";
import { asUser } from "@/db/client";
import { notes } from "@/db/schema";
import { type Actor, AppError, assertCan } from "../permissions";
import { type RichDoc, isEmptyDoc, sanitizeDoc } from "../richtext";
import { findNode, isUuid, loadTree } from "../sections";
import { loadSettings } from "../settings";
import { blocksToDoc, docToBlocks } from "./blocks";
import { AI_DEADLINES, aiFromEnvironment, askValidated, logAiFailure } from "./client";
import { AI_IS_OFF } from "./draft";
import { type Ai, AiUnavailable, type Block, MAX_TEXT_CHARS, type WordingAnswer, type WordingInput, validateWording } from "./shapes";
import { AI_KEY_NOT_ACCEPTED } from "./sort";

/**
 * "Suggest wording" (Phase 5): on a note, for its author; and for the
 * proposed official text in the proposal form.
 *
 * Asking saves nothing and changes nothing. The suggestion is handed back
 * to be shown beside the person's own words; it only ever lands in a text
 * when that person takes it, as their own edit of their note (`editNote`
 * with `wordingByAi`) or in their own proposal (`aiAssisted`). There is no
 * row in `ai_actions`: the AI did nothing.
 */

export const WORDING_FAILED = "The AI could not suggest wording just now. Your words are unchanged.";
export const WORDING_CANNOT_KEEP =
  "This text has a table, a picture, a link or a checkbox, which a suggestion cannot keep. Your words are unchanged.";
export const WORDING_NOTHING = "There are no words to suggest wording for yet.";
export const WORDING_TOO_LONG = "This text is too long for a suggestion. Your words are unchanged.";
const NOTE_GONE = "That note could not be found. Reload the page and try again.";

type Options = {
  /** For tests: the AI to ask in place of the one the environment provides. AI must still be on in Settings. */
  ai?: Ai;
  deadlineMs?: number;
};

/** Whether "Suggest wording" is offered for this text at all: only when the form that travels can carry everything in it. */
export function canSuggestWordingFor(doc: RichDoc): boolean {
  const blocks = docToBlocks(doc);
  return blocks !== null && blocks.some((block) => block.text.trim() !== "");
}

function blocksOrRefuse(doc: RichDoc): Block[] {
  if (isEmptyDoc(doc)) throw new AppError(WORDING_NOTHING);
  const blocks = docToBlocks(doc);
  if (blocks === null) throw new AppError(WORDING_CANNOT_KEEP);
  if (blocks.every((block) => block.text.trim() === "")) throw new AppError(WORDING_NOTHING);
  if (blocks.reduce((sum, block) => sum + block.text.length, 0) > MAX_TEXT_CHARS) throw new AppError(WORDING_TOO_LONG);
  return blocks;
}

async function ask(ai: Ai | null, input: WordingInput, options: Options): Promise<RichDoc> {
  if (!ai) throw new AppError(AI_IS_OFF);
  let answer: { value: WordingAnswer };
  try {
    answer = await askValidated(
      options.deadlineMs ?? AI_DEADLINES.suggestWording,
      (signal) => ai.suggestWording(input, signal),
      (json) => validateWording(json, input),
    );
  } catch (error) {
    const reason = error instanceof AiUnavailable ? error.reason : "service";
    logAiFailure("wording", reason);
    throw new AppError(reason === "key" ? AI_KEY_NOT_ACCEPTED : WORDING_FAILED);
  }
  return blocksToDoc(answer.value.text);
}

/** A suggestion for the wording of a note, for its author only. Saves nothing. */
export async function suggestNoteWording(actor: Actor, noteId: string, options: Options = {}): Promise<{ suggestion: RichDoc }> {
  assertCan(actor, "write_notes");
  if (!isUuid(noteId)) throw new AppError(NOTE_GONE);
  const input = await asUser(actor.id, async (tx): Promise<WordingInput | null> => {
    const [note] = await tx.select().from(notes).where(eq(notes.id, noteId));
    if (!note || note.removedAt) throw new AppError(NOTE_GONE);
    if (note.createdBy !== actor.id) throw new AppError("Only the person who wrote a note can change its wording.");
    if (!(await loadSettings(tx)).aiOn) return null;
    return { text: blocksOrRefuse(note.body as RichDoc), section: null };
  });
  if (!input) throw new AppError(AI_IS_OFF);
  return { suggestion: await ask(options.ai ?? aiFromEnvironment(), input, options) };
}

/** A suggestion for the proposed official text typed in the proposal form, for someone who may use that form. Saves nothing. */
export async function suggestTextWording(
  actor: Actor,
  rawDoc: unknown,
  sectionId: string | null,
  options: Options = {},
): Promise<{ suggestion: RichDoc }> {
  assertCan(actor, "propose");
  const doc = sanitizeDoc(rawDoc, { pictures: true });
  const text = blocksOrRefuse(doc);
  const input = await asUser(actor.id, async (tx): Promise<WordingInput | null> => {
    if (!(await loadSettings(tx)).aiOn) return null;
    const node = sectionId && isUuid(sectionId) ? findNode(await loadTree(tx), sectionId) : null;
    return { text, section: node ? `${node.number} ${node.title}` : null };
  });
  if (!input) throw new AppError(AI_IS_OFF);
  return { suggestion: await ask(options.ai ?? aiFromEnvironment(), input, options) };
}
