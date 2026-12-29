import type { PartOption } from "@/components/export/HandbookForm";
import type { HandbookPart, PartChoice } from "@/lib/handbooks";

// What the two handbook form pages hand the form: the sections that can be
// chosen, and the saved parts that are no longer among them.

const NO_TEXT = "no official text yet";
const GONE = "no longer in the manual";

/** Every section in use, as the form's box of choices shows it. */
export function partOptions(choices: PartChoice[]): PartOption[] {
  return choices.map((choice) => ({
    id: choice.id,
    label: `${choice.number} ${choice.title}`,
    depth: choice.depth,
    cannot: choice.hasText ? null : NO_TEXT,
  }));
}

/** The saved parts that are no longer in the manual, by their names, so the form can show what to take out. */
export function goneParts(parts: HandbookPart[]): PartOption[] {
  return parts.filter((part) => part.state === "gone").map((part) => ({ id: part.sectionId, label: part.title, depth: 1, cannot: GONE }));
}
