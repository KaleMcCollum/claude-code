import { AppError } from "../permissions";

/**
 * Why an export was not made. Each has one fixed sentence; the Export page
 * shows it by its code (the code travels in the address, the sentence
 * never does). Nothing was changed in any of these cases: an export cannot
 * change anything.
 */
export const EXPORT_PROBLEMS = {
  none: "Tick at least one section.",
  gone: "One of those sections is no longer in the manual. Tick again, then press Export.",
  too_many: "That is more than 200 sections in one file. Export it in two parts.",
  failed: "The file could not be made. Nothing in the manual was changed. Try again.",
  /** A handbook whose parts are all gone or without official text. */
  nothing: "None of this handbook's parts can be exported right now: each is no longer in the manual or has no official text. Press Edit to choose its parts again.",
  /** A handbook that is not there, or was removed. */
  no_handbook: "That handbook could not be found. It may have been removed.",
} as const;

export type ExportProblemCode = keyof typeof EXPORT_PROBLEMS | "character";

/** The most parts one file may hold. */
export const MAX_PARTS = 200;

/** The sentence for a character neither font of a PDF made here can draw. */
export function characterSentence(where: string, character: string): string {
  return `A PDF can't be made, because "${where}" has a character a PDF made here cannot draw: "${character}". Export to Word instead. Word keeps every character.`;
}

export class ExportProblem extends AppError {
  constructor(
    readonly code: ExportProblemCode,
    /**
     * For `character`: the part ("2.1 Wages"), the character itself and,
     * when it is in a part (not in a handbook's title), that section's id.
     */
    readonly detail?: { where: string; character: string; sectionId?: string },
  ) {
    super(code === "character" ? characterSentence(detail?.where ?? "", detail?.character ?? "") : EXPORT_PROBLEMS[code]);
    this.name = "ExportProblem";
  }
}

export function isExportProblemCode(value: unknown): value is ExportProblemCode {
  return typeof value === "string" && (value === "character" || Object.hasOwn(EXPORT_PROBLEMS, value));
}
