import { rename } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSystem } from "@/db/client";
import { documents } from "@/db/schema";
import { recordDocument, removeDocument, renameDocument } from "@/lib/documents";
import { FILES_NOT_SET_UP, FILE_CUT_SHORT, UPLOAD_ALREADY_USED, UPLOAD_NOT_STARTED, newStorageKey, readRange } from "@/lib/files";
import type { Actor } from "@/lib/permissions";
import { removeUser } from "@/lib/users";
import { actorFor, insertUser, withTestDatabase } from "./helpers/db";
import { bytesOf, sampleFile, storeFile, streamOf, testStore, withTestFiles } from "./helpers/files";

/**
 * The two addresses that carry the bytes of a file: the one a browser
 * sends a file to (when files are kept in a folder on the computer that
 * runs the app), and the one every file is served from. Neither is behind
 * a layout, so each checks the sign-in itself; these tests call them the
 * way the framework does, with a request.
 *
 * The signed-in person and the refresh after a successful change are
 * stood in for, as in tests/actions.test.ts. Everything else is the real
 * thing: the database, and a folder of files of the test's own.
 */
const signedIn: { actor: Actor | null } = { actor: null };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => signedIn.actor }));

const { PUT } = await import("@/app/(app)/documents/upload/route");
const { GET } = await import("@/app/(app)/documents/[id]/file/route");
const { startUploadAction } = await import("@/app/(app)/documents/actions");

withTestDatabase();
withTestFiles();

const SITE = "http://localhost:3111";
const SIGNED_OUT =
  "You have been signed out, so this was not saved. To keep what you typed, leave this page open, sign in again in a new browser tab, then come back to this page and press the button again.";
const NO_PERMISSION = "You don't have permission to do that.";
const NOT_FROM_THE_APP = "That did not come from a page of this app, so nothing was saved.";
const TOO_LARGE = "That file is larger than 25 MB, which is the most the app keeps in one file. Nothing was saved.";
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

let kale: Actor;
let casey: Actor;
let karen: Actor;

beforeAll(async () => {
  kale = await actorFor("kale@example.com");
  casey = await actorFor("casey@example.com");
  karen = await insertUser("Karen", "karen@example.com", "advisor");
});
beforeEach(() => {
  signedIn.actor = kale;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The request a page of the app sends with one file, with `headers` changed or (given as null) left out. */
function sending(key: string | null, bytes: Uint8Array | ReadableStream<Uint8Array> | null, headers: Record<string, string | null> = {}): Request {
  const all: Record<string, string | null> = {
    origin: SITE,
    host: "localhost:3111",
    ...(bytes instanceof Uint8Array ? { "content-length": String(bytes.length) } : {}),
    ...headers,
  };
  const kept = Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null));
  const address = `${SITE}/documents/upload${key === null ? "" : `?key=${encodeURIComponent(key)}`}`;
  return new Request(address, { method: "PUT", body: bytes, headers: kept, duplex: "half" } as RequestInit);
}
/** Send it, and hand back the status and the answer as the page reads it. */
async function put(request: Request): Promise<{ status: number; answer: { ok: boolean; error?: string; data?: { size: number } }; cache: string | null }> {
  const response = await PUT(request);
  expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  return { status: response.status, answer: await response.json(), cache: response.headers.get("cache-control") };
}
/** A key an upload was started for, the way a page gets one. */
async function started(): Promise<string> {
  const result = await startUploadAction();
  if (!result.ok || !result.data) throw new Error("The upload could not be started.");
  expect(result.data.url).toBe(`/documents/upload?key=${result.data.key}`);
  return result.data.key;
}
const stored = (key: string) => testStore().size(key);

describe("sending a file to the app", () => {
  it("puts the bytes away under the key the upload was started with, and writes nothing down yet", async () => {
    const bytes = sampleFile.pdf("sent by a page");
    const key = await started();
    const sent = await put(sending(key, bytes));
    expect(sent).toEqual({ status: 200, answer: { ok: true, data: { size: bytes.length } }, cache: "no-store" });
    expect(await bytesOf(await testStore().open(key))).toEqual(bytes);
    expect(await asSystem((db) => db.select().from(documents).where(eq(documents.storageKey, key)))).toEqual([]);
    // The page then records it, and the document is there.
    const { id } = await recordDocument(kale, { key, name: "Sent by a page.pdf" });
    expect((await asSystem((db) => db.select().from(documents).where(eq(documents.id, id))))[0]).toMatchObject({ kind: "pdf", sizeBytes: bytes.length, storageKey: key });
  });

  it("takes a file that arrives in pieces, with or without its size said first", async () => {
    const bytes = new Uint8Array(Array.from({ length: 5000 }, (_, i) => (i * 13) % 256));
    bytes.set(sampleFile.png());
    const said: Record<string, string>[] = [{}, { "content-length": "5000" }, { "content-length": "not a number" }];
    for (const headers of said) {
      const key = await started();
      expect((await put(sending(key, streamOf(bytes, 700), headers))).answer).toEqual({ ok: true, data: { size: 5000 } });
      expect(await bytesOf(await testStore().open(key))).toEqual(bytes);
    }
  });

  it("only from one of the app's own pages: the site the request names is the site it was sent to", async () => {
    const bytes = sampleFile.pdf();
    const refused = async (headers: Record<string, string | null>) => {
      const key = await started();
      // (A body that would say so if anyone read it: a refused request is not even looked at.)
      let read = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            read = true;
            controller.enqueue(bytes);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const sent = await put(sending(key, body, headers));
      expect([await stored(key), read]).toEqual([null, false]);
      return [sent.status, sent.answer];
    };
    const NO = [403, { ok: false, error: NOT_FROM_THE_APP }];
    // It does not say where it comes from, or says "nowhere".
    expect(await refused({ origin: null })).toEqual(NO);
    expect(await refused({ origin: "null" })).toEqual(NO);
    expect(await refused({ origin: "" })).toEqual(NO);
    expect(await refused({ origin: "not an address" })).toEqual(NO);
    // Another site, another port of this computer, a look-alike.
    expect(await refused({ origin: "https://example.com" })).toEqual(NO);
    expect(await refused({ origin: "http://localhost:4000" })).toEqual(NO);
    expect(await refused({ origin: "http://localhost:3111.example.com" })).toEqual(NO);
    expect(await refused({ origin: "http://localhost" })).toEqual(NO);
    // The page it came from (Referer) is never asked: the app tells browsers not to send it.
    expect(await refused({ origin: null, referer: `${SITE}/documents` })).toEqual(NO);
    // Behind another server, the forwarded host is the site, not the host that server used.
    expect(await refused({ "x-forwarded-host": "manual.example.com" })).toEqual(NO);
    expect(await refused({ origin: "https://manual.example.com", "x-forwarded-host": "other.example.com", host: "manual.example.com" })).toEqual(NO);
    expect(await refused({ origin: "https://manual.example.com", "x-forwarded-host": "other.example.com, manual.example.com", host: "10.0.0.5:3000" })).toEqual(NO);
    expect(await refused({ host: null })).toEqual(NO);

    const taken = async (headers: Record<string, string | null>) => {
      const key = await started();
      const sent = await put(sending(key, bytes, headers));
      return [sent.status, sent.answer.ok, await stored(key)];
    };
    const YES = [200, true, bytes.length];
    expect(await taken({})).toEqual(YES);
    expect(await taken({ origin: "https://manual.example.com", "x-forwarded-host": "manual.example.com", host: "10.0.0.5:3000" })).toEqual(YES);
    expect(await taken({ origin: "https://manual.example.com", "x-forwarded-host": "manual.example.com, 10.0.0.5", host: "10.0.0.5:3000" })).toEqual(YES);
    // (A space before the comma between two forwarded hosts is not part of the first one's name.)
    expect(await taken({ origin: "https://manual.example.com", "x-forwarded-host": "manual.example.com , 10.0.0.5", host: "10.0.0.5:3000" })).toEqual(YES);
    expect(await taken({ origin: "https://manual.example.com", host: "manual.example.com" })).toEqual(YES);
    expect(await taken({ referer: "https://example.com/elsewhere" })).toEqual(YES);
  });

  it("only from someone who is signed in and may manage records", async () => {
    const bytes = sampleFile.pdf();
    const key = await started();
    signedIn.actor = null;
    expect(await put(sending(key, bytes))).toMatchObject({ status: 200, answer: { ok: false, error: SIGNED_OUT } });
    signedIn.actor = karen;
    expect(await put(sending(key, bytes))).toMatchObject({ status: 200, answer: { ok: false, error: NO_PERMISSION } });
    expect(await stored(key)).toBeNull();
    signedIn.actor = casey;
    expect((await put(sending(key, bytes))).answer).toEqual({ ok: true, data: { size: bytes.length } });
  });

  it("only under a key the app started an upload for, and only once", async () => {
    const bytes = sampleFile.pdf();
    const NOT_STARTED = { ok: false, error: UPLOAD_NOT_STARTED };
    const madeUp = newStorageKey();
    expect((await put(sending(madeUp, bytes))).answer).toEqual(NOT_STARTED);
    expect(await stored(madeUp)).toBeNull();
    expect((await put(sending(null, bytes))).answer).toEqual(NOT_STARTED);
    expect((await put(sending("", bytes))).answer).toEqual(NOT_STARTED);
    expect((await put(sending("../../outside", bytes))).answer).toEqual(NOT_STARTED);
    const key = await started();
    expect((await put(sending(`${key}.upload`, bytes))).answer).toEqual(NOT_STARTED);
    expect((await put(sending(`A${key.slice(1)}`, bytes))).answer).toEqual(NOT_STARTED);
    expect(await stored(key)).toBeNull();
    // Sent once it is kept; sent again nothing changes.
    const again = await started();
    expect((await put(sending(again, bytes))).answer.ok).toBe(true);
    expect((await put(sending(again, sampleFile.pdf("something else")))).answer).toEqual({ ok: false, error: UPLOAD_ALREADY_USED });
    expect(await bytesOf(await testStore().open(again))).toEqual(bytes);
  });

  it("no bigger than the upload allows, and not empty", async () => {
    // (An upload started for a small file, so that the test does not need 25 MB.)
    const small = async () => {
      const key = newStorageKey();
      await testStore().startUpload(key, 1000);
      return key;
    };
    const big = new Uint8Array(1001).fill(7);
    for (const body of [big, streamOf(big, 300)]) {
      const key = await small();
      expect(await put(sending(key, body))).toMatchObject({ status: 200, answer: { ok: false, error: TOO_LARGE } });
      expect(await stored(key)).toBeNull();
    }
    // The size the request says is not believed: it is counted.
    const lying = await small();
    expect((await put(sending(lying, streamOf(big, 300), { "content-length": "10" }))).answer).toEqual({ ok: false, error: TOO_LARGE });
    expect(await stored(lying)).toBeNull();
    // It is still held against what arrives: a file that stops before the size the request said is not kept.
    const cut = await small();
    expect((await put(sending(cut, streamOf(big.subarray(0, 40), 300), { "content-length": "50" }))).answer).toEqual({ ok: false, error: FILE_CUT_SHORT });
    expect(await stored(cut)).toBeNull();
    const fits = await small();
    expect((await put(sending(fits, big.subarray(0, 1000)))).answer).toEqual({ ok: true, data: { size: 1000 } });
    const empty = await small();
    expect((await put(sending(empty, null))).answer).toEqual({ ok: false, error: "That file is empty, so there is nothing to keep. Nothing was saved." });
    expect((await put(sending(empty, new Uint8Array(0)))).answer.ok).toBe(false);
    expect(await stored(empty)).toBeNull();
    // A real upload is started for 25 MB.
    const result = await startUploadAction();
    expect(result).toMatchObject({ ok: true, data: { maxBytes: 26_214_400, method: "PUT", headers: {} } });
  });

  it("refuses in plain words where no place to keep files has been set up", async () => {
    const key = await started();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FILES_DIR", "");
    expect(await put(sending(key, sampleFile.pdf()))).toMatchObject({ status: 200, answer: { ok: false, error: FILES_NOT_SET_UP } });
    expect(await startUploadAction()).toEqual({ ok: false, error: FILES_NOT_SET_UP });
  });
});

describe("serving a file", () => {
  /** A document of this kind in the library, by its name. */
  async function kept(name: string, bytes: Uint8Array): Promise<string> {
    return (await recordDocument(kale, { key: await storeFile(bytes), name })).id;
  }
  const fetchFile = (id: string, headers: Record<string, string> = {}, query = "") =>
    GET(new Request(`${SITE}/documents/${id}/file${query}`, { headers }), { params: Promise.resolve({ id }) });
  /** The headers that say how the file is to be treated. */
  const treated = (response: Response) => ({
    status: response.status,
    type: response.headers.get("content-type"),
    disposition: response.headers.get("content-disposition"),
    sniff: response.headers.get("x-content-type-options"),
    cache: response.headers.get("cache-control"),
    ranges: response.headers.get("accept-ranges"),
    length: response.headers.get("content-length"),
  });

  it("hands a signed-in reader the file byte for byte, with its own type and nothing kept on the way", async () => {
    const bytes = sampleFile.pdf("served");
    const id = await kept("Sign permit.pdf", bytes);
    for (const reader of [kale, casey, karen]) {
      signedIn.actor = reader;
      const response = await fetchFile(id);
      expect(treated(response)).toEqual({
        status: 200,
        type: "application/pdf",
        disposition: `inline; filename="Sign permit.pdf"; filename*=UTF-8''Sign%20permit.pdf`,
        sniff: "nosniff",
        cache: "private, no-store",
        ranges: "bytes",
        length: String(bytes.length),
      });
      expect(await bytesOf(response.body)).toEqual(bytes);
    }
  });

  it("checks the sign-in on every request", async () => {
    const id = await kept("Private.pdf", sampleFile.pdf("private"));
    signedIn.actor = null;
    for (const response of [await fetchFile(id), await fetchFile(id, { range: "bytes=0-3" }), await fetchFile(id, {}, "?download=1"), await fetchFile(NO_SUCH_ID)]) {
      expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("content-disposition")]).toEqual([
        401,
        "text/plain; charset=utf-8",
        "private, no-store",
        null,
      ]);
      expect(await response.text()).toBe("You have been signed out. Sign in again, then open the file again.");
      // (A refusal is plain text and is to be read as nothing else.)
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
    // Someone who was removed has a session that no longer counts; were one still to arrive, the database shows them nothing.
    const gone = await insertUser("Gus", "gus@example.com", "owner");
    await removeUser(kale, gone.id);
    signedIn.actor = gone;
    expect((await fetchFile(id)).status).toBe(404);
  });

  it("shows only the four kinds the app shows; every other kind is always a download, with a fixed type", async () => {
    const served = async (name: string, bytes: Uint8Array, query = "") => {
      const response = await fetchFile(await kept(name, bytes), {}, query);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      return [response.headers.get("content-type"), response.headers.get("content-disposition")?.split(";")[0], response.status];
    };
    expect(await served("a.pdf", sampleFile.pdf("k1"))).toEqual(["application/pdf", "inline", 200]);
    expect(await served("a.jpg", sampleFile.jpeg("k2"))).toEqual(["image/jpeg", "inline", 200]);
    expect(await served("a.png", sampleFile.png("k3"))).toEqual(["image/png", "inline", 200]);
    expect(await served("a.webp", sampleFile.webp("k4"))).toEqual(["image/webp", "inline", 200]);
    expect(await served("a.heic", sampleFile.heic("k5"))).toEqual(["image/heic", "attachment", 200]);
    expect(await served("a.docx", sampleFile.zip("k6"))).toEqual(["application/octet-stream", "attachment", 200]);
    expect(await served("a.xls", sampleFile.ole("k7"))).toEqual(["application/octet-stream", "attachment", 200]);
    expect(await served("a.csv", sampleFile.csv("k8,1\n"))).toEqual(["text/csv; charset=utf-8", "attachment", 200]);
    expect(await served("a.txt", sampleFile.text("k9"))).toEqual(["text/plain; charset=utf-8", "attachment", 200]);
    // A web page or a drawing that was kept as the plain text it claimed to be never runs: it is a download of plain text.
    expect(await served("page.txt", sampleFile.html())).toEqual(["text/plain; charset=utf-8", "attachment", 200]);
    expect(await served("drawing.csv", sampleFile.svg())).toEqual(["text/csv; charset=utf-8", "attachment", 200]);
    // "Download" makes a download of the kinds that are shown; nothing makes a page of the kinds that are not.
    expect(await served("b.pdf", sampleFile.pdf("k10"), "?download=1")).toEqual(["application/pdf", "attachment", 200]);
    expect(await served("b.png", sampleFile.png("k11"), "?download=1")).toEqual(["image/png", "attachment", 200]);
    expect(await served("c.pdf", sampleFile.pdf("k12"), "?download=0")).toEqual(["application/pdf", "inline", 200]);
    expect(await served("c.txt", sampleFile.text("k13"), "?download=0")).toEqual(["text/plain; charset=utf-8", "attachment", 200]);
    expect(await served("c.docx", sampleFile.zip("k14"), "?inline=1")).toEqual(["application/octet-stream", "attachment", 200]);
  });

  it("names the file after the document, made safe, with the ending of its kind", async () => {
    const named = async (id: string) => (await fetchFile(id)).headers.get("content-disposition");
    const photo = await kept("IMG_0077.jpg", sampleFile.jpeg("named"));
    await renameDocument(kale, photo, `Caf${String.fromCodePoint(0xe9)}: "front" / side`);
    expect(await named(photo)).toBe(`inline; filename="Caf_ front side.jpg"; filename*=UTF-8''Caf%C3%A9%20front%20side.jpg`);
    // A Word or Excel file that was renamed without its ending gets the one its container goes with.
    const newer = await kept("Lease.docx", sampleFile.zip("newer"));
    const older = await kept("Budget.xls", sampleFile.ole("older"));
    await renameDocument(kale, newer, "Lease for the shop");
    await renameDocument(kale, older, "Budget 2026");
    expect(await named(newer)).toBe(`attachment; filename="Lease for the shop.docx"; filename*=UTF-8''Lease%20for%20the%20shop.docx`);
    expect(await named(older)).toBe(`attachment; filename="Budget 2026.xls"; filename*=UTF-8''Budget%202026.xls`);
    await renameDocument(kale, older, "Budget 2026.xlsx");
    expect(await named(older)).toBe(`attachment; filename="Budget 2026.xlsx"; filename*=UTF-8''Budget%202026.xlsx`);
  });

  it("hands back a part of a file when one part is asked for", async () => {
    const bytes = new Uint8Array(Array.from({ length: 1000 }, (_, i) => (i * 31) % 256));
    bytes.set(sampleFile.pdf());
    const id = await kept("Long plan.pdf", bytes);
    const part = async (range: string) => {
      const response = await fetchFile(id, { range });
      return { status: response.status, range: response.headers.get("content-range"), length: response.headers.get("content-length"), body: await bytesOf(response.body), response };
    };
    const first = await part("bytes=0-99");
    expect([first.status, first.range, first.length]).toEqual([206, "bytes 0-99/1000", "100"]);
    expect(first.body).toEqual(bytes.subarray(0, 100));
    // A part is treated like the whole: the same type, name and rules.
    expect(treated(first.response)).toMatchObject({ type: "application/pdf", sniff: "nosniff", cache: "private, no-store", ranges: "bytes" });
    expect(first.response.headers.get("content-disposition")).toMatch(/^inline; filename="Long plan.pdf"/);
    const rest = await part("bytes=900-");
    expect([rest.status, rest.range, rest.length]).toEqual([206, "bytes 900-999/1000", "100"]);
    expect(rest.body).toEqual(bytes.subarray(900));
    const last = await part("bytes=-10");
    expect([last.status, last.range, last.length]).toEqual([206, "bytes 990-999/1000", "10"]);
    expect(last.body).toEqual(bytes.subarray(990));
    const one = await part("bytes=999-999");
    expect([one.status, one.range, one.body]).toEqual([206, "bytes 999-999/1000", bytes.subarray(999)]);
    // An end past the file's end is the file's end.
    const clipped = await part("bytes=950-5000");
    expect([clipped.status, clipped.range, clipped.length]).toEqual([206, "bytes 950-999/1000", "50"]);
    const everything = await part("bytes=0-");
    expect([everything.status, everything.range, everything.length]).toEqual([206, "bytes 0-999/1000", "1000"]);
    expect(everything.body).toEqual(bytes);
    // A part the file does not have.
    for (const range of ["bytes=1000-", "bytes=1000-1100", "bytes=5000-6000", "bytes=-0"]) {
      const missing = await fetchFile(id, { range });
      expect([missing.status, missing.headers.get("content-range"), missing.headers.get("accept-ranges")], range).toEqual([416, "bytes */1000", "bytes"]);
      expect(await missing.text()).toBe("That part of the file does not exist.");
    }
    // Anything that is not one part of bytes gets the whole file.
    for (const range of ["bytes=0-9,20-29", "pages=1-2", "bytes=", "bytes=-", "bytes=9-0", "bytes=a-b", "0-99", "bytes=0-99x"]) {
      const whole = await part(range);
      expect([whole.status, whole.range, whole.length], range).toEqual([200, null, "1000"]);
      expect(whole.body).toEqual(bytes);
    }
    // "Only if the file is still the one I have": the app hands out nothing to compare, so the whole file is sent.
    const guarded = await fetchFile(id, { range: "bytes=0-99", "if-range": '"some-mark"' });
    expect([guarded.status, guarded.headers.get("content-length")]).toEqual([200, "1000"]);
  });

  it("reads what part is asked for", () => {
    expect(readRange(null, 1000)).toEqual({ kind: "whole" });
    expect(readRange("", 1000)).toEqual({ kind: "whole" });
    expect(readRange(" bytes=5-9 ", 1000)).toEqual({ kind: "part", range: { start: 5, end: 9 } });
    expect(readRange("bytes=0-0", 1)).toEqual({ kind: "part", range: { start: 0, end: 0 } });
    expect(readRange("bytes=-5000", 1000)).toEqual({ kind: "part", range: { start: 0, end: 999 } });
    expect(readRange("bytes=-1", 1000)).toEqual({ kind: "part", range: { start: 999, end: 999 } });
    expect(readRange("bytes=999-", 1000)).toEqual({ kind: "part", range: { start: 999, end: 999 } });
    expect(readRange("bytes=1000-", 1000)).toEqual({ kind: "not_there" });
    expect(readRange("bytes=-5", 0)).toEqual({ kind: "not_there" });
    expect(readRange("bytes=0-", 0)).toEqual({ kind: "not_there" });
    expect(readRange(`bytes=0-${"9".repeat(30)}`, 1000)).toEqual({ kind: "whole" });
    expect(readRange(`bytes=${"9".repeat(30)}-`, 1000)).toEqual({ kind: "whole" });
    expect(readRange(`bytes=-${"9".repeat(30)}`, 1000)).toEqual({ kind: "whole" });
    expect(readRange("BYTES=0-9", 1000)).toEqual({ kind: "whole" });
    // Anything before "bytes=" makes it something the app does not read: the whole file.
    expect(readRange("lines=0-4, bytes=0-4", 1000)).toEqual({ kind: "whole" });
  });

  it("serves a removed document only to people who may manage records", async () => {
    const bytes = sampleFile.png("removed");
    const id = await kept("Removed photo.png", bytes);
    await removeDocument(kale, id);
    signedIn.actor = karen;
    const refused = await fetchFile(id);
    expect([refused.status, await refused.text(), refused.headers.get("content-disposition")]).toEqual([404, "That file could not be found.", null]);
    expect((await fetchFile(id, { range: "bytes=0-3" })).status).toBe(404);
    for (const owner of [kale, casey]) {
      signedIn.actor = owner;
      const response = await fetchFile(id);
      expect(response.status).toBe(200);
      expect(await bytesOf(response.body)).toEqual(bytes);
    }
  });

  it("answers 'not found' for what is not a document, and for a document whose file is gone", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const id of [NO_SUCH_ID, "not-an-id", "..%2F..%2Fetc"]) {
      const response = await fetchFile(id);
      expect([response.status, response.headers.get("content-type"), await response.text()], id).toEqual([404, "text/plain; charset=utf-8", "That file could not be found."]);
    }
    expect(errors).not.toHaveBeenCalled();
    const id = await kept("Lost.pdf", sampleFile.pdf("lost"));
    const [{ storageKey }] = await asSystem((db) => db.select().from(documents).where(eq(documents.id, id)));
    const folder = process.env.FILES_DIR as string;
    await rename(path.join(folder, storageKey), path.join(folder, `${storageKey}.moved`));
    const lost = await fetchFile(id);
    expect([lost.status, await lost.text()]).toEqual([404, "That file could not be found."]);
    // It is written down for whoever looks after the app.
    expect(errors).toHaveBeenCalledTimes(1);
    await rename(path.join(folder, `${storageKey}.moved`), path.join(folder, storageKey));
    expect((await fetchFile(id)).status).toBe(200);
    // And where no place to keep files is set up at all, there is no file to find.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FILES_DIR", "");
    expect((await fetchFile(id)).status).toBe(404);
  });
});
