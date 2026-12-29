import type { Tx } from "@/db/client";
import type { Actor } from "../permissions";
import { pictureIds } from "../richtext";
import { type ExportFileType, isExportFileType, loadExportLogo } from "../settings";
import { type ExportModel, loadExport, loadHandbookExport, readOnly, textsOf } from "./model";
import { buildPdf } from "./pdf";
import { loadPictureRows, prepareLogo, preparePictures } from "./pictures";
import { ExportProblem } from "./problems";
import { buildWord } from "./word";

/**
 * Exports (Phase 6): a section, a selection of sections, or a saved
 * handbook, as a Word file or a PDF, made here on the server.
 *
 * Three rules hold for every export:
 *  - The words in the file are the stored words, exactly (`blocks.ts`).
 *  - An export changes nothing. Everything is read in one transaction the
 *    database is told is read only (`readOnly`), and nothing is written
 *    before or after it: no activity line, no setting, no "last exported".
 *  - Official text only, unless the person ticked "include discussion" for
 *    this one export. A handbook never has discussion.
 */

export type ExportFile = { bytes: Buffer; fileName: string; contentType: string };

const KINDS: Record<ExportFileType, { ending: string; contentType: string }> = {
  word: { ending: "docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  pdf: { ending: "pdf", contentType: "application/pdf" },
};

async function make(actor: Actor, format: unknown, load: (tx: Tx) => Promise<ExportModel>): Promise<ExportFile> {
  if (!isExportFileType(format)) throw new ExportProblem("failed");
  // Everything from the database is read here, in one read-only transaction...
  const read = await readOnly(actor, async (tx) => {
    const model = await load(tx);
    const ids = [...new Set(textsOf(model).flatMap((text) => pictureIds(text)))];
    return { model, ids, rows: await loadPictureRows(tx, ids), logo: (await loadExportLogo(tx)).picture };
  });
  // ...and the file work happens after it has closed.
  const pictures = await preparePictures(read.ids, read.rows);
  const logo = await prepareLogo(read.logo);
  const bytes = format === "word" ? await buildWord(read.model, pictures, logo) : await buildPdf(read.model, pictures, logo);
  return { bytes, fileName: `${read.model.fileBase}.${KINDS[format].ending}`, contentType: KINDS[format].contentType };
}

/**
 * Export the ticked sections. `discussion` is true only when the box was
 * ticked for this export: anything else means official text only.
 * (`now` exists for tests.)
 */
export async function exportSections(
  actor: Actor,
  input: { sectionIds: unknown; discussion?: unknown; format: unknown; now?: Date },
): Promise<ExportFile> {
  return make(actor, input.format, (tx) => loadExport(tx, actor, { sectionIds: input.sectionIds, discussion: input.discussion === true, now: input.now }));
}

/** Export a saved handbook as it is saved, with the manual's official text as it is now. */
export async function exportHandbook(actor: Actor, handbookId: unknown, format: unknown, now?: Date): Promise<ExportFile> {
  return make(actor, format, (tx) => loadHandbookExport(tx, actor, handbookId, now));
}
