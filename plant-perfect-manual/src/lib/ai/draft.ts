import { randomUUID } from "node:crypto";
import { asUser } from "@/db/client";
import { aiActions } from "@/db/schema";
import { loadDiscussion } from "../notes";
import { latestVersionRow } from "../official";
import { type Actor, AppError, aiActorFor, assertCan } from "../permissions";
import { createProposalIn } from "../proposals";
import { EMPTY_DOC, type RichDoc, docToText, textToDoc } from "../richtext";
import { findNode, isUuid, loadTree } from "../sections";
import { loadSettings } from "../settings";
import { blocksToDoc, docToBlocks } from "./blocks";
import { AI_DEADLINES, aiFromEnvironment, askValidated, logAiFailure } from "./client";
import { type Ai, AiUnavailable, type DraftAnswer, type DraftInput, validateDraft } from "./shapes";
import { AI_KEY_NOT_ACCEPTED } from "./sort";

/**
 * "Draft with AI" on a section page (Phase 5).
 *
 * The AI writes a draft of the section's official text from the notes in
 * its Discussion. The draft is saved as an open proposal and nothing else:
 * the official text is not touched, and nothing is official until the
 * usual approval. The proposal is in the name of the person who pressed,
 * marked as made by the AI, and carries nobody's approval, theirs
 * included: pressing the button is not having read the draft.
 */

/** At most this many notes are sent, whole notes only, up to this many characters in all. */
export const DRAFT_NOTES_SENT = 50;
export const DRAFT_CHARS_SENT = 30_000;

export const AI_IS_OFF = "AI is switched off, so nothing was done.";
export const NOTHING_TO_DRAFT_FROM = "There is nothing in the discussion to draft from yet.";
export const DRAFT_CANNOT_KEEP =
  "This section's official text has a table, a picture, a link or a checkbox, which a draft cannot keep. Use Propose a change instead.";
export const DRAFT_FAILED = "The AI could not write a draft just now. Nothing was changed. Try again later.";
const SECTION_GONE = "That section no longer exists. It may have been archived.";

type Options = {
  /** For tests: the AI to ask in place of the one the environment provides. AI must still be on in Settings. */
  ai?: Ai;
  deadlineMs?: number;
};

/** Why a section's official text cannot be drafted by the AI right now, in words; null when it can. (Read only: sends nothing.) */
export function draftRefusal(official: RichDoc | null, discussionNotes: number): string | null {
  if (docToBlocks(official ?? EMPTY_DOC) === null) return DRAFT_CANNOT_KEEP;
  if (discussionNotes === 0) return NOTHING_TO_DRAFT_FROM;
  return null;
}

/** Hands back the id of the proposal that holds the draft. Refuses in a sentence a person can read; whatever happens, nothing official changes. */
export async function draftOfficialWithAi(actor: Actor, sectionId: string, options: Options = {}): Promise<{ proposalId: string }> {
  assertCan(actor, "propose");
  assertCan(actor, "approve");
  if (!isUuid(sectionId)) throw new AppError(SECTION_GONE);

  const read = await asUser(actor.id, async (tx) => {
    if (!(await loadSettings(tx)).aiOn) return null;
    const tree = await loadTree(tx);
    const node = findNode(tree, sectionId);
    if (!node) throw new AppError(SECTION_GONE);
    const current = await latestVersionRow(tx, sectionId);
    const official = (current?.content as RichDoc | undefined) ?? null;
    const blocks = docToBlocks(official ?? EMPTY_DOC);
    if (blocks === null) throw new AppError(DRAFT_CANNOT_KEEP);
    // The newest notes first, whole notes only: a note that no longer fits is left out, never cut.
    const sent: { id: string; text: string; written_by: string; day: string }[] = [];
    let chars = 0;
    for (const note of await loadDiscussion(tx, tree, sectionId, { order: "newest" })) {
      if (sent.length >= DRAFT_NOTES_SENT) break;
      const text = docToText(note.body);
      if (text.trim() === "" || chars + text.length > DRAFT_CHARS_SENT) continue;
      chars += text.length;
      sent.push({ id: note.id, text, written_by: note.authorName, day: note.logDate });
    }
    if (sent.length === 0) throw new AppError(NOTHING_TO_DRAFT_FROM);
    const input: DraftInput = {
      section: { number: node.number, name: node.title },
      // (Official text with nothing in it goes as no blocks at all.)
      official_text: blocks.every((block) => block.text === "") ? [] : blocks,
      discussion: sent.map(({ text, written_by, day }) => ({ text, written_by, day })),
    };
    return { input, baseVersionId: current?.id ?? null, noteIds: sent.map((note) => note.id), label: `${node.number} ${node.title}` };
  });
  const ai = options.ai ?? aiFromEnvironment();
  if (!read || !ai) throw new AppError(AI_IS_OFF);

  // No transaction is open while the service is asked.
  let answer: { value: DraftAnswer; model: string };
  try {
    answer = await askValidated(
      options.deadlineMs ?? AI_DEADLINES.draftOfficial,
      (signal) => ai.draftOfficial(read.input, signal),
      (json) => validateDraft(json, read.input),
    );
  } catch (error) {
    const reason = error instanceof AiUnavailable ? error.reason : "service";
    logAiFailure("drafting", reason);
    throw new AppError(reason === "key" ? AI_KEY_NOT_ACCEPTED : DRAFT_FAILED);
  }

  return asUser(actor.id, async (tx) => {
    // Switched off while the AI was writing: off means off, so the draft is dropped.
    if (!(await loadSettings(tx)).aiOn) throw new AppError(AI_IS_OFF);
    const now = new Date();
    const actionId = randomUUID();
    const why = answer.value.why.trim();
    // The same rule function a person's own proposal goes through: it refuses
    // when the official text changed while the AI was writing.
    const proposalId = await createProposalIn(
      tx,
      aiActorFor(actor),
      {
        kind: "official_text",
        sectionId,
        title: answer.value.title,
        description: why === "" ? null : textToDoc(answer.value.why),
        proposedOfficial: blocksToDoc(answer.value.official_text),
        baseVersionId: read.baseVersionId,
        noteIds: read.noteIds,
      },
      { now, aiActionId: actionId, aiFromNoteId: null },
    );
    await tx.insert(aiActions).values({
      id: actionId,
      kind: "proposal",
      noteId: null,
      sectionId,
      proposalId,
      detail: {},
      summary: `Drafted official text for ${read.label} from the discussion`,
      model: answer.model,
      createdAt: now,
      createdBy: actor.id,
    });
    return { proposalId };
  });
}
