import { asUser } from "@/db/client";
import { loadStoredDocument } from "../documents";
import { fileStore } from "../files";
import { type Actor, assertCan } from "../permissions";
import { DOC_KIND_WORDS, type DocKind } from "../record-fields";
import { flattenTree, isUuid, loadTree } from "../sections";
import { loadSettings } from "../settings";
import { AI_DEADLINES, aiFromEnvironment, askValidated, logAiFailure } from "./client";
import { type Ai, AiUnavailable, type UploadAnswer, type UploadInput, validateUpload } from "./shapes";

/**
 * The assist on upload (Phase 5): after a file was uploaded on the
 * Documents page, the AI may suggest one section to link it to, and may
 * say that it looks like a quote.
 *
 * Nothing is saved here and nothing is filled in. The suggestion is shown
 * under the uploaded file; a person presses "Link it" (the existing rule
 * for linking a document to a section, in their name) or opens the new
 * quote form themselves. A failure, a time-out or AI being off gives no
 * suggestion at all: the upload is already saved either way.
 *
 * This is the one job that sends a whole file, and whatever stands in it.
 */

/** A file larger than this is not sent; only its name is. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const MEDIA_TYPES: Partial<Record<DocKind, NonNullable<UploadInput["attachment"]>["mediaType"]>> = {
  pdf: "application/pdf",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export type UploadSuggestion = {
  /** The section the AI would link the file to, or null. */
  section: { id: string; label: string } | null;
  looksLikeQuote: boolean;
};

type Options = {
  /** For tests: the AI to ask in place of the one the environment provides. AI must still be on in Settings. */
  ai?: Ai;
  deadlineMs?: number;
};

async function readWhole(key: string): Promise<Buffer> {
  const reader = (await fileStore().open(key)).getReader();
  const chunks: Uint8Array[] = [];
  for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value);
  return Buffer.concat(chunks);
}

/** What the AI suggests for this document, or null: nothing to suggest, AI off, or it could not be asked. Never throws for anything the AI does. */
export async function suggestForDocument(actor: Actor, documentId: string, options: Options = {}): Promise<UploadSuggestion | null> {
  assertCan(actor, "manage_records");
  if (!isUuid(documentId)) return null;
  const read = await asUser(actor.id, async (tx) => {
    if (!(await loadSettings(tx)).aiOn) return null;
    const stored = await loadStoredDocument(tx, documentId);
    if (!stored || stored.removedAt) return null;
    return { stored, sections: flattenTree(await loadTree(tx)).map((node) => ({ id: node.id, number: node.number, name: node.title })) };
  });
  const ai = options.ai ?? aiFromEnvironment();
  if (!read || !ai) return null;

  let answer: { value: UploadAnswer };
  try {
    const mediaType = MEDIA_TYPES[read.stored.kind];
    const attachment =
      mediaType && read.stored.sizeBytes <= MAX_ATTACHMENT_BYTES
        ? { mediaType, base64: (await readWhole(read.stored.storageKey)).toString("base64") }
        : null;
    const input: UploadInput = {
      file: { name: read.stored.name, kind: DOC_KIND_WORDS[read.stored.kind] },
      sections: read.sections,
      attachment,
    };
    answer = await askValidated(
      options.deadlineMs ?? AI_DEADLINES.lookAtUpload,
      (signal) => ai.lookAtUpload(input, signal),
      (json) => validateUpload(json, input),
    );
  } catch (error) {
    logAiFailure("upload", error instanceof AiUnavailable ? error.reason : "service");
    return null;
  }
  const section = read.sections.find((one) => one.id === answer.value.section);
  if (!section && !answer.value.looks_like_quote) return null;
  return {
    section: section ? { id: section.id, label: `${section.number} ${section.name}` } : null,
    looksLikeQuote: answer.value.looks_like_quote,
  };
}
