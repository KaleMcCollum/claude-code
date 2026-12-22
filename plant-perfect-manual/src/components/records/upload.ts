import { recordDocumentAction, startUploadAction } from "@/app/(app)/documents/actions";
import { type AttachKind, MAX_FILE_BYTES, fileNotSent, fileTooLarge } from "@/lib/record-fields";

/**
 * Sending one file from the browser: a file in, a document's id out.
 *
 * This is the one place in the browser that knows how a file's bytes
 * travel (the other two are the route handlers). "Upload" in the library
 * and "Add file" on a note, a quote, a payment and a proposal all call it,
 * once per file. No page or other piece builds an address for a file's
 * bytes or sends any itself.
 *
 * It goes in two steps, so that where files are kept can change later
 * without touching a page: the app is asked where the bytes go
 * (`startUploadAction`), the bytes are sent there, and then the app is
 * told to write the document down (`recordDocumentAction`), which reads
 * the file back from where it is kept and decides what it is. Nothing the
 * browser says about a file is believed.
 */

/** What a file is being added to: a note, a quote, a payment or a proposal. Left out in the library. */
export type AttachTo = { kind: AttachKind; id: string };

/** How sending one file ended: the new document's id, or the sentence that says why nothing was saved. */
export type UploadResult = { ok: true; id: string } | { ok: false; error: string };

/** What the address a file is sent to answers with. */
type Sent = { ok: true } | { ok: false; error: string };

function isSent(value: unknown): value is Sent {
  if (typeof value !== "object" || value === null) return false;
  const answer = value as { ok?: unknown; error?: unknown };
  return answer.ok === true || (answer.ok === false && typeof answer.error === "string");
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send one file and have it written down as a document, attached to
 * `attachTo` when the file was added on a record. Never throws: whatever
 * goes wrong comes back as a sentence a person can read.
 *
 * `forText`: the file was chosen as a picture for a text (the editor's
 * "Picture"). The app then keeps it only when it is one of the three kinds
 * a text can show, and says so in a sentence otherwise.
 *
 * `signal`: the person gave the file up while it was on its way. The bytes
 * stop travelling and nothing is written down for it (the answer is then
 * "not sent", which nobody reads).
 */
export async function uploadFile(file: File, attachTo?: AttachTo, options: { forText?: boolean; signal?: AbortSignal } = {}): Promise<UploadResult> {
  // Too big: said before a single byte is sent. (The app checks again when the file arrives.)
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: fileTooLarge(file.name) };
  const notSent: UploadResult = { ok: false, error: fileNotSent(file.name) };

  // 1. Where do the bytes go? (One call per file: what is handed out can be used once.)
  let start: Awaited<ReturnType<typeof startUploadAction>>;
  try {
    start = await startUploadAction();
  } catch {
    return notSent;
  }
  if (!start.ok) return { ok: false, error: start.error };
  if (!start.data) return notSent;
  const { key, url, method, headers } = start.data;

  // 2. The bytes, as the body of one request.
  let sent: unknown;
  try {
    const response = await fetch(url, { method, headers, body: file, signal: options.signal });
    // (Something between the browser and the app may answer for it: a file it finds too big, for one.)
    if (response.status === 413) return { ok: false, error: fileTooLarge(file.name) };
    sent = await response.json();
  } catch {
    return notSent;
  }
  if (!isSent(sent)) return notSent;
  if (!sent.ok) return { ok: false, error: sent.error };

  if (options.signal?.aborted) return notSent;

  // 3. Have it written down. The file has arrived, so a lost answer is
  // asked for again: the same file recorded twice is one document.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const saved = await recordDocumentAction({ key, name: file.name, attachTo, forText: options.forText === true ? true : undefined });
      if (!saved.ok) return { ok: false, error: saved.error };
      return saved.data ? { ok: true, id: saved.data.id } : notSent;
    } catch {
      if (attempt >= 3) return notSent;
      await wait(600 * attempt);
    }
  }
}
