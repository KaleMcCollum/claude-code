import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  contentDisposition,
  contentTypeOf,
  downloadName,
  endingFor,
  findKind,
  hasEndingOf,
  isPlainText,
  kindRefusalSentence,
  nameEnding,
  shownInPage,
} from "@/lib/file-kinds";
import {
  FILES_NOT_SET_UP,
  FILE_CUT_SHORT,
  FILE_IS_EMPTY,
  type FileStore,
  LocalFileStore,
  UPLOAD_ALREADY_USED,
  UPLOAD_NOT_STARTED,
  fileStore,
  isStorageKey,
  localFileStore,
  newStorageKey,
  readStart,
} from "@/lib/files";
import { AppError } from "@/lib/permissions";
import {
  DOC_KINDS,
  DOC_KIND_WORDS,
  FILE_INPUT_ACCEPT,
  MAX_FILE_BYTES,
  MAX_FILE_WORDS,
  PDF_NOT_SHOWN,
  UPLOAD_HINT,
  fileNotSent,
  fileTooLarge,
  formatFileSize,
  isViewableKind,
  noPreviewWords,
} from "@/lib/record-fields";
import { bytesOf, sampleFile, storeFile, streamOf, testStore, withTestFiles } from "./helpers/files";

withTestFiles();

/** What the person was shown: a plain message, or "GENERAL" for anything else. */
async function told(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "(it went through)";
  } catch (error) {
    return error instanceof AppError ? error.message : "GENERAL";
  }
}

const folder = () => process.env.FILES_DIR as string;
/** A stream that knows whether anyone asked it for bytes. (With nothing kept ready, it is only asked when someone reads it.) */
function unread() {
  let read = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        read = true;
        controller.enqueue(new Uint8Array(10).fill(1));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, wasRead: () => read };
}
const TOO_LARGE = "That file is larger than 25 MB, which is the most the app keeps in one file. Nothing was saved.";

describe("the name of a file's bytes in the store", () => {
  it("is 32 random characters, 0 to 9 and a to f, and nothing else counts as one", () => {
    const keys = new Set(Array.from({ length: 200 }, () => newStorageKey()));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(isStorageKey(newStorageKey())).toBe(true);
    for (const wrong of ["", "abc", "../../etc/passwd", newStorageKey().toUpperCase().replace(/[0-9]/g, "A"), `${newStorageKey()}0`, newStorageKey().slice(1), `${newStorageKey().slice(4)}/../x`, `${newStorageKey().slice(1)}\n`, 12, null, undefined, {}, [newStorageKey()]]) {
      expect(isStorageKey(wrong), String(wrong)).toBe(false);
    }
  });
});

describe("the folder that keeps uploaded files", () => {
  it("takes a file that was started, keeps it byte for byte, and says how big it is", async () => {
    const store = testStore();
    const key = newStorageKey();
    expect(await store.size(key)).toBeNull();
    expect(await store.startUpload(key, 1000)).toEqual({ url: `/documents/upload?key=${key}`, method: "PUT", headers: {} });
    // Started is not stored: nothing is there until the bytes have arrived whole.
    expect(await store.size(key)).toBeNull();
    const bytes = new Uint8Array(Array.from({ length: 700 }, (_, i) => (i * 7) % 256));
    expect(await store.receive(key, streamOf(bytes, 100), 700)).toEqual({ size: 700 });
    expect(await store.size(key)).toBe(700);
    expect(await bytesOf(await store.open(key))).toEqual(bytes);
    expect(new Uint8Array(await readFile(path.join(folder(), key)))).toEqual(bytes);
    // Nothing is left of the arriving file under its working name.
    expect((await readdir(folder())).filter((name) => name.startsWith(key)).sort()).toEqual([key, `${key}.upload`]);
  });

  it("makes its folder the first time a file is sent, and takes a damaged note of an upload for no upload at all", async () => {
    const store = new LocalFileStore(path.join(folder(), "not", "there", "yet"));
    const key = newStorageKey();
    expect(await store.size(key)).toBeNull();
    await store.startUpload(key, 100);
    expect(await store.receive(key, streamOf(sampleFile.pdf()), null)).toEqual({ size: sampleFile.pdf().length });
    expect(await readdir(store.folder)).toEqual([key, `${key}.upload`].sort());
    // A note that does not say how big the file may be (written by something other than the app).
    for (const note of ["{}", '{"maxBytes":"100"}', "null", '{"maxBytes":1', ""]) {
      const damaged = newStorageKey();
      await writeFile(path.join(store.folder, `${damaged}.upload`), note);
      expect(await told(store.receive(damaged, streamOf(sampleFile.pdf()), null)), note).toBe(UPLOAD_NOT_STARTED);
      expect(await store.size(damaged)).toBeNull();
    }
    await rm(path.join(folder(), "not"), { recursive: true });
  });

  it("hands back any part of a file, first and last byte included", async () => {
    const bytes = new Uint8Array(Array.from({ length: 300 }, (_, i) => i % 256));
    const key = await storeFile(bytes);
    const store = testStore();
    expect(await bytesOf(await store.open(key, { start: 0, end: 0 }))).toEqual(bytes.subarray(0, 1));
    expect(await bytesOf(await store.open(key, { start: 10, end: 19 }))).toEqual(bytes.subarray(10, 20));
    expect(await bytesOf(await store.open(key, { start: 299, end: 299 }))).toEqual(bytes.subarray(299));
    expect(await bytesOf(await store.open(key, { start: 0, end: 299 }))).toEqual(bytes);
    expect(await readStart(store, key, 300, 8)).toEqual(bytes.subarray(0, 8));
    expect(await readStart(store, key, 300, 8000)).toEqual(bytes);
    expect(await readStart(store, key, 0, 8000)).toEqual(new Uint8Array(0));
    // It never asks a store for more than the file has (another kind of store may refuse that), and puts the pieces together.
    const asked: unknown[] = [];
    const inPieces: FileStore = {
      startUpload: () => Promise.reject(new Error("not used")),
      size: async () => 300,
      open: async (_key, range) => {
        asked.push(range);
        return streamOf(bytes.subarray(range!.start, range!.end + 1), 7);
      },
    };
    expect(await readStart(inPieces, key, 300, 8000)).toEqual(bytes);
    expect(await readStart(inPieces, key, 300, 20)).toEqual(bytes.subarray(0, 20));
    expect(await readStart(inPieces, key, 0, 20)).toEqual(new Uint8Array(0));
    expect(asked).toEqual([
      { start: 0, end: 299 },
      { start: 0, end: 19 },
    ]);
  });

  it("refuses bytes for a key no upload was started for", async () => {
    const store = testStore();
    const key = newStorageKey();
    expect(await told(store.receive(key, streamOf(sampleFile.pdf()), null))).toBe(UPLOAD_NOT_STARTED);
    expect(await told(store.receive("../outside", streamOf(sampleFile.pdf()), null))).toBe(UPLOAD_NOT_STARTED);
    expect(await told(store.receive(undefined, streamOf(sampleFile.pdf()), null))).toBe(UPLOAD_NOT_STARTED);
    expect(await store.size(key)).toBeNull();
    expect((await readdir(folder())).filter((name) => name.startsWith(key))).toEqual([]);
    expect(UPLOAD_NOT_STARTED).toBe("That file could not be taken, because its upload was not started by this app. Nothing was saved. Choose the file again.");
  });

  it("a stored file is written once: the same key is never started or written again", async () => {
    const store = testStore();
    const first = sampleFile.pdf("the first one");
    const key = await storeFile(first);
    expect(await told(store.receive(key, streamOf(sampleFile.pdf("a second one")), null))).toBe(UPLOAD_ALREADY_USED);
    await expect(store.startUpload(key, 1000)).rejects.toThrow();
    expect(await bytesOf(await store.open(key))).toEqual(first);
    // The second copy is refused before a byte of it is read.
    const second = unread();
    expect(await told(store.receive(key, second.stream, null))).toBe(UPLOAD_ALREADY_USED);
    expect(second.wasRead()).toBe(false);
    expect(UPLOAD_ALREADY_USED).toBe("That upload was already used, so nothing more was saved. Choose the file again.");
    // Not while another copy of it is still arriving either.
    const arriving = newStorageKey();
    await store.startUpload(arriving, 1000);
    await writeFile(path.join(folder(), `${arriving}.part`), "half of it");
    expect(await told(store.receive(arriving, streamOf(sampleFile.pdf()), null))).toBe(UPLOAD_ALREADY_USED);
    expect(await store.size(arriving)).toBeNull();
    expect(await readFile(path.join(folder(), `${arriving}.part`), "utf8")).toBe("half of it");
    // A file that got its name while a second copy of it was still arriving: the first one stands, untouched.
    const raced = newStorageKey();
    await store.startUpload(raced, 1000);
    let piece = 0;
    const overtaken = new ReadableStream<Uint8Array>({
      async pull(controller) {
        piece += 1;
        if (piece === 1) controller.enqueue(sampleFile.pdf("the slower copy"));
        else {
          await writeFile(path.join(folder(), raced), "the copy that got there first");
          controller.close();
        }
      },
    });
    expect(await told(store.receive(raced, overtaken, null))).toBe(UPLOAD_ALREADY_USED);
    expect(await readFile(path.join(folder(), raced), "utf8")).toBe("the copy that got there first");
    expect((await readdir(folder())).filter((name) => name.startsWith(raced)).sort()).toEqual([raced, `${raced}.upload`]);
  });

  it("a second send of a key whose file is still arriving is refused before a byte is read, and leaves the first alone", async () => {
    const store = testStore();
    const key = newStorageKey();
    await store.startUpload(key, 1000);
    const whole = sampleFile.pdf("the one that was sent first");
    // The first send, held up halfway.
    let letGo = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let piece = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        piece += 1;
        if (piece === 1) controller.enqueue(whole.subarray(0, 10));
        else if (piece === 2) {
          await held;
          controller.enqueue(whole.subarray(10));
        } else controller.close();
      },
    });
    const first = store.receive(key, slow, whole.length);
    const partFile = path.join(folder(), `${key}.part`);
    while (!(await readdir(folder())).includes(`${key}.part`)) await new Promise((resolve) => setTimeout(resolve, 5));
    // A second send of the same key, larger than the upload allows and without saying how large it is.
    const second = unread();
    expect(await told(store.receive(key, second.stream, null))).toBe(UPLOAD_ALREADY_USED);
    expect(second.wasRead()).toBe(false);
    expect(await told(store.receive(key, streamOf(new Uint8Array(2000).fill(65)), null))).toBe(UPLOAD_ALREADY_USED);
    // The first one's half-written file is still there, and the first one arrives whole.
    expect((await stat(partFile)).isFile()).toBe(true);
    letGo();
    expect(await first).toEqual({ size: whole.length });
    expect(await bytesOf(await store.open(key))).toEqual(whole);
    expect((await readdir(folder())).filter((name) => name.startsWith(key)).sort()).toEqual([key, `${key}.upload`]);
  });

  it("cuts a file off at the size its upload was started with, and keeps nothing of it", async () => {
    const store = testStore();
    // Said to be too large: refused before a byte is read.
    const declared = newStorageKey();
    await store.startUpload(declared, 1000);
    let read = false;
    // (With nothing kept ready, this stream is only asked for bytes when someone reads it.)
    const untouched = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    expect(await told(store.receive(declared, untouched, 1001))).toBe(TOO_LARGE);
    expect(read).toBe(false);
    // Not said, or said too small: cut off while it arrives.
    for (const said of [null, 900]) {
      const key = newStorageKey();
      await store.startUpload(key, 1000);
      expect(await told(store.receive(key, streamOf(new Uint8Array(1001).fill(7), 100), said))).toBe(TOO_LARGE);
      expect(await store.size(key)).toBeNull();
      expect((await readdir(folder())).filter((name) => name.startsWith(key))).toEqual([`${key}.upload`]);
    }
    // Exactly the limit is fine.
    const exact = newStorageKey();
    await store.startUpload(exact, 1000);
    expect(await store.receive(exact, streamOf(new Uint8Array(1000).fill(7), 100), 1000)).toEqual({ size: 1000 });
    expect(fileTooLarge()).toBe(TOO_LARGE);
    expect(fileTooLarge("Plan.pdf")).toBe('"Plan.pdf" is larger than 25 MB, which is the most the app keeps in one file. Nothing was saved.');
    // What the browser says when a file never reached the app at all.
    expect(fileNotSent()).toBe("That file could not be sent. Check your connection, then choose the file again. Nothing was saved.");
    expect(fileNotSent(null)).toBe(fileNotSent());
    expect(fileNotSent("Plan.pdf")).toBe('"Plan.pdf" could not be sent. Check your connection, then choose the file again. Nothing was saved.');
    expect([MAX_FILE_BYTES, MAX_FILE_WORDS]).toEqual([26_214_400, "25 MB"]);
  });

  it("says in the library what can be chosen, and on a document's page why a file is not shown", () => {
    expect(UPLOAD_HINT).toBe(
      "Choose one file or several: each becomes a document of its own. The app keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files, up to 25 MB each.",
    );
    // The four kinds the app shows have nothing to say; every other kind names itself and points at Download.
    expect(Object.fromEntries(DOC_KINDS.map((kind) => [kind, noPreviewWords(kind)]))).toEqual({
      pdf: null,
      jpeg: null,
      png: null,
      webp: null,
      heic: "This kind of photo is not shown on this page. Download it to open it on your device.",
      word: "A Word file is not shown on this page. Download it to open it on your device.",
      excel: "An Excel file is not shown on this page. Download it to open it on your device.",
      csv: "This kind of spreadsheet file is not shown on this page. Download it to open it on your device.",
      text: "A plain text file is not shown on this page. Download it to open it on your device.",
    });
    expect(DOC_KINDS.filter((kind) => noPreviewWords(kind) === null)).toEqual(DOC_KINDS.filter(isViewableKind));
    expect(PDF_NOT_SHOWN).toBe("This PDF could not be shown here. Download it to open it on your device.");
  });

  it("keeps nothing of an empty file, or of one that did not arrive whole", async () => {
    const store = testStore();
    const empty = newStorageKey();
    await store.startUpload(empty, 1000);
    expect(await told(store.receive(empty, null, null))).toBe(FILE_IS_EMPTY);
    expect(await told(store.receive(empty, streamOf(new Uint8Array(0)), 0))).toBe(FILE_IS_EMPTY);
    expect(await told(store.receive(empty, streamOf(new Uint8Array(0)), null))).toBe(FILE_IS_EMPTY);
    // Said to be empty: refused as that, before anything is read.
    const saidEmpty = unread();
    expect(await told(store.receive(empty, saidEmpty.stream, 0))).toBe(FILE_IS_EMPTY);
    expect(saidEmpty.wasRead()).toBe(false);
    expect(await store.size(empty)).toBeNull();
    const short = newStorageKey();
    await store.startUpload(short, 1000);
    expect(await told(store.receive(short, streamOf(new Uint8Array(40).fill(1)), 50))).toBe(FILE_CUT_SHORT);
    expect(await store.size(short)).toBeNull();
    // A connection that breaks halfway: not a sentence of its own, and nothing is kept.
    const broken = newStorageKey();
    await store.startUpload(broken, 1000);
    let sent = 0;
    const breaks = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent === 1) controller.enqueue(new Uint8Array(10).fill(1));
        else controller.error(new Error("the connection broke"));
      },
    });
    expect(await told(store.receive(broken, breaks, null))).toBe("GENERAL");
    expect(await store.size(broken)).toBeNull();
    expect((await readdir(folder())).filter((name) => name.startsWith(broken))).toEqual([`${broken}.upload`]);
    // After any of these the same key can still take the file, once.
    expect(await store.receive(short, streamOf(new Uint8Array(50).fill(1)), 50)).toEqual({ size: 50 });
    expect([FILE_IS_EMPTY, FILE_CUT_SHORT]).toEqual([
      "That file is empty, so there is nothing to keep. Nothing was saved.",
      "The file did not arrive whole, so nothing was saved. Choose it again.",
    ]);
  });

  it("has no file under a name that is not a key, and fails to open what is not there", async () => {
    const store = testStore();
    expect(await store.size("../outside")).toBeNull();
    expect(await store.size(`${newStorageKey()}.upload`)).toBeNull();
    await expect(store.open(newStorageKey())).rejects.toThrow();
    await expect(store.open("../outside")).rejects.toThrow();
    await expect(store.startUpload("../outside", 10)).rejects.toThrow();
    // A folder that has the name of a key is no stored file.
    const aFolder = newStorageKey();
    await mkdir(path.join(folder(), aFolder));
    expect(await store.size(aFolder)).toBeNull();
    // The note that an upload was started is not itself a stored file.
    const key = newStorageKey();
    await store.startUpload(key, 10);
    expect(await store.size(key)).toBeNull();
    await expect(store.open(key)).rejects.toThrow();
  });
});

describe("where files are kept", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the folder FILES_DIR names; in production there is none unless one was chosen", async () => {
    expect(localFileStore()).toBeInstanceOf(LocalFileStore);
    expect(localFileStore()!.folder).toBe(path.resolve(folder()));
    const key = await storeFile(sampleFile.pdf());
    expect(await fileStore().size(key)).toBe(sampleFile.pdf().length);
    vi.stubEnv("NODE_ENV", "production");
    expect(localFileStore()).toBeInstanceOf(LocalFileStore);
    expect(await fileStore().size(key)).toBe(sampleFile.pdf().length);
    vi.stubEnv("FILES_DIR", "");
    expect(localFileStore()).toBeNull();
    expect(() => fileStore()).toThrow(FILES_NOT_SET_UP);
    expect(() => fileStore()).toThrow(AppError);
    expect(FILES_NOT_SET_UP).toBe(
      "Files can't be kept yet, because the place to keep them has not been set up. Whoever looks after the app needs to do that. Nothing was saved.",
    );
    // Outside production the app falls back to a folder beside its development database
    // (never to the folder the app itself runs in, also when FILES_DIR is there but empty).
    vi.stubEnv("NODE_ENV", "development");
    expect(localFileStore()).toBeInstanceOf(LocalFileStore);
    expect(localFileStore()!.folder).toBe(path.resolve(".data/files"));
    vi.stubEnv("FILES_DIR", undefined);
    expect(localFileStore()!.folder).toBe(path.resolve(".data/files"));
    vi.stubEnv("NODE_ENV", "production");
    expect(localFileStore()).toBeNull();
  });
});

describe("what kind of file it is", () => {
  const kindOf = (bytes: Uint8Array, name: string, size = bytes.length) => {
    const found = findKind(bytes, size, name);
    return found.kind ?? found.refusal;
  };

  it("a PDF, a picture and a HEIC photo are told by their first bytes alone, whatever the name says", () => {
    for (const name of ["Plan.pdf", "Plan", "Plan.txt", "Plan.html", "Plan.docx", ""]) {
      expect(kindOf(sampleFile.pdf(), name), name).toBe("pdf");
      expect(kindOf(sampleFile.jpeg(), name), name).toBe("jpeg");
      expect(kindOf(sampleFile.png(), name), name).toBe("png");
      expect(kindOf(sampleFile.webp(), name), name).toBe("webp");
      expect(kindOf(sampleFile.heic(), name), name).toBe("heic");
    }
  });

  it("the name never makes a file one of the kinds shown in the app", () => {
    for (const name of ["page.pdf", "page.jpg", "page.jpeg", "page.png", "page.webp", "page.heic"]) {
      expect(kindOf(sampleFile.html(), name), name).toBe("unknown");
      expect(kindOf(sampleFile.svg(), name), name).toBe("unknown");
      expect(kindOf(sampleFile.text(), name), name).toBe("unknown");
      expect(kindOf(sampleFile.zip(), name), name).toBe("unknown");
    }
  });

  it("each mark has to be whole, and at the very start", () => {
    const ascii = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
    expect(kindOf(ascii("%PDF"), "a.pdf")).toBe("unknown");
    expect(kindOf(ascii(" %PDF-1.7"), "a.pdf")).toBe("unknown");
    expect(kindOf(new Uint8Array([0xff, 0xd8]), "a.jpg")).toBe("unknown");
    expect(kindOf(new Uint8Array([0xff, 0xd8, 0x00]), "a.jpg")).toBe("unknown");
    expect(kindOf(sampleFile.png().subarray(0, 7), "a.png")).toBe("unknown");
    expect(kindOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00]), "a.png")).toBe("unknown");
    // "RIFF" alone is also how sound and video files start.
    expect(kindOf(ascii("RIFF$\0\0\0WAVEfmt "), "a.webp")).toBe("unknown");
    expect(kindOf(ascii("RIFF$\0\0\0WEB"), "a.webp")).toBe("unknown");
    expect(kindOf(ascii("XXXX$\0\0\0WEBPVP8 "), "a.webp")).toBe("unknown");
    expect(kindOf(new Uint8Array(0), "a.pdf")).toBe("unknown");
  });

  it("a HEIC photo names itself at its start; a video or another kind of picture that starts alike is not one", () => {
    const ascii = (text: string) => [...Buffer.from(text, "latin1")];
    const box = (major: string, others: string[] = []) => new Uint8Array([0, 0, 0, 16 + others.length * 4, ...ascii("ftyp"), ...ascii(major), 0, 0, 0, 0, ...others.flatMap(ascii), ...ascii("heic and more")]);
    for (const brand of ["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]) expect(kindOf(box(brand), "photo"), brand).toBe("heic");
    expect(kindOf(box("mif1", ["mif1", "heic"]), "photo")).toBe("heic");
    expect(kindOf(box("msf1", ["hevc"]), "photo")).toBe("heic");
    // "mif1" with no HEIC name in its own list (the words after the list do not count).
    expect(kindOf(box("mif1", ["mif1", "avif"]), "photo.heic")).toBe("unknown");
    expect(kindOf(box("mif1"), "photo.heic")).toBe("unknown");
    expect(kindOf(box("avif", ["heic"]), "photo.heic")).toBe("unknown");
    expect(kindOf(box("isom", ["mp42"]), "film.heic")).toBe("unknown");
    expect(kindOf(box("qt  "), "film.mov")).toBe("unknown");
    expect(kindOf(new Uint8Array([0, 0, 0, 24, ...ascii("ftypheic")]), "cut.heic")).toBe("unknown");
    expect(kindOf(new Uint8Array([0, 0, 0, 24, ...ascii("xxxxheic"), 0, 0, 0, 0]), "photo.heic")).toBe("unknown");
    // A first box that says it is 4 GB long: only the bytes that are there are looked at (and at once, not for minutes).
    expect(kindOf(new Uint8Array([0xff, 0xff, 0xff, 0xff, ...ascii("ftypmif1"), 0, 0, 0, 0, ...ascii("mif1avif")]), "photo.heic")).toBe("unknown");
    expect(kindOf(new Uint8Array([0xff, 0xff, 0xff, 0xff, ...ascii("ftypmif1"), 0, 0, 0, 0, ...ascii("mif1heic")]), "photo.heic")).toBe("heic");
  });

  it("Word and Excel need the mark of their container, and the name's ending says which of the two", () => {
    for (const container of [sampleFile.zip(), sampleFile.ole()]) {
      expect(kindOf(container, "Lease.docx")).toBe("word");
      expect(kindOf(container, "Lease.doc")).toBe("word");
      expect(kindOf(container, "LEASE.DOCX")).toBe("word");
      expect(kindOf(container, "Budget.xlsx")).toBe("excel");
      expect(kindOf(container, "Budget.xls")).toBe("excel");
      expect(kindOf(container, "Budget.v2.XLS")).toBe("excel");
      // The container alone is not enough: a zip file, a slide deck, a file with no ending.
      for (const name of ["Archive.zip", "Slides.pptx", "Macros.docm", "Lease", "docx", "Lease.docx.zip", ""]) expect(kindOf(container, name), name).toBe("unknown");
    }
    // The ending alone is not enough either.
    for (const name of ["Lease.docx", "Lease.doc", "Budget.xlsx", "Budget.xls"]) {
      expect(kindOf(sampleFile.html(), name), name).toBe("not_office");
      expect(kindOf(sampleFile.text("{\\rtf1 really a text file}"), name), name).toBe("not_office");
      expect(kindOf(new Uint8Array([0x50, 0x4b, 0x05, 0x06]), name), name).toBe("not_office");
      expect(kindOf(new Uint8Array([0x50, 0x4b, 0x03]), name), name).toBe("not_office");
      expect(kindOf(new Uint8Array([0xd0, 0xcf, 0x11]), name), name).toBe("not_office");
    }
  });

  it("CSV and plain text go by the name's ending and have to be text: UTF-8 with no zero byte", () => {
    expect(kindOf(sampleFile.csv(), "Orders.csv")).toBe("csv");
    expect(kindOf(sampleFile.csv(), "ORDERS.CSV")).toBe("csv");
    expect(kindOf(sampleFile.text(), "Notes.txt")).toBe("text");
    expect(kindOf(sampleFile.text(`Caf${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x1f331)}`), "Notes.txt")).toBe("text");
    // Text with no ending that says so is not taken: nothing in it says what it is.
    for (const name of ["Notes", "Notes.md", "Notes.json", "Notes.txt.bak", "page.html", "drawing.svg", "script.js"]) expect(kindOf(sampleFile.text(), name), name).toBe("unknown");
    // A web page or a drawing is kept only as the plain text it claims to be (it is then always sent as a download).
    expect(kindOf(sampleFile.html(), "page.txt")).toBe("text");
    expect(kindOf(sampleFile.svg(), "drawing.csv")).toBe("csv");
    // Not text: a zero byte, bytes that are no UTF-8, text in two-byte characters.
    expect(kindOf(new Uint8Array([0x61, 0x00, 0x62]), "Notes.txt")).toBe("not_text");
    expect(kindOf(new Uint8Array([0x61, 0xff, 0x62]), "Notes.txt")).toBe("not_text");
    expect(kindOf(new Uint8Array([0xc3, 0x28]), "Orders.csv")).toBe("not_text");
    expect(kindOf(new Uint8Array(Buffer.from("vendor,amount", "utf16le")), "Orders.csv")).toBe("not_text");
  });

  it("only the first 8,000 bytes of a text file are looked at, and a character cut in two at their end is fine", () => {
    const leaf = new Uint8Array(Buffer.from(String.fromCodePoint(0x1f331), "utf8"));
    expect(leaf.length).toBe(4);
    const start = new Uint8Array(8000).fill(0x61);
    start.set(leaf.subarray(0, 2), 7998);
    // The file goes on after these bytes: the half character is the start of a whole one.
    expect(isPlainText(start, false)).toBe(true);
    expect(kindOf(start, "Long.txt", 20_000)).toBe("text");
    // These bytes are the whole file: it ends in half a character.
    expect(isPlainText(start, true)).toBe(false);
    expect(kindOf(start, "Long.txt", 8000)).toBe("not_text");
    // A zero byte among them is found wherever it is.
    const withZero = new Uint8Array(8000).fill(0x61);
    withZero[7999] = 0;
    expect(kindOf(withZero, "Long.txt", 20_000)).toBe("not_text");
  });

  it("says in plain words why a file was not taken", () => {
    expect(kindRefusalSentence("unknown", "page.html")).toBe(
      '"page.html" is not a kind of file the app keeps, so it was not kept. It keeps PDFs, photos, Word files, Excel and other spreadsheet files, and plain text files.',
    );
    expect(kindRefusalSentence("not_office", "Lease.doc")).toBe(
      '"Lease.doc" is named like a Word or Excel file, but it is not one inside, so it was not kept. Open it and save it again as a Word or Excel file, or as a PDF, then choose it again.',
    );
    expect(kindRefusalSentence("not_text", "Orders.csv")).toBe(
      '"Orders.csv" could not be read as plain text, so it was not kept. Save it again as plain text (UTF-8) or as a PDF, then choose it again.',
    );
  });

  it("reads the ending of a name", () => {
    expect(["Plan.PDF", "a.b.Docx", "Plan", "", ".txt", "Plan."].map(nameEnding)).toEqual(["pdf", "docx", "", "", "txt", ""]);
  });
});

describe("how a stored file is sent", () => {
  it("every kind has one fixed type, and only the four viewable kinds are shown in the page", () => {
    expect(Object.fromEntries(DOC_KINDS.map((kind) => [kind, contentTypeOf(kind)]))).toEqual({
      pdf: "application/pdf",
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      heic: "image/heic",
      word: "application/octet-stream",
      excel: "application/octet-stream",
      csv: "text/csv; charset=utf-8",
      text: "text/plain; charset=utf-8",
    });
    expect(DOC_KINDS.filter(shownInPage)).toEqual(["pdf", "jpeg", "png", "webp"]);
    expect(DOC_KINDS.filter(isViewableKind)).toEqual(["pdf", "jpeg", "png", "webp"]);
    // Nothing is ever sent as a web page, a script or a drawing a browser would run.
    for (const kind of DOC_KINDS) expect(contentTypeOf(kind)).not.toMatch(/html|svg|xml|javascript/);
  });

  it("a download gets the document's name, made safe, with the ending of its kind when the name has none", () => {
    expect(downloadName("Sign permit.pdf", "pdf")).toBe("Sign permit.pdf");
    expect(downloadName("Sign permit", "pdf")).toBe("Sign permit.pdf");
    expect(downloadName("Sign permit.PDF", "pdf")).toBe("Sign permit.PDF");
    expect(downloadName("IMG_0012.jpeg", "jpeg")).toBe("IMG_0012.jpeg");
    expect(downloadName("Front of the shop", "jpeg")).toBe("Front of the shop.jpg");
    expect(downloadName("Front of the shop.png", "jpeg")).toBe("Front of the shop.png.jpg");
    expect(downloadName("page.html", "text")).toBe("page.html.txt");
    expect(downloadName("drawing.svg", "csv")).toBe("drawing.svg.csv");
    expect(downloadName("Photo", "heic")).toBe("Photo.heic");
    expect(downloadName("Photo.HEIF", "heic")).toBe("Photo.HEIF");
    expect(downloadName("Notes.", "text")).toBe("Notes.txt");
    // What a file name cannot hold on some computer becomes a space; a name is never empty or hidden.
    expect(downloadName('Permit: "final" <v2> / copy?*|\\.pdf', "pdf")).toBe("Permit final v2 copy .pdf");
    expect(downloadName("../../etc/passwd", "text")).toBe("etc passwd.txt");
    expect(downloadName("...", "pdf")).toBe("pdf.pdf");
    expect(downloadName(".htaccess", "text")).toBe("htaccess.txt");
    expect(downloadName(`Caf${String.fromCodePoint(0xe9)} menu`, "pdf")).toBe(`Caf${String.fromCodePoint(0xe9)} menu.pdf`);
    expect(downloadName("x".repeat(400), "pdf")).toBe(`${"x".repeat(150)}.pdf`);
    // Signs that are not letters at all (a line break, and the ones that cannot be seen) become one space.
    expect(downloadName("Line one\r\nline two\u0000\u007f\u0085.txt", "text")).toBe("Line one line two .txt");
    // A name that is cut does not end in a space.
    expect(downloadName(`${"x".repeat(149)} and the rest`, "pdf")).toBe(`${"x".repeat(149)}.pdf`);
    // Nor in half a character: a small picture is kept as two halves, and a cut between them leaves no half behind.
    const leaf = String.fromCodePoint(0x1f33f);
    expect(leaf).toHaveLength(2);
    expect(downloadName(`${"a".repeat(148)}${leaf}.pdf`, "pdf")).toBe(`${"a".repeat(148)}${leaf}.pdf`);
    expect(downloadName(`${"a".repeat(149)}${leaf}.pdf`, "pdf")).toBe(`${"a".repeat(149)}.pdf`);
    expect(downloadName(`${"a".repeat(150)}${leaf}.pdf`, "pdf")).toBe(`${"a".repeat(150)}.pdf`);
    for (const letters of [147, 148, 149, 150]) {
      const cut = downloadName(`${"a".repeat(letters)}${leaf}${leaf}.pdf`, "pdf");
      expect(cut.isWellFormed(), `${letters} letters`).toBe(true);
      expect(() => contentDisposition("attachment", cut), `${letters} letters`).not.toThrow();
    }
  });

  it("a Word or Excel file whose name lost its ending gets the one its container goes with", () => {
    expect(downloadName("Lease", "word", sampleFile.zip())).toBe("Lease.docx");
    expect(downloadName("Lease", "word", sampleFile.ole())).toBe("Lease.doc");
    expect(downloadName("Budget", "excel", sampleFile.zip())).toBe("Budget.xlsx");
    expect(downloadName("Budget", "excel", sampleFile.ole())).toBe("Budget.xls");
    expect(downloadName("Budget", "excel")).toBe("Budget.xlsx");
    expect(downloadName("Budget.xls", "excel", sampleFile.zip())).toBe("Budget.xls");
    expect(downloadName("Lease.doc", "word")).toBe("Lease.doc");
    expect([endingFor("word", sampleFile.ole()), endingFor("pdf", sampleFile.ole()), endingFor("jpeg")]).toEqual(["doc", "pdf", "jpg"]);
    // Only Word and Excel have an older ending to fall back on: a photo never gets its second ending this way.
    expect([endingFor("jpeg", sampleFile.ole()), endingFor("heic", sampleFile.ole())]).toEqual(["jpg", "heic"]);
    expect(downloadName("Front of the shop", "jpeg", sampleFile.ole())).toBe("Front of the shop.jpg");
    expect([hasEndingOf("word", "a.DOC"), hasEndingOf("word", "a.xls"), hasEndingOf("jpeg", "a.jpg"), hasEndingOf("jpeg", "a")]).toEqual([true, false, true, false]);
  });

  it("the name travels in the two forms browsers read, and cannot break out of its header", () => {
    expect(contentDisposition("attachment", "Sign permit.pdf")).toBe(`attachment; filename="Sign permit.pdf"; filename*=UTF-8''Sign%20permit.pdf`);
    expect(contentDisposition("inline", `Caf${String.fromCodePoint(0xe9)} menu.pdf`)).toBe(`inline; filename="Caf_ menu.pdf"; filename*=UTF-8''Caf%C3%A9%20menu.pdf`);
    expect(contentDisposition("attachment", `a"b\\c\r\nSet-Cookie: x=1.txt`)).toBe(`attachment; filename="a_b_c__Set-Cookie: x=1.txt"; filename*=UTF-8''a%22b%5Cc%0D%0ASet-Cookie%3A%20x%3D1.txt`);
    expect(contentDisposition("attachment", "it's (a) *file*.txt")).toBe(`attachment; filename="it's (a) *file*.txt"; filename*=UTF-8''it%27s%20%28a%29%20%2Afile%2A.txt`);
    // Half a character never stops the header from being made: it travels as the sign for "not a character".
    const leaf = String.fromCodePoint(0x1f33f);
    const [firstHalf, secondHalf] = [leaf.charAt(0), leaf.charAt(1)];
    expect(contentDisposition("inline", `Fern ${firstHalf}.pdf`)).toBe(`inline; filename="Fern _.pdf"; filename*=UTF-8''Fern%20%EF%BF%BD.pdf`);
    expect(contentDisposition("inline", `Fern ${secondHalf}.pdf`)).toBe(`inline; filename="Fern _.pdf"; filename*=UTF-8''Fern%20%EF%BF%BD.pdf`);
    expect(contentDisposition("inline", `Fern ${firstHalf}${secondHalf}.pdf`)).toBe(`inline; filename="Fern __.pdf"; filename*=UTF-8''Fern%20%F0%9F%8C%BF.pdf`);
  });
});

describe("the words for a file", () => {
  it("its type is a plain word, and every kind of picture is a Photo", () => {
    expect(DOC_KIND_WORDS).toEqual({ pdf: "PDF", jpeg: "Photo", png: "Photo", webp: "Photo", heic: "Photo", word: "Word", excel: "Excel", csv: "Spreadsheet", text: "Text" });
  });

  it("its size is said in KB or MB, and a very small one is only called small: never in bytes", () => {
    expect([0, 1, 2, 1023, 1024, 1536, 340 * 1024, 1024 * 1024 - 1, 1024 * 1024, 1.2 * 1024 * 1024, 1.25 * 1024 * 1024, 9.96 * 1024 * 1024, MAX_FILE_BYTES].map(formatFileSize)).toEqual([
      "Under 1 KB",
      "Under 1 KB",
      "Under 1 KB",
      "Under 1 KB",
      "1 KB",
      "2 KB",
      "340 KB",
      "1 MB",
      "1 MB",
      "1.2 MB",
      "1.3 MB",
      "10 MB",
      "25 MB",
    ]);
  });

  it("the file chooser offers the kinds the app keeps, and neither HEIC nor every kind of picture", () => {
    const offered = FILE_INPUT_ACCEPT.split(",");
    for (const wanted of ["image/jpeg", "image/png", "image/webp", "application/pdf", "text/csv", "text/plain", ".docx", ".xlsx", ".doc", ".xls"]) expect(offered).toContain(wanted);
    expect(FILE_INPUT_ACCEPT).not.toMatch(/heic|heif|image\/\*|svg|html/i);
  });
});
