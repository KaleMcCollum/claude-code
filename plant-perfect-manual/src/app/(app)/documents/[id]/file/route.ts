import { asUser } from "@/db/client";
import { getCurrentUser } from "@/lib/auth/session";
import { loadStoredDocument } from "@/lib/documents";
import { contentDisposition, contentTypeOf, downloadName, hasEndingOf, shownInPage } from "@/lib/file-kinds";
import { localFileStore, readRange, readStart } from "@/lib/files";
import { can } from "@/lib/permissions";

/**
 * Serves the bytes of one document: the one address a page ever uses for
 * a file (`documentFilePath(id)`; with `?download=1` always as a
 * download). Nothing is ever public: nothing a layout checks applies to a
 * route like this one, so it checks the sign-in itself, on every request.
 *
 *  - Anyone signed in who can read may have a file. A removed document is
 *    served only to people who may manage records (so that it can be
 *    looked at before it is restored).
 *  - The type sent is the one that belongs to the stored kind, never
 *    anything a browser said when the file came in, and the browser is
 *    told not to guess another (`nosniff`).
 *  - Only the four kinds the app shows (a PDF, a JPEG, PNG or WebP
 *    picture) may be shown in the page. Every other kind is always a
 *    download.
 *  - A part of a file can be asked for (`Range`), which is how a long PDF
 *    or a big picture starts showing before all of it has arrived.
 *  - Nothing is kept by the browser or by anything on the way
 *    (`private, no-store`).
 *
 * One thing to know: this handler says how long its answer is
 * (`Content-Length`), but Next.js 16 leaves that header out of every route
 * handler's answer and sends the body in pieces instead (see
 * `FORBIDDEN_HEADERS` in next/dist/server/send-response.js). A part that
 * was asked for still says where it stands in the whole file
 * (`Content-Range: bytes 0-99/5000`). A page that needs a file's size has
 * it from the document (`sizeBytes`), not from this answer.
 */

const SIGNED_OUT = "You have been signed out. Sign in again, then open the file again.";
const NOT_FOUND = "That file could not be found.";

function plain(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const actor = await getCurrentUser();
  if (!actor) return plain(401, SIGNED_OUT);
  const { id } = await context.params;
  // (Read as the person, so that the database's own rules on who may read apply.)
  const document = await asUser(actor.id, (tx) => loadStoredDocument(tx, id));
  if (!document || (document.removedAt && !can(actor, "manage_records"))) return plain(404, NOT_FOUND);

  const store = localFileStore();
  const size = store ? await store.size(document.storageKey) : null;
  if (!store || size === null) {
    // The document is there but its bytes are not: something for whoever looks after the app.
    console.error(`The file of document ${document.id} is not in the file store.`);
    return plain(404, NOT_FOUND);
  }

  // The name a download gets. (Only a Word or Excel file whose name lost its ending needs a look at the file for it.)
  const needsALook = (document.kind === "word" || document.kind === "excel") && !hasEndingOf(document.kind, document.name);
  const fileName = downloadName(document.name, document.kind, needsALook ? await readStart(store, document.storageKey, size, 8) : null);
  const asDownload = !shownInPage(document.kind) || new URL(request.url).searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "Content-Type": contentTypeOf(document.kind),
    "Content-Disposition": contentDisposition(asDownload ? "attachment" : "inline", fileName),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
  };

  // (A request that says "only if the file is still the one I have" gets the whole file: the app hands out no marks to compare.)
  const asked = request.headers.has("if-range") ? ({ kind: "whole" } as const) : readRange(request.headers.get("range"), size);
  if (asked.kind === "not_there") {
    return plain(416, "That part of the file does not exist.", { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" });
  }
  if (asked.kind === "part") {
    const { start, end } = asked.range;
    return new Response(await store.open(document.storageKey, asked.range), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(await store.open(document.storageKey), { status: 200, headers: { ...headers, "Content-Length": String(size) } });
}
