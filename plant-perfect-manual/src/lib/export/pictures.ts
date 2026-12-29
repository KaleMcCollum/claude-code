import { readFile } from "node:fs/promises";
import { inArray } from "drizzle-orm";
import sharp from "sharp";
import type { Queryable } from "@/db/client";
import { documents } from "@/db/schema";
import { type FileStore, localFileStore } from "../files";
import { isUuid } from "../sections";
import { LOGO_FILE } from "./brand";

/**
 * The pictures of an export.
 *
 * A picture in a text names a document of the library by its id. The rows
 * (name, kind, where the bytes are) are read inside the export's read-only
 * transaction; the bytes are fetched and worked on after it has closed, so
 * no transaction is ever held open over file work.
 *
 * Every picture is written afresh, one at a time: turned the way the phone
 * that took it says, never enlarged, at most 1300 dots wide. A JPEG stays
 * a JPEG, a PNG stays a PNG, a WebP becomes a PNG (neither Word nor a PDF
 * takes WebP). Writing each one afresh also makes it plain (not
 * interlaced), which the PDF writer needs.
 *
 * A picture whose bytes are missing or cannot be read does not stop the
 * export: one line stands in its place (`missingLine`).
 */

export type PictureRow = { id: string; name: string; kind: string; storageKey: string };

export type Picture =
  | { ok: true; data: Buffer; type: "png" | "jpg"; width: number; height: number }
  | { ok: false; name: string | null };

export type Pictures = Map<string, Picture>;

const MAX_WIDTH = 1300;

/** What stands where a picture could not be put into the file. */
export function missingLine(name: string | null): string {
  return name ? `[Picture not included: ${name}]` : "[Picture not included]";
}

/** The rows of the documents these pictures name. Call it inside the export's transaction. */
export async function loadPictureRows(q: Queryable, ids: string[]): Promise<PictureRow[]> {
  const wanted = [...new Set(ids.filter(isUuid))];
  if (wanted.length === 0) return [];
  return q
    .select({ id: documents.id, name: documents.name, kind: documents.kind, storageKey: documents.storageKey })
    .from(documents)
    .where(inArray(documents.id, wanted));
}

async function bytesOf(store: FileStore, key: string): Promise<Buffer> {
  const reader = (await store.open(key)).getReader();
  const pieces: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pieces.push(value);
  }
  return Buffer.concat(pieces);
}

/** One picture written afresh. `keepJpeg`: a JPEG stays one; everything else comes out as a PNG. */
async function rewrite(bytes: Buffer, keepJpeg: boolean, maxWidth: number): Promise<Picture> {
  const turned = sharp(bytes).rotate().resize({ width: maxWidth, withoutEnlargement: true });
  const { data, info } = keepJpeg
    ? await turned.jpeg({ quality: 88, progressive: false }).toBuffer({ resolveWithObject: true })
    : await turned.png({ progressive: false }).toBuffer({ resolveWithObject: true });
  return { ok: true, data, type: keepJpeg ? "jpg" : "png", width: info.width, height: info.height };
}

/**
 * Fetch and prepare each picture. Call it after the transaction has
 * closed. `ids` are the pictures the texts name: one that has no row
 * comes back as missing, without a name.
 */
export async function preparePictures(ids: string[], rows: PictureRow[]): Promise<Pictures> {
  const pictures: Pictures = new Map();
  const store = localFileStore();
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const id of ids) {
    const row = byId.get(id);
    if (!row || !store || !["jpeg", "png", "webp"].includes(row.kind)) {
      pictures.set(id, { ok: false, name: row?.name ?? null });
      continue;
    }
    try {
      pictures.set(id, await rewrite(await bytesOf(store, row.storageKey), row.kind === "jpeg", MAX_WIDTH));
    } catch {
      pictures.set(id, { ok: false, name: row.name });
    }
  }
  return pictures;
}

export type Logo = Extract<Picture, { ok: true }>;

/**
 * The logo of an export: the picture Settings names, when it is there and
 * can be read; the built-in Plant Perfect logo otherwise. Always a PNG.
 */
export async function prepareLogo(chosen: PictureRow | null): Promise<Logo> {
  const store = localFileStore();
  if (chosen && store) {
    try {
      const logo = await rewrite(await bytesOf(store, chosen.storageKey), false, 900);
      if (logo.ok) return logo;
    } catch {
      // (The built-in logo is used.)
    }
  }
  const builtIn = await rewrite(await readFile(LOGO_FILE), false, 900);
  if (!builtIn.ok) throw new Error("The built-in logo could not be read.");
  return builtIn;
}
