import { eq } from "drizzle-orm";
import sharp from "sharp";
import yauzl from "yauzl";
import { asSystem } from "@/db/client";
import { sections } from "@/db/schema";
import { recordDocument } from "@/lib/documents";
import type { ExportModel, ExportPart } from "@/lib/export/model";
import type { Logo, Pictures } from "@/lib/export/pictures";
import type { Actor } from "@/lib/permissions";
import type { RichDoc, RichMark, RichNode } from "@/lib/richtext";
import { storeFile } from "./files";

/** Helpers for the tests of Word and PDF exports. Everything in them is made up. */

// ------------------------------------------------------------ making texts

export const t = (text: string, ...marks: RichMark[]): RichNode => (marks.length > 0 ? { type: "text", text, marks } : { type: "text", text });
export const p = (...content: (RichNode | string)[]): RichNode => ({
  type: "paragraph",
  content: content.map((node) => (typeof node === "string" ? t(node) : node)),
});
export const docOf = (...content: RichNode[]): RichDoc => ({ type: "doc", content });
export const picture = (documentId: string): RichNode => ({ type: "picture", attrs: { documentId } });

export async function sectionId(title: string): Promise<string> {
  const [row] = await asSystem((db) => db.select().from(sections).where(eq(sections.title, title)));
  if (!row) throw new Error(`No section called ${title}`);
  return row.id;
}

// ---------------------------------------------------------- real pictures

/** A real small picture of one colour, in the kind asked for. */
export async function tinyPicture(kind: "png" | "jpeg" | "webp" | "interlaced-png", size = { width: 40, height: 20 }): Promise<Uint8Array> {
  const image = sharp({ create: { ...size, channels: 3, background: { r: 20, g: 120, b: 90 } } });
  if (kind === "jpeg") return new Uint8Array(await image.jpeg().toBuffer());
  if (kind === "webp") return new Uint8Array(await image.webp().toBuffer());
  return new Uint8Array(await image.png({ progressive: kind === "interlaced-png" }).toBuffer());
}

/** Put a picture into the library as an upload does, and hand back the document's id. */
export async function addPicture(actor: Actor, name: string, bytes: Uint8Array): Promise<string> {
  const key = await storeFile(bytes);
  const { id } = await recordDocument(actor, { key, name });
  return id;
}

/** A logo for tests that build a file straight from a model. */
export async function testLogo(): Promise<Logo> {
  const data = await sharp({ create: { width: 90, height: 30, channels: 4, background: { r: 0, g: 64, b: 80, alpha: 1 } } }).png().toBuffer();
  return { ok: true, data, type: "png", width: 90, height: 30 };
}

export const NO_PICTURES: Pictures = new Map();

// ------------------------------------------------------------ making models

export function partOf(official: RichDoc | null, more: Partial<ExportPart> = {}): ExportPart {
  return { id: "part", number: "1", title: "Made-up part", level: 1, official, approval: null, endorsements: [], discussion: [], ...more };
}

export function modelOf(parts: ExportPart[], more: Partial<ExportModel> = {}): ExportModel {
  return {
    title: "Made-up manual",
    subtitle: null,
    madeAt: new Date("2026-12-03T18:00:00Z"),
    internal: false,
    handbook: false,
    parts,
    fileBase: "Made-up",
    ...more,
  };
}

// ------------------------------------------------------ opening a Word file

/** Every file inside a .docx (it is a zip), by its name. */
export function unzip(bytes: Uint8Array): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(Buffer.from(bytes), { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error("Not a zip file."));
      const files = new Map<string, Buffer>();
      zip.on("error", reject);
      zip.on("end", () => resolve(files));
      zip.on("entry", (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (problem, stream) => {
          if (problem || !stream) return reject(problem ?? new Error("Could not read an entry."));
          const pieces: Buffer[] = [];
          stream.on("data", (piece: Buffer) => pieces.push(piece));
          stream.on("error", reject);
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(pieces));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** The words of each paragraph of a Word file's XML, exactly as the file holds them (a tab as a tab, a line break as a line break). */
export function wordParagraphs(xml: string): string[] {
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)].map((paragraph) =>
    [...paragraph[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?: [^>]*)?\/>|<w:tab\/>|<w:br\/>/g)]
      .map((piece) => (piece[0] === "<w:tab/>" ? "\t" : piece[0] === "<w:br/>" ? "\n" : unescapeXml(piece[1] ?? "")))
      .join(""),
  );
}

/** A Word file opened: its main XML, its paragraphs' words, and its other files. */
export async function openWord(bytes: Uint8Array) {
  const files = await unzip(bytes);
  const xml = files.get("word/document.xml")?.toString("utf8") ?? "";
  const paragraphs = wordParagraphs(xml);
  const media = [...files.keys()].filter((name) => name.startsWith("word/media/"));
  return { files, xml, paragraphs, words: paragraphs.join("\n"), media };
}

/** True when the text is XML a strict reader takes: no character an XML 1.0 file cannot hold. */
export function isCleanXml(xml: string): boolean {
  return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xml);
}

// ----------------------------------------------------------- opening a PDF

/** A PDF read back: the words of each page, as a reader program finds them. */
export async function openPdf(bytes: Uint8Array): Promise<{ pages: string[]; words: string; rightEdge: number }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: string[] = [];
  /** How far right the words of the body reach on any page, in points from the paper's left edge. */
  let rightEdge = 0;
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if ("str" in item && item.str.trim() !== "") rightEdge = Math.max(rightEdge, item.transform[4] + item.width);
    }
    pages.push(
      content.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
        .join(""),
    );
  }
  await task.destroy();
  return { pages, words: pages.join("\n"), rightEdge };
}

/** A PDF draws spacing, it does not store it: words are compared with every run of spaces and line ends counted as one space. */
export const squash = (text: string) => text.replace(/\s+/g, " ").trim();
