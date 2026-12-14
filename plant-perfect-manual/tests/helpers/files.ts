import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { LocalFileStore, newStorageKey } from "@/lib/files";
import { MAX_FILE_BYTES } from "@/lib/record-fields";

/**
 * Gives a test file its own empty folder to keep uploaded files in
 * (`FILES_DIR`), and takes it away afterwards. Use it beside
 * `withTestDatabase()` in any test that uploads or serves a file.
 */
export function withTestFiles(): void {
  let folder: string | null = null;
  let before: string | undefined;

  beforeAll(async () => {
    before = process.env.FILES_DIR;
    folder = await mkdtemp(path.join(os.tmpdir(), "ppf-test-files-"));
    process.env.FILES_DIR = folder;
  });

  afterAll(async () => {
    if (before === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = before;
    if (folder) await rm(folder, { recursive: true, force: true });
  });
}

/** The folder the test's files are kept in (set by `withTestFiles`). */
export function testStore(): LocalFileStore {
  const folder = process.env.FILES_DIR;
  if (!folder) throw new Error("No folder for test files. Call withTestFiles() in this test file.");
  return new LocalFileStore(folder);
}

/** A stream that hands over these bytes, in pieces of `pieceSize` bytes. */
export function streamOf(bytes: Uint8Array, pieceSize = 64 * 1024): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(at, Math.min(at + pieceSize, bytes.length)));
      at += pieceSize;
    },
  });
}

/**
 * Put a file into the test's file store the way an upload does (started,
 * then received), and hand back its key: what `recordDocument` is then
 * called with.
 */
export async function storeFile(bytes: Uint8Array): Promise<string> {
  const store = testStore();
  const key = newStorageKey();
  await store.startUpload(key, MAX_FILE_BYTES);
  await store.receive(key, streamOf(bytes), bytes.length);
  return key;
}

/** Everything a stream hands over, as one piece. */
export async function bytesOf(stream: ReadableStream<Uint8Array> | null): Promise<Uint8Array> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const pieces: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pieces.push(value);
  }
  return new Uint8Array(Buffer.concat(pieces));
}

const ascii = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
const join = (...parts: (Uint8Array | number[])[]) => new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part))));

/**
 * Made-up files of each kind the library keeps: only as much of each as
 * the app looks at (its first bytes), followed by filler. `filler` makes
 * two files of one kind differ.
 */
export const sampleFile = {
  pdf: (filler = "a made-up PDF") => ascii(`%PDF-1.7\n% ${filler}\n%%EOF\n`),
  jpeg: (filler = "a made-up JPEG") => join([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], ascii("JFIF"), [0x00], ascii(filler)),
  png: (filler = "a made-up PNG") => join([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ascii(filler)),
  webp: (filler = "a made-up WebP") => join(ascii("RIFF"), [0x24, 0x00, 0x00, 0x00], ascii("WEBPVP8 "), ascii(filler)),
  heic: (filler = "a made-up HEIC") => join([0x00, 0x00, 0x00, 0x18], ascii("ftypheic"), [0x00, 0x00, 0x00, 0x00], ascii("mif1heic"), ascii(filler)),
  /** The container of .docx and .xlsx. */
  zip: (filler = "a made-up Word or Excel file") => join([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00], ascii(filler)),
  /** The container of .doc and .xls. */
  ole: (filler = "a made-up older Word or Excel file") => join([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], ascii(filler)),
  text: (words = "Call the sign shop.\nAsk about the permit.\n") => new Uint8Array(Buffer.from(words, "utf8")),
  csv: (rows = "vendor,amount\nPrairie Sign Works,4200.50\n") => new Uint8Array(Buffer.from(rows, "utf8")),
  html: () => ascii("<!doctype html><html><body><script>alert(1)</script></body></html>"),
  svg: () => ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
};
