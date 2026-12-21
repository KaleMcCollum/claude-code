import { DOC_KIND_WORDS, type DocKind, isViewableKind } from "./record-fields";

/**
 * Which kind of file a stored file is, and how each kind is sent back.
 *
 * Nothing a browser says about a file is believed (not its type, not its
 * size). The app reads the first bytes back from where the file is kept
 * and decides from them:
 *
 *  - PDF, JPEG, PNG and WebP (the four kinds shown in the app) and HEIC
 *    are told by their first bytes alone. The file's name never makes a
 *    file one of these.
 *  - Word and Excel files must begin with the mark of their container;
 *    the ending of the file's name (.doc, .docx, .xls, .xlsx) then says
 *    which of the two it is.
 *  - CSV and plain text have no mark: the name must end in .csv or .txt,
 *    and the first 8,000 bytes must be text (UTF-8) with no zero byte.
 *
 * Everything else is refused, web pages (HTML) and drawings a browser
 * would run (SVG) in particular.
 */

/** How much of the start of a file is read back to decide its kind. */
export const KIND_BYTES = 8000;

/** Why a file was not taken. */
export type KindRefusal =
  /** Not one of the kinds the library keeps. */
  | "unknown"
  /** Named like a Word or Excel file, but not one inside. */
  | "not_office"
  /** Named .csv or .txt, but not plain text inside. */
  | "not_text";

export type KindFound = { kind: DocKind } | { kind: null; refusal: KindRefusal };

const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

/** Do the bytes hold this mark at this place? (Bytes that end before the mark does do not.) */
function startsWith(bytes: Uint8Array, mark: number[], at = 0): boolean {
  return mark.every((byte, i) => bytes[at + i] === byte);
}

const textAt = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

const PDF = ascii("%PDF-");
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");
const FTYP = ascii("ftyp");
/** The container of .docx and .xlsx (a zip file). */
const ZIP = [0x50, 0x4b, 0x03, 0x04];
/** The container of .doc and .xls. */
const OLE = [0xd0, 0xcf, 0x11, 0xe0];
/** The names a HEIC picture gives itself at its start. */
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
/** Names shared by HEIC and other kinds of picture: one of the names above must then follow. */
const HEIF_BRANDS = new Set(["mif1", "msf1"]);

function isHeic(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, FTYP, 4) || bytes.length < 16) return false;
  const major = textAt(bytes, 8, 4);
  if (HEIC_BRANDS.has(major)) return true;
  if (!HEIF_BRANDS.has(major)) return false;
  // The length of this first box, then the other names it lists, four characters each.
  const boxLength = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const end = Math.min(boxLength, bytes.length);
  for (let at = 16; at + 4 <= end; at += 4) {
    if (HEIC_BRANDS.has(textAt(bytes, at, 4))) return true;
  }
  return false;
}

/** The ending of a file's name, small letters, without the dot: "pdf"; "" when it has none. */
export function nameEnding(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

const OFFICE_ENDINGS: Record<string, DocKind> = { doc: "word", docx: "word", xls: "excel", xlsx: "excel" };
const TEXT_ENDINGS: Record<string, DocKind> = { csv: "csv", txt: "text" };

/**
 * Is this the start of a plain text file? Valid UTF-8 with no zero byte.
 * `whole` says the bytes are the whole file; otherwise they are its first
 * part, and a character cut in two at their very end is fine.
 */
export function isPlainText(bytes: Uint8Array, whole: boolean): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: !whole });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide what kind of file this is. `start` is the first `KIND_BYTES`
 * bytes as read back from the file store (all of it, for a smaller file),
 * `size` the file's whole size, `name` the name it was given.
 */
export function findKind(start: Uint8Array, size: number, name: string): KindFound {
  // The five kinds that are told by their first bytes alone.
  if (startsWith(start, PDF)) return { kind: "pdf" };
  if (startsWith(start, JPEG)) return { kind: "jpeg" };
  if (startsWith(start, PNG)) return { kind: "png" };
  if (startsWith(start, RIFF) && startsWith(start, WEBP, 8)) return { kind: "webp" };
  if (isHeic(start)) return { kind: "heic" };

  const ending = nameEnding(name);
  // Word and Excel: the container's mark, then the name's ending.
  const office = OFFICE_ENDINGS[ending];
  if (office) return startsWith(start, ZIP) || startsWith(start, OLE) ? { kind: office } : { kind: null, refusal: "not_office" };
  // CSV and plain text: the name's ending, then a look at the text.
  const text = TEXT_ENDINGS[ending];
  if (text) return isPlainText(start, size <= start.length) ? { kind: text } : { kind: null, refusal: "not_text" };
  return { kind: null, refusal: "unknown" };
}

/** What a person is told when a file is not taken. `name` is the file's name. */
export function kindRefusalSentence(refusal: KindRefusal, name: string): string {
  if (refusal === "not_office") {
    return `"${name}" is named like a Word or Excel file, but it is not one inside, so it was not kept. Open it and save it again as a Word or Excel file, or as a PDF, then choose it again.`;
  }
  if (refusal === "not_text") {
    return `"${name}" could not be read as plain text, so it was not kept. Save it again as plain text (UTF-8) or as a PDF, then choose it again.`;
  }
  return `"${name}" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos (JPEG, PNG, WebP or HEIC), Word and Excel files, CSV files and plain text files.`;
}

// ------------------------------------------------------- how a kind is sent

/**
 * The one table that says how a stored file of each kind is sent to a
 * browser: the type it is sent with (fixed per kind, never taken from the
 * upload), and the endings a file name of that kind can have (the first
 * is added to a download's name when the document's name has none of
 * them). Word and Excel are sent as plain bytes: the ending of the name
 * is what opens them in the right program.
 */
const KIND_FACTS: Record<DocKind, { contentType: string; endings: readonly string[] }> = {
  pdf: { contentType: "application/pdf", endings: ["pdf"] },
  jpeg: { contentType: "image/jpeg", endings: ["jpg", "jpeg"] },
  png: { contentType: "image/png", endings: ["png"] },
  webp: { contentType: "image/webp", endings: ["webp"] },
  heic: { contentType: "image/heic", endings: ["heic", "heif"] },
  word: { contentType: "application/octet-stream", endings: ["docx", "doc"] },
  excel: { contentType: "application/octet-stream", endings: ["xlsx", "xls"] },
  csv: { contentType: "text/csv; charset=utf-8", endings: ["csv"] },
  text: { contentType: "text/plain; charset=utf-8", endings: ["txt"] },
};

/** The type a stored file of this kind is sent with. */
export function contentTypeOf(kind: DocKind): string {
  return KIND_FACTS[kind].contentType;
}

/**
 * May a browser show this kind in the page? Only the four viewable kinds;
 * every other kind is always sent as a download.
 */
export function shownInPage(kind: DocKind): boolean {
  return isViewableKind(kind);
}

/** Does this name already end the way a file of this kind does? */
export function hasEndingOf(kind: DocKind, name: string): boolean {
  return KIND_FACTS[kind].endings.includes(nameEnding(name));
}

/**
 * The ending to add to a download's name when the document's name has
 * none that fits its kind. For Word and Excel there are two (the newer
 * .docx / .xlsx and the older .doc / .xls): `start`, the file's first
 * bytes, tells which container the file is.
 */
export function endingFor(kind: DocKind, start?: Uint8Array | null): string {
  const [newer, older] = KIND_FACTS[kind].endings;
  if ((kind === "word" || kind === "excel") && start && startsWith(start, OLE)) return older;
  return newer;
}

/**
 * A safe name for a file that is sent to a browser: the document's name,
 * without anything a file name cannot hold on some computer (slashes,
 * quotes, colons and the like become a space), and with the kind's ending
 * when the name does not have it. Never empty.
 */
export function downloadName(name: string, kind: DocKind, start?: Uint8Array | null): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f-\u009f"\\/:*?<>|]+/g, " ")
    .replace(/\s+/g, " ")
    // (No dots or spaces at the start: a name that starts with a dot is a hidden file on some computers.)
    .replace(/^[.\s]+/, "")
    .slice(0, 150)
    // (The cut can fall in the middle of a character that is stored as two halves, a small picture for one:
    // the half that is left is no character at all, and is dropped.)
    .replace(/[\ud800-\udbff]$/, "")
    .trim();
  const base = cleaned === "" ? DOC_KIND_WORDS[kind].toLowerCase() : cleaned;
  return hasEndingOf(kind, base) ? base : `${base.replace(/\.+$/, "")}.${endingFor(kind, start)}`;
}

/**
 * The `Content-Disposition` header for a file: shown in the page
 * (`inline`) or saved (`attachment`), with its name in the two forms
 * browsers read (a plain one without unusual letters, and the full one).
 * Half a character (one half of a pair, without the other) cannot be put
 * into the full form at all, so it goes as the sign for "not a character":
 * a name never stops a file from being sent.
 */
export function contentDisposition(how: "inline" | "attachment", fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const whole = fileName.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
  const full = encodeURIComponent(whole).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${how}; filename="${plain}"; filename*=UTF-8''${full}`;
}
