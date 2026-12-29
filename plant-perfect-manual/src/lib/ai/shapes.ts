import { BUSINESS_TAGS, type BusinessTag } from "../business";
import { checkProposalTitle } from "../proposals";
import { NAME_MAX, TODO_LABELS } from "../record-fields";
import { cleanLine, parseDay } from "../records";
import { MAX_DEPTH, checkSectionTitle } from "../sections";

/**
 * What goes to the AI and what is accepted back (Phase 5).
 *
 * Every job sends one small JSON object and asks for one JSON object back,
 * in a fixed shape. Nothing the AI answers is trusted: each answer goes
 * through its validator here, which checks every field and every id
 * against what was sent, and hands back either the checked answer or null.
 * One wrong field throws the whole answer away.
 *
 * This file touches no database and no service.
 */

// ------------------------------------------------------------ the interface

/** Why the AI gave no usable answer. Never holds any of the text that was sent. */
export type AiFailure =
  /** The service did not accept the key. */
  | "key"
  /** The service could not be reached, or answered with an error. */
  | "connection"
  | "busy"
  | "service"
  /** The job's deadline passed. */
  | "timeout"
  /** The model declined, or its answer was cut off. */
  | "refusal"
  | "cut_off"
  /** The answer was not valid JSON, or broke the shape that was asked for. */
  | "invalid";

/** Thrown by every `Ai` job when there is no usable answer. `again`: a second ask can cure it. */
export class AiUnavailable extends Error {
  readonly reason: AiFailure;
  readonly again: boolean;
  constructor(reason: AiFailure, again = false) {
    super(`The AI gave no usable answer (${reason})`);
    this.name = "AiUnavailable";
    this.reason = reason;
    this.again = again;
  }
}

/** The model's parsed JSON, not yet trusted, and the model that answered. */
export type AiAnswer = { json: unknown; model: string };

/**
 * The one door to the AI service. The real client (`client.ts`) and the
 * stand-in for tests (`fake.ts`) both implement it; everything else talks
 * to this. Each job throws `AiUnavailable` on any failure.
 */
export interface Ai {
  sortNote(input: SortInput, signal: AbortSignal): Promise<AiAnswer>;
  draftOfficial(input: DraftInput, signal: AbortSignal): Promise<AiAnswer>;
  suggestWording(input: WordingInput, signal: AbortSignal): Promise<AiAnswer>;
  lookAtUpload(input: UploadInput, signal: AbortSignal): Promise<AiAnswer>;
}

// ----------------------------------------------------------------- blocks

/**
 * The one form rich text travels in, both ways (`blocks.ts`): a list of
 * plain blocks. A heading is a middle-sized one unless it says otherwise.
 */
export const BLOCK_KINDS = ["heading", "heading_large", "heading_small", "paragraph", "bullet", "numbered"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export type Block = { kind: BlockKind; text: string };

export const MAX_BLOCKS = 200;
export const MAX_TEXT_CHARS = 20_000;

// ----------------------------------------------------------------- inputs

export type SortInput = {
  note: { text: string; written_by: string; day: string };
  sections: { id: string; number: string; name: string; parent: string | null }[];
  people: { id: string; name: string }[];
  open_todos: string[];
  open_proposals: string[];
};

export type DraftInput = {
  section: { number: string; name: string };
  official_text: Block[];
  discussion: { text: string; written_by: string; day: string }[];
};

export type WordingInput = { text: Block[]; section: string | null };

export type UploadInput = {
  file: { name: string; kind: string };
  sections: { id: string; number: string; name: string }[];
  /** The file itself, when it is one the AI can look at; otherwise only its name is sent. */
  attachment: { mediaType: "application/pdf" | "image/jpeg" | "image/png" | "image/webp"; base64: string } | null;
};

// ---------------------------------------------------------------- answers

export const MAX_SORT_SECTIONS = 3;
export const MAX_SORT_TODOS = 3;
export const MAX_DECISION_LINE = 300;
export const MAX_WHY_CHARS = 2000;

export type SortAnswer = {
  sections: string[];
  business: BusinessTag | null;
  todos: { title: string; assigned_to: string | null; due_date: string | null; section: string | null }[];
  new_section: { parent: string | null; title: string } | null;
  decision: { section: string; title: string; line: string } | null;
};

export type DraftAnswer = { title: string; official_text: Block[]; why: string };
export type WordingAnswer = { text: Block[] };
export type UploadAnswer = { section: string | null; looks_like_quote: boolean };

// ---------------------------------------------------------------- schemas

const STRING = { type: "string" } as const;
const STRING_OR_NULL = { type: ["string", "null"] } as const;

function object(properties: Record<string, unknown>) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false } as const;
}

function orNull(schema: unknown) {
  return { anyOf: [schema, { type: "null" }] } as const;
}

const BLOCKS_SCHEMA = {
  type: "array",
  items: object({ kind: { type: "string", enum: [...BLOCK_KINDS] }, text: STRING }),
} as const;

/** What the service is told to answer with (every key required, no others allowed). Limits are checked by the validators. */
export const SORT_SCHEMA = object({
  sections: { type: "array", items: STRING },
  business: orNull({ type: "string", enum: [...BUSINESS_TAGS] }),
  todos: {
    type: "array",
    items: object({ title: STRING, assigned_to: STRING_OR_NULL, due_date: STRING_OR_NULL, section: STRING_OR_NULL }),
  },
  new_section: orNull(object({ parent: STRING_OR_NULL, title: STRING })),
  decision: orNull(object({ section: STRING, title: STRING, line: STRING })),
});

export const DRAFT_SCHEMA = object({ title: STRING, official_text: BLOCKS_SCHEMA, why: STRING });
export const WORDING_SCHEMA = object({ text: BLOCKS_SCHEMA });
export const UPLOAD_SCHEMA = object({ section: STRING_OR_NULL, looks_like_quote: { type: "boolean" } });

// ------------------------------------------------------------- validators

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with exactly these keys: none missing, none extra. */
function exactly(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const found = Object.keys(value);
  return found.length === keys.length && keys.every((key) => key in value) ? value : null;
}

/** Runs a check of the app's own rules (they refuse by throwing); a refusal is "not valid". */
function passes<T>(check: () => T): T | null {
  try {
    return check();
  } catch {
    return null;
  }
}

/** A character the database cannot store, or that has no place in a text: NUL, a carriage return, half of a two-part character. */
const UNSTORABLE = /\u0000|\r|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function sameKey(text: string): string {
  return text.toLowerCase();
}

/**
 * Check an answer to "sort this note" against what was sent. Null unless
 * every field is right: every section and person is one that was sent,
 * dates are real days not before the note's day, names pass the app's own
 * rules for them, nothing is named twice.
 */
export function validateSort(json: unknown, input: SortInput): SortAnswer | null {
  const answer = exactly(json, ["sections", "business", "todos", "new_section", "decision"]);
  if (!answer) return null;
  const sectionIds = new Set(input.sections.map((section) => section.id));
  const personIds = new Set(input.people.map((person) => person.id));
  const isSection = (value: unknown): value is string => typeof value === "string" && sectionIds.has(value);

  if (!Array.isArray(answer.sections) || answer.sections.length > MAX_SORT_SECTIONS) return null;
  if (!answer.sections.every(isSection)) return null;
  if (new Set(answer.sections).size !== answer.sections.length) return null;
  const sections = answer.sections as string[];

  const business = answer.business;
  if (business !== null && !(BUSINESS_TAGS as readonly unknown[]).includes(business)) return null;

  if (!Array.isArray(answer.todos) || answer.todos.length > MAX_SORT_TODOS) return null;
  const todos: SortAnswer["todos"] = [];
  for (const raw of answer.todos) {
    const todo = exactly(raw, ["title", "assigned_to", "due_date", "section"]);
    if (!todo || typeof todo.title !== "string") return null;
    const title = passes(() => cleanLine(todo.title, { label: TODO_LABELS.title, max: NAME_MAX, required: true }));
    if (title === null) return null;
    if (todos.some((other) => sameKey(other.title) === sameKey(title))) return null;
    if (todo.assigned_to !== null && !(typeof todo.assigned_to === "string" && personIds.has(todo.assigned_to))) return null;
    if (todo.due_date !== null) {
      if (typeof todo.due_date !== "string") return null;
      const day = passes(() => parseDay(todo.due_date, TODO_LABELS.dueDate, { required: true }));
      if (day === null || day !== todo.due_date || day < input.note.day) return null;
    }
    if (todo.section !== null && !isSection(todo.section)) return null;
    todos.push({
      title,
      assigned_to: todo.assigned_to as string | null,
      due_date: todo.due_date as string | null,
      section: todo.section as string | null,
    });
  }

  let newSection: SortAnswer["new_section"] = null;
  if (answer.new_section !== null) {
    const raw = exactly(answer.new_section, ["parent", "title"]);
    if (!raw || typeof raw.title !== "string") return null;
    const title = passes(() => checkSectionTitle(raw.title as string));
    if (title === null || UNSTORABLE.test(title)) return null;
    if (raw.parent !== null) {
      if (!isSection(raw.parent)) return null;
      if (depthOf(input.sections, raw.parent) >= MAX_DEPTH) return null;
    }
    newSection = { parent: raw.parent as string | null, title };
  }

  let decision: SortAnswer["decision"] = null;
  if (answer.decision !== null) {
    const raw = exactly(answer.decision, ["section", "title", "line"]);
    if (!raw || !isSection(raw.section) || typeof raw.line !== "string") return null;
    const title = passes(() => checkProposalTitle(raw.title));
    if (title === null || UNSTORABLE.test(title)) return null;
    const line = raw.line.trim();
    if (line.length < 1 || line.length > MAX_DECISION_LINE || /[\n\t]/.test(line) || UNSTORABLE.test(line)) return null;
    decision = { section: raw.section, title, line };
  }

  return { sections, business: business as BusinessTag | null, todos, new_section: newSection, decision };
}

/** How deep a section sits (1 for a top section), worked out from the list that was sent. */
function depthOf(sections: SortInput["sections"], id: string): number {
  const parents = new Map(sections.map((section) => [section.id, section.parent]));
  let depth = 1;
  for (let at = parents.get(id) ?? null; at !== null && depth <= MAX_DEPTH + 1; at = parents.get(at) ?? null) depth += 1;
  return depth;
}

/** Blocks as the AI may send them: known kinds, text that can be stored, within the limits. Null otherwise. */
function readBlocks(value: unknown): Block[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BLOCKS) return null;
  const blocks: Block[] = [];
  let chars = 0;
  for (const raw of value) {
    const block = exactly(raw, ["kind", "text"]);
    if (!block || typeof block.text !== "string") return null;
    if (!(BLOCK_KINDS as readonly unknown[]).includes(block.kind)) return null;
    if (UNSTORABLE.test(block.text)) return null;
    chars += block.text.length;
    blocks.push({ kind: block.kind as BlockKind, text: block.text });
  }
  if (chars > MAX_TEXT_CHARS || blocks.every((block) => block.text.trim() === "")) return null;
  return blocks;
}

export function sameBlocks(a: Block[], b: Block[]): boolean {
  return a.length === b.length && a.every((block, index) => block.kind === b[index].kind && block.text === b[index].text);
}

/** Check a draft of official text: a title the app would take, real blocks, and not just the current text again. */
export function validateDraft(json: unknown, input: DraftInput): DraftAnswer | null {
  const answer = exactly(json, ["title", "official_text", "why"]);
  if (!answer || typeof answer.why !== "string") return null;
  const title = passes(() => checkProposalTitle(answer.title));
  if (title === null || UNSTORABLE.test(title)) return null;
  const blocks = readBlocks(answer.official_text);
  if (!blocks || sameBlocks(blocks, input.official_text)) return null;
  if (answer.why.length > MAX_WHY_CHARS || UNSTORABLE.test(answer.why)) return null;
  return { title, official_text: blocks, why: answer.why };
}

/** Check a wording suggestion: real blocks, and different from what was sent. */
export function validateWording(json: unknown, input: WordingInput): WordingAnswer | null {
  const answer = exactly(json, ["text"]);
  if (!answer) return null;
  const blocks = readBlocks(answer.text);
  if (!blocks || sameBlocks(blocks, input.text)) return null;
  return { text: blocks };
}

/** Check what the AI says about an uploaded file: a section that was sent, or none; and yes or no. */
export function validateUpload(json: unknown, input: UploadInput): UploadAnswer | null {
  const answer = exactly(json, ["section", "looks_like_quote"]);
  if (!answer || typeof answer.looks_like_quote !== "boolean") return null;
  if (answer.section !== null && !input.sections.some((section) => section.id === answer.section)) return null;
  return { section: answer.section as string | null, looks_like_quote: answer.looks_like_quote };
}
