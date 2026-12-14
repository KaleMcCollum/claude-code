import { type ActionResult, runAction } from "@/lib/actions";
import { FILES_NOT_SET_UP, localFileStore } from "@/lib/files";
import { AppError, assertCan } from "@/lib/permissions";

/**
 * Where the browser sends the bytes of one file, when files are kept in a
 * folder on the computer that runs the app: the second half of
 * `LocalFileStore`. (`startUploadAction` hands the browser this address
 * with the key the file will be kept under; with another kind of store it
 * would hand out that store's own address, and this route would not be
 * used.)
 *
 * One file per request, the bytes as the body, sent with PUT. Nothing a
 * layout checks applies to a route like this one, so it checks everything
 * itself, on every request:
 *  - the request comes from one of the app's own pages;
 *  - the person is signed in, and may manage records;
 *  - an upload under this key was started by the app, and the file is no
 *    bigger than that upload allows (the store checks both, and counts
 *    the bytes as they arrive).
 *
 * It only puts the bytes away. Nothing is written to the database here:
 * the page then calls `recordDocumentAction`, which reads the file back
 * from the store and decides what it is.
 *
 * The answer is always the same shape a button's action answers with
 * (`ActionResult`), so the sentences read as everywhere else.
 */

// (A route file may only export its handlers, so the sentence is not exported.)
const NOT_FROM_THE_APP = "That did not come from a page of this app, so nothing was saved.";

/**
 * Does this request come from one of the app's own pages? The browser
 * names the page's site in the `Origin` header of every request that
 * sends something; it has to be the site this request was sent to (the
 * forwarded host when the app sits behind another server, else the host),
 * the check the framework makes for a button's action. A request that
 * does not say where it comes from is refused. (The `Referer` header is
 * never looked at: the app tells browsers not to send one.)
 */
function fromOwnPage(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded || request.headers.get("host");
  return Boolean(host) && originHost === host;
}

/** The size the request says its body has, when it says one that can be read. */
function declaredLength(request: Request): number | null {
  const header = request.headers.get("content-length");
  if (header === null || !/^\d+$/.test(header.trim())) return null;
  const length = Number(header);
  return Number.isSafeInteger(length) ? length : null;
}

function answer(result: ActionResult<{ size: number }>, status = 200): Response {
  return Response.json(result, { status, headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request): Promise<Response> {
  if (!fromOwnPage(request)) return answer({ ok: false, error: NOT_FROM_THE_APP }, 403);
  return answer(
    await runAction<{ size: number }>(async (actor) => {
      assertCan(actor, "manage_records");
      const store = localFileStore();
      if (!store) throw new AppError(FILES_NOT_SET_UP);
      const key = new URL(request.url).searchParams.get("key");
      const { size } = await store.receive(key, request.body, declaredLength(request));
      return { data: { size } };
    }),
  );
}
