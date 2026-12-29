import { AppError } from "./permissions";

/**
 * Rich text is stored as the editor's JSON document, never as HTML.
 * Text is kept character for character; only the structure around it is
 * checked, so nothing a browser could run can be saved.
 */
export type RichMark = { type: string; attrs?: Record<string, unknown> };
export type RichNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichNode[];
  text?: string;
  marks?: RichMark[];
};
export type RichDoc = { type: "doc"; content: RichNode[] };

/** True when any words of the text are bold, italic or underlined (what a wording suggestion of the AI does not carry). */
export function hasTextStyle(doc: RichDoc): boolean {
  const styled = (node: RichNode): boolean =>
    (node.marks ?? []).some((mark) => mark.type === "bold" || mark.type === "italic" || mark.type === "underline") ||
    (node.content ?? []).some(styled);
  return doc.content.some(styled);
}

export const EMPTY_DOC: RichDoc = { type: "doc", content: [{ type: "paragraph" }] };

const MAX_DOC_BYTES = 300_000;
const MAX_DEPTH = 40;

/**
 * A picture inside text (Phase 4, slice 5): a block on a line of its own
 * that names a document of the library by its id, and holds nothing else.
 * No address, no name, no size and no bytes are ever part of a text: all
 * of that belongs to the document, which is stored once.
 */
export const PICTURE_TYPE = "picture";

/** The most different pictures one text may hold (it bounds the check every save makes). */
export const MAX_PICTURES = 30;

export const TOO_MANY_PICTURES = `That text has more than ${MAX_PICTURES} pictures. Take some out, then save again.`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The document a picture node names, in lower case; null for anything that is not a picture with a real id. */
export function pictureIdOf(node: unknown): string | null {
  if (!isRecord(node) || node.type !== PICTURE_TYPE || !isRecord(node.attrs)) return null;
  const id = node.attrs.documentId;
  return typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
}

/** What `sanitizeDoc` may be told about the place the text is for. */
export type SanitizeOptions = {
  /** The place takes pictures (notes, comments, official text, a proposal's text). Left out: it takes none. */
  pictures?: boolean;
};

const BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
]);
const MARK_TYPES = new Set(["bold", "italic", "underline", "link"]);

/** A NUL character or half of a two-part character: the database refuses these. */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Only ordinary web, email and phone links are kept. */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const href = value.trim();
  if (href.length === 0 || href.length > 2000) return null;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) return href;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function intInRange(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function cleanMarks(input: unknown): RichMark[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const marks: RichMark[] = [];
  for (const mark of input) {
    if (!isRecord(mark) || typeof mark.type !== "string" || !MARK_TYPES.has(mark.type)) continue;
    if (marks.some((m) => m.type === mark.type)) continue;
    if (mark.type === "link") {
      const href = safeHref(isRecord(mark.attrs) ? mark.attrs.href : null);
      if (href) marks.push({ type: "link", attrs: { href } });
    } else {
      marks.push({ type: mark.type });
    }
  }
  return marks.length > 0 ? marks : undefined;
}

function cleanAttrs(type: string, attrs: unknown): Record<string, unknown> | undefined {
  const a = isRecord(attrs) ? attrs : {};
  switch (type) {
    case "heading":
      return { level: intInRange(a.level, 1, 3) ?? 2 };
    case "orderedList":
      return { start: intInRange(a.start, 0, 100000) ?? 1 };
    case "taskItem":
      return { checked: a.checked === true };
    case "tableHeader":
    case "tableCell":
      return {
        colspan: intInRange(a.colspan, 1, 50) ?? 1,
        rowspan: intInRange(a.rowspan, 1, 200) ?? 1,
      };
    default:
      return undefined;
  }
}

/** Where the editor's own picture can stand: wherever a block of its own can. Nowhere else is one kept. */
const PICTURE_PARENTS = new Set(["doc", "listItem", "taskItem", "tableCell", "tableHeader"]);

function cleanNode(input: unknown, depth: number, pictures: boolean, parent: string): RichNode | null {
  if (!isRecord(input) || typeof input.type !== "string" || depth > MAX_DEPTH) return null;

  if (input.type === PICTURE_TYPE) {
    // The editor's picture holds no words. One that was sent with words in
    // it is not a picture of ours: like anything else the editor does not
    // produce, its words are kept as plain text (and the picture is not).
    const text = nodeText(input as RichNode).trim();
    if (text) return { type: "paragraph", content: [{ type: "text", text }] };
    // Written back as the id and nothing else: whatever else came with it
    // (an address, a size, a name) is not kept. Where the place takes no
    // pictures, the id is not one, or it stands where the editor never
    // puts a picture (inside a line of words, straight inside a list or a
    // table row), the node is dropped.
    const documentId = pictures && PICTURE_PARENTS.has(parent) ? pictureIdOf(input) : null;
    return documentId ? { type: PICTURE_TYPE, attrs: { documentId } } : null;
  }

  if (input.type === "text") {
    if (typeof input.text !== "string" || input.text.length === 0) return null;
    if (UNSTORABLE.test(input.text)) {
      // Never drop it silently: the words must stay exactly as typed.
      throw new AppError(
        "That text contains a character that can't be saved (it may have come from a paste, or half of an emoji). Retype that part and try again.",
      );
    }
    const node: RichNode = { type: "text", text: input.text };
    const marks = cleanMarks(input.marks);
    if (marks) node.marks = marks;
    return node;
  }
  if (input.type === "hardBreak") return { type: "hardBreak" };

  if (!BLOCK_TYPES.has(input.type)) {
    // Not something our editor produces. Keep any words it holds as plain text.
    const text = nodeText(input as RichNode).trim();
    return text ? { type: "paragraph", content: [{ type: "text", text }] } : null;
  }

  const node: RichNode = { type: input.type };
  const attrs = cleanAttrs(input.type, input.attrs);
  if (attrs) node.attrs = attrs;
  if (Array.isArray(input.content)) {
    const type = input.type;
    const content = input.content
      .map((child) => cleanNode(child, depth + 1, pictures, type))
      .filter((child): child is RichNode => child !== null);
    if (content.length > 0) node.content = content;
  }
  return node;
}

/**
 * Check a document coming from the browser before it is saved.
 * Words are never changed. Anything that is not a known kind of block,
 * formatting or safe link is dropped or reduced to plain text.
 */
export function sanitizeDoc(input: unknown, options: SanitizeOptions = {}): RichDoc {
  const pictures = options.pictures === true;
  if (!isRecord(input) || input.type !== "doc") {
    throw new AppError("That text could not be read. Please try again.");
  }
  let size = 0;
  try {
    size = JSON.stringify(input).length;
  } catch {
    throw new AppError("That text could not be read. Please try again.");
  }
  if (size > MAX_DOC_BYTES) {
    throw new AppError("That text is too long to save in one piece. Please shorten it.");
  }
  const content = (Array.isArray(input.content) ? input.content : [])
    .map((child) => cleanNode(child, 1, pictures, "doc"))
    .filter((child): child is RichNode => child !== null);
  const doc: RichDoc = { type: "doc", content: content.length > 0 ? content : [{ type: "paragraph" }] };
  if (pictures && pictureIds(doc).length > MAX_PICTURES) throw new AppError(TOO_MANY_PICTURES);
  return doc;
}

const LINE_BLOCKS = new Set(["paragraph", "heading", "listItem", "taskItem", "tableRow"]);

/**
 * `picture`: what a picture writes, on a line of its own. Left out, a
 * picture writes nothing at all (it holds no words).
 */
function nodeText(node: RichNode, picture?: (documentId: string) => string): string {
  if (typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return "\n";
  if (picture && node.type === PICTURE_TYPE) {
    const id = pictureIdOf(node);
    return id ? picture(id) + "\n" : "";
  }
  if (!Array.isArray(node.content)) return "";
  const parts = node.content.map((child) => (isRecord(child) ? nodeText(child as RichNode, picture) : ""));
  if (node.type === "tableRow") return parts.map((p) => p.trim()).join("\t") + "\n";
  const text = parts.join("");
  return LINE_BLOCKS.has(node.type) && !text.endsWith("\n") ? text + "\n" : text;
}

/** The document's words as plain text (for search and for comparing versions). */
export function docToText(doc: RichDoc): string {
  return nodeText(doc)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The same plain text with each picture standing in it as `write(id)` on a
 * line of its own. Only for comparing two versions (`diff.ts`): nothing
 * made up here is ever stored or searched.
 */
export function docToTextWithPictures(doc: RichDoc, write: (documentId: string) => string): string {
  return nodeText(doc, write)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The documents a text's pictures name: each id once, in reading order. */
export function pictureIds(doc: RichDoc | null | undefined): string[] {
  const ids: string[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!isRecord(node) || depth > MAX_DEPTH + 1) return;
    const id = pictureIdOf(node);
    if (id && !ids.includes(id)) ids.push(id);
    if (Array.isArray(node.content)) for (const child of node.content) walk(child, depth + 1);
  };
  walk(doc, 0);
  return ids;
}

/**
 * The same text with every picture taken out and everything else exactly
 * as it is: for an editor that takes no pictures and is handed a copy that
 * holds one (it could not read the copy at all otherwise, and would open
 * empty). A block left with nothing in it by that gets an empty line, as
 * the editor would give it. Never throws; what cannot be read comes back
 * as null.
 */
export function withoutPictures(doc: unknown): RichDoc | null {
  const walk = (node: unknown, depth: number): RichNode | null => {
    if (!isRecord(node) || typeof node.type !== "string" || depth > MAX_DEPTH + 1) return null;
    if (node.type === PICTURE_TYPE) return null;
    if (!Array.isArray(node.content)) return node as RichNode;
    const content = node.content.map((child) => walk(child, depth + 1)).filter((child): child is RichNode => child !== null);
    if (content.length === node.content.length) return { ...(node as RichNode), content };
    return { ...(node as RichNode), content: content.length > 0 ? content : [{ type: "paragraph" }] };
  };
  if (!isRecord(doc) || doc.type !== "doc" || !Array.isArray(doc.content)) return null;
  const cleaned = walk(doc, 0);
  return cleaned ? { type: "doc", content: cleaned.content ?? [{ type: "paragraph" }] } : null;
}

/**
 * A document made from text typed in a plain multi-line box: one paragraph
 * per line, every line exactly as typed.
 */
export function textToDoc(text: string): RichDoc {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return {
    type: "doc",
    content: lines.map((line) =>
      line.length > 0 ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" },
    ),
  };
}

/**
 * The other way round, to put such a document back into a plain box for
 * editing: one line per top-level block, nothing trimmed.
 */
export function docToLines(doc: RichDoc): string {
  return doc.content.map((node) => nodeText(node).replace(/\n$/, "")).join("\n");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

/**
 * True when two documents are the same. The database may hand a document
 * back with its fields in a different order, so the order is ignored.
 */
export function sameDoc(a: RichDoc, b: RichDoc): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function isEmptyDoc(doc: RichDoc | null | undefined): boolean {
  if (!doc) return true;
  // No words and no picture: a text that is one picture is not empty.
  return docToText(doc).length === 0 && pictureIds(doc).length === 0;
}
