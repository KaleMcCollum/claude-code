import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { type FileHandle, link, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { AppError } from "./permissions";
import { fileTooLarge } from "./record-fields";

/**
 * Where the bytes of uploaded files are kept.
 *
 * The app talks to that place through one small interface, `FileStore`,
 * with three operations and no way to delete or to write a file a second
 * time. A stored file is known by its key: 32 random characters the app
 * makes itself (never a path, never part of the file's own name), kept in
 * `documents.storage_key`.
 *
 * Only one store is built: a folder on the computer that runs the app
 * (`FILES_DIR`). When the app goes online, a hosted store can take its
 * place behind the same three operations, without touching any page: the
 * pages only ever link to a file by its document's id.
 */

/** A part of a file: the first and the last byte wanted, both counted from 0 and both included. */
export type ByteRange = { start: number; end: number };

/** Where a browser sends the bytes of one file, and how. */
export type UploadTarget = {
  /** The address. For the local folder: the app's own upload route. */
  url: string;
  /** How the bytes are sent: as the body of one request with this method. */
  method: "PUT";
  /** Headers the request must carry, if any. */
  headers: Record<string, string>;
};

export interface FileStore {
  /**
   * Get ready to take one file of at most `maxBytes` under this key, and
   * say where the browser sends its bytes. A key can be started once.
   */
  startUpload(key: string, maxBytes: number): Promise<UploadTarget>;
  /** The bytes of a stored file, or of a part of it. It fails when there is no such file. */
  open(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>>;
  /** How many bytes a stored file has, or null when there is no such file (it never arrived). */
  size(key: string): Promise<number | null>;
}

// ------------------------------------------------------------------- keys

/** A new name for a file's bytes: 32 characters, each 0 to 9 or a to f, made at random. */
export function newStorageKey(): string {
  return randomBytes(16).toString("hex");
}

/** Is this text a key the app could have made? (The database has the same check.) */
export function isStorageKey(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

// --------------------------------------------------------------- sentences

export const FILES_NOT_SET_UP =
  "Files can't be kept yet, because the place to keep them has not been set up. Whoever looks after the app needs to do that. Nothing was saved.";
export const UPLOAD_NOT_STARTED = "That file could not be taken, because its upload was not started by this app. Nothing was saved. Choose the file again.";
export const UPLOAD_ALREADY_USED = "That upload was already used, so nothing more was saved. Choose the file again.";
export const FILE_IS_EMPTY = "That file is empty, so there is nothing to keep. Nothing was saved.";
export const FILE_CUT_SHORT = "The file did not arrive whole, so nothing was saved. Choose it again.";

// ------------------------------------------------------- the local folder

/** Where the app's own upload route is (it answers only for the local folder). */
export const LOCAL_UPLOAD_PATH = "/documents/upload";

const hasCode = (error: unknown, code: string) => (error as { code?: unknown } | null)?.code === code;

/**
 * The file store that is a folder on the computer running the app.
 *
 * In the folder, `<key>` is a stored file. Beside it there can be
 * `<key>.upload` (the note that says an upload of that key was started,
 * and how big the file may be) and, while the bytes are arriving,
 * `<key>.part`. A file gets its final name only once it has arrived whole,
 * and by a step that fails if that name is taken: so a stored file is
 * written once and can never be written again.
 */
export class LocalFileStore implements FileStore {
  /** `folder` is where the files are kept (made on first use). */
  constructor(readonly folder: string) {}

  private at(key: string, ending = ""): string {
    if (!isStorageKey(key)) throw new Error("Not a storage key.");
    return path.join(this.folder, `${key}${ending}`);
  }

  async startUpload(key: string, maxBytes: number): Promise<UploadTarget> {
    await mkdir(this.folder, { recursive: true });
    // ("wx": fail if the note is already there. A key is started once.)
    await writeFile(this.at(key, ".upload"), JSON.stringify({ maxBytes }), { flag: "wx" });
    return { url: `${LOCAL_UPLOAD_PATH}?key=${key}`, method: "PUT", headers: {} };
  }

  /**
   * How big the file started under this key may be, or null when no upload
   * of it was started (a note that cannot be read counts as none).
   */
  private async started(key: string): Promise<number | null> {
    try {
      const note = JSON.parse(await readFile(this.at(key, ".upload"), "utf8")) as { maxBytes?: unknown } | null;
      return typeof note?.maxBytes === "number" ? note.maxBytes : null;
    } catch (error) {
      if (hasCode(error, "ENOENT") || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /**
   * Take the bytes of one file: the local folder's own receiving end, used
   * by the upload route only. `declared` is the size the request said it
   * would send (its Content-Length), when it said one.
   *
   * The bytes are counted as they arrive and the file is cut off at the
   * size its upload was started with. Refusals are sentences a person can
   * read (`AppError`). What arrived of a refused file is thrown away: it
   * never had a final name.
   */
  async receive(key: unknown, body: ReadableStream<Uint8Array> | null, declared: number | null): Promise<{ size: number }> {
    const maxBytes = isStorageKey(key) ? await this.started(key) : null;
    if (!isStorageKey(key) || maxBytes === null) throw new AppError(UPLOAD_NOT_STARTED);
    if ((await this.size(key)) !== null) throw new AppError(UPLOAD_ALREADY_USED);
    if (declared !== null && declared > maxBytes) throw new AppError(fileTooLarge());
    if (!body || declared === 0) throw new AppError(FILE_IS_EMPTY);

    const part = this.at(key, ".part");
    let size = 0;
    let tooLarge = false;
    const counting = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge = true;
          done(new Error("The file is larger than its upload allows."));
        } else {
          done(null, chunk);
        }
      },
    });
    // ("wx": fail if bytes for this key are already arriving. Asked before a byte is read: from here on the
    // half-written file is this request's own, and only its own is ever thrown away. Another request for
    // the same key that fails, for whatever reason, leaves it alone.)
    let arriving: FileHandle;
    try {
      arriving = await open(part, "wx");
    } catch (error) {
      throw hasCode(error, "EEXIST") ? new AppError(UPLOAD_ALREADY_USED) : error;
    }
    try {
      // (`flush`: on the disk before it is called stored. The stream closes the file when it ends or fails.)
      await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), counting, arriving.createWriteStream({ flush: true }));
    } catch (error) {
      await rm(part, { force: true });
      if (tooLarge) throw new AppError(fileTooLarge());
      throw error;
    }
    try {
      if (size === 0) throw new AppError(FILE_IS_EMPTY);
      if (declared !== null && size !== declared) throw new AppError(FILE_CUT_SHORT);
      // The file gets its name in one step, which fails when the name is taken.
      await link(part, this.at(key)).catch((error) => {
        throw hasCode(error, "EEXIST") ? new AppError(UPLOAD_ALREADY_USED) : error;
      });
    } finally {
      await rm(part, { force: true });
    }
    return { size };
  }

  async open(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const file = this.at(key);
    // (Asked first, so that a missing file fails here and not halfway into an answer.)
    await stat(file);
    return Readable.toWeb(createReadStream(file, range ? { start: range.start, end: range.end } : {})) as ReadableStream<Uint8Array>;
  }

  async size(key: string): Promise<number | null> {
    if (!isStorageKey(key)) return null;
    try {
      const found = await stat(this.at(key));
      return found.isFile() ? found.size : null;
    } catch (error) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  /**
   * Put a file back under its key from a backup (`src/lib/restore.ts`
   * only). Write-once like every stored file: when the key is taken,
   * nothing is written and the answer is false.
   */
  async restoreFile(key: string, bytes: Readable): Promise<boolean> {
    await mkdir(this.folder, { recursive: true });
    if ((await this.size(key)) !== null) {
      bytes.resume();
      return false;
    }
    const part = this.at(key, ".part");
    try {
      await pipeline(bytes, createWriteStream(part, { flags: "wx", flush: true }));
      await link(part, this.at(key));
      return true;
    } catch (error) {
      if (hasCode(error, "EEXIST")) return false;
      throw error;
    } finally {
      await rm(part, { force: true });
    }
  }

  /** The fingerprint (SHA-256) of a stored file's bytes. */
  async sha256(key: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(this.at(key))) hash.update(chunk as Buffer);
    return hash.digest("hex");
  }
}

/**
 * The local folder store, or null when the app has no place to keep files:
 * in production it is used only when `FILES_DIR` is set (nothing is ever
 * written to a folder nobody chose). In development and in tests it is
 * `FILES_DIR`, or `.data/files` beside the embedded database. (`FILES_DIR`
 * left empty counts as not set.)
 */
export function localFileStore(): LocalFileStore | null {
  const dir = process.env.FILES_DIR || undefined;
  if (process.env.NODE_ENV === "production" && !dir) return null;
  // (The comment inside the call tells the build not to bundle this folder.)
  return new LocalFileStore(path.resolve(/*turbopackIgnore: true*/ dir ?? ".data/files"));
}

/** The app's file store. Where none is set up, it refuses in a sentence a person can read. */
export function fileStore(): FileStore {
  const store = localFileStore();
  if (!store) throw new AppError(FILES_NOT_SET_UP);
  return store;
}

/** The first `count` bytes of a stored file (all of it, when it is smaller). `size` is the file's size. */
export async function readStart(store: FileStore, key: string, size: number, count: number): Promise<Uint8Array> {
  const wanted = Math.min(size, count);
  if (wanted <= 0) return new Uint8Array(0);
  const reader = (await store.open(key, { start: 0, end: wanted - 1 })).getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// ----------------------------------------------------- a part of a file

/** What a request for a part of a file comes to. */
export type RangeAsked =
  /** No part was asked for (or what was asked cannot be read as one): the whole file. */
  | { kind: "whole" }
  /** This part: first and last byte, both included. */
  | { kind: "part"; range: ByteRange }
  /** A part that the file does not have (it starts after the file's end). */
  | { kind: "not_there" };

/**
 * Read a request's `Range` header for a file of `size` bytes. One part can
 * be asked for: "bytes=0-99" (the first hundred), "bytes=500-" (from byte
 * 500 to the end) or "bytes=-200" (the last two hundred). Anything else
 * (several parts at once, another unit, nonsense) is not an error: the
 * whole file is sent, as the rules of the web allow.
 */
export function readRange(header: string | null, size: number): RangeAsked {
  if (!header) return { kind: "whole" };
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!asked || (asked[1] === "" && asked[2] === "")) return { kind: "whole" };
  if (asked[1] === "") {
    // The last so-many bytes.
    const last = Number(asked[2]);
    if (!Number.isSafeInteger(last)) return { kind: "whole" };
    if (last === 0 || size === 0) return { kind: "not_there" };
    return { kind: "part", range: { start: Math.max(0, size - last), end: size - 1 } };
  }
  const start = Number(asked[1]);
  const end = asked[2] === "" ? size - 1 : Number(asked[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { kind: "whole" };
  // (An end before the start is nonsense, not a part.)
  if (asked[2] !== "" && end < start) return { kind: "whole" };
  if (start >= size) return { kind: "not_there" };
  return { kind: "part", range: { start, end: Math.min(end, size - 1) } };
}
