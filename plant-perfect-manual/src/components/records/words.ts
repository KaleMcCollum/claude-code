import type { AttachKind, RecordsKind } from "@/lib/record-fields";

/**
 * The dot between two facts on one line ("Order by Dec 3 · Coffee Shop").
 * It is tied to the word before it with a space that does not break, so
 * that on a phone a line can end with the dot and never start with one.
 */
export const DOT = "\u00a0· ";

/**
 * The same dot for a piece that must stay whole on its line (a choice in a
 * row of choices): the dot without the space after it. The space goes
 * after the piece, where the line may break.
 */
export const TIED_DOT = "\u00a0·";

/** The same for a sentence that already has its dots (the quiet history line). */
export function tieDots(line: string): string {
  return line.split(" · ").join(DOT);
}

/**
 * The words on the link that starts a new record of each list: on the
 * list's own page, and on its home section's page. (A list of a later
 * slice gets its words here when it is built.)
 */
export const ADD_LABELS: Partial<Record<RecordsKind, string>> = {
  vendors: "Add vendor",
  orders: "Add order deadline",
  quotes: "Add quote",
  payments: "Add payment",
  timeline: "Add milestone",
};

/** What a record with files is called in a sentence about them. */
export const ATTACH_THING: Record<AttachKind, string> = {
  note: "note",
  quote: "quote",
  payment: "payment",
  proposal: "proposal",
};

/**
 * Asked in place before a file is taken off a note, a quote, a payment or
 * a proposal. (It asks first because a file gets onto a record only by
 * being added there: taking it off cannot be undone with one press.)
 */
export function takeOffQuestion(name: string, kind: AttachKind): string {
  return `Take "${name}" off this ${ATTACH_THING[kind]}? The file stays in Documents. To have it here again, it has to be added again.`;
}

/** The two answers to that question. */
export const TAKE_OFF_ANSWERS = { yes: "Take off", no: "Keep it" } as const;
